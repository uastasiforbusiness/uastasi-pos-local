import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { appRouter } from "../../routers";
import { createCategory, saveProduct } from "../catalogo/service";
import { createOrder, updateOrderStatus } from "../comandas/service";
import { createZone } from "../mesas/service";
import { createEmployee, updateEmployee } from "../personal/service";
import { initializePaymentMethods, savePaymentMethod } from "../ventas/service";
import {
  ConfiguracionError,
  ONBOARDING_STEPS,
  assertOnboardingComplete,
  completeOnboarding,
  completeOnboardingStep,
  createPrinter,
  enableNoPrinterMode,
  getOnboardingStatus,
  initializeConfiguration,
  setActiveProfile,
  setFeatureFlag,
  type MutationContext,
} from "./service";
import { ConfiguracionEventEmitter, type ConfiguracionEvent } from "./events";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };

const clients: PosDbClient[] = [];
const directories: string[] = [];
const originalInitialPinFile = process.env.UASTASI_INITIAL_PIN_FILE;
const originalInitialAdminPin = process.env.UASTASI_INITIAL_ADMIN_PIN;

function context(commandId = "cmd-onboarding"): MutationContext {
  return {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T10:00:00.000Z",
    commandId,
  };
}

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  initializeConfiguration(client, context("cmd-init"));
  clients.push(client);
  return client;
}

function seedAdmin(client: PosDbClient): string {
  const employee = client.withTransaction(tx =>
    createEmployee(tx, context("cmd-seed-admin"), {
      name: "Administrador",
      role: "admin",
      pin: "1234",
    }),
  );
  return employee.id;
}

function seedPrinter(client: PosDbClient, station: "kitchen" | "bar" = "kitchen"): string {
  const printer = client.withTransaction(tx =>
    createPrinter(tx, {
      ...context(`cmd-seed-printer-${station}`),
      name: station === "kitchen" ? "Cocina" : "Barra",
      ipAddress: station === "kitchen" ? "192.168.1.51" : "192.168.1.52",
      station,
      codepage: "PC858",
    }),
  );
  return printer.id;
}

function seedCatalog(client: PosDbClient): { categoryId: string; productId: string } {
  const category = client.withTransaction(tx =>
    createCategory(tx, context("cmd-seed-category"), {
      name: "Platos",
      station: "kitchen",
    }),
  );
  const { product } = client.withTransaction(tx =>
    saveProduct(tx, context("cmd-seed-product"), {
      sku: "P-ONB-1",
      name: "Plato de prueba",
      categoryId: category.id,
      sellable: true,
      trackStock: false,
      priceCents: 10_000,
      costCents: 3_000,
    }),
  );
  return { categoryId: category.id, productId: product.id };
}

function seedZone(client: PosDbClient): string {
  const zone = client.withTransaction(tx =>
    createZone(tx, context("cmd-seed-zone"), {
      name: "Salón",
      profileId: "restaurante",
    }),
  );
  return zone.id;
}

function seedPaymentMethod(client: PosDbClient): void {
  client.withTransaction(tx =>
    savePaymentMethod(tx, context("cmd-seed-payment"), {
      code: "cash",
      name: "Efectivo",
      active: true,
    }),
  );
}

function seedTestPrint(client: PosDbClient, printerId: string, status = "done"): void {
  const now = "2026-12-18T10:00:00.000Z";
  client.connection
    .prepare(
      `INSERT INTO print_jobs
        (id, printer_id, document_type, document_id, payload_json, status, attempts,
         next_attempt_at, last_error, command_id, created_at, updated_at)
       VALUES (?, ?, 'test_print', ?, '{}', ?, 0, NULL, NULL, ?, ?, ?)`,
    )
    .run(`job-test-${status}`, printerId, `doc-test-${status}`, status, `cmd-print-${status}`, now, now);
}

function seedAllChecklist(
  client: PosDbClient,
  options: { testPrint?: boolean } = {},
): { printerId: string; productId: string; adminId: string } {
  const adminId = seedAdmin(client);
  const printerId = seedPrinter(client, "kitchen");
  const { productId } = seedCatalog(client);
  seedZone(client);
  seedPaymentMethod(client);
  if (options.testPrint !== false) seedTestPrint(client, printerId);
  return { printerId, productId, adminId };
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  if (originalInitialPinFile === undefined) delete process.env.UASTASI_INITIAL_PIN_FILE;
  else process.env.UASTASI_INITIAL_PIN_FILE = originalInitialPinFile;
  if (originalInitialAdminPin === undefined) delete process.env.UASTASI_INITIAL_ADMIN_PIN;
  else process.env.UASTASI_INITIAL_ADMIN_PIN = originalInitialAdminPin;
});

describe("onboarding F3-05", () => {
  it("bloquea POS, Caja, Inventario y Mesas con ONBOARDING_INCOMPLETE", async () => {
    const client = createClient();
    const caller = appRouter.createCaller({ db: client, actor: ADMIN });

    const blocked = [
      caller.orders.list({}),
      caller.sales.list({}),
      caller.cash.current(),
      caller.catalog.products.adjustStock({
        commandId: "cmd-stock",
        productId: "producto-1",
        delta: 1,
        reason: "Entrada",
      }),
      caller.tables.zones.list({}),
      caller.tables.tables.list({}),
    ];

    for (const call of blocked) {
      await expect(call).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        cause: { code: "ONBOARDING_INCOMPLETE" },
      });
    }
  });

  it("expone los 7 ítems con validaciones reales y modo consulta tras completar", () => {
    const client = createClient();
    const fresh = getOnboardingStatus(client.connection);

    expect(ONBOARDING_STEPS).toHaveLength(7);
    expect(fresh.checklist).toHaveLength(7);
    expect(fresh).toMatchObject({ completed: false, readOnly: false, noPrinterMode: false });
    expect(fresh.checklist.map(item => item.stepId)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(fresh.checklist[0].completed).toBe(true);
    expect(fresh.checklist.slice(1).every(item => !item.completed)).toBe(true);
  });

  it("la siembra de arranque cumple el paso 6 sin migración legacy", () => {
    const client = createClient();
    expect(getOnboardingStatus(client.connection).checklist[5]).toMatchObject({
      stepId: 6,
      completed: false,
    });

    initializePaymentMethods(client, {
      actorId: "system",
      actorName: "Sistema",
      updatedAt: "2026-12-18T10:00:00.000Z",
    });

    expect(getOnboardingStatus(client.connection).checklist[5]).toMatchObject({
      stepId: 6,
      completed: true,
    });
  });

  it("valida cada paso contra datos reales y respeta el orden", () => {
    const client = createClient();

    expect(() =>
      client.withTransaction(tx => completeOnboardingStep(tx, context("cmd-step-2"), { stepId: 2 })),
    ).toThrowError(ConfiguracionError);
    expect(() =>
      client.withTransaction(tx => completeOnboardingStep(tx, context("cmd-step-8"), { stepId: 8 })),
    ).toThrowError(ConfiguracionError);

    const step1 = client.withTransaction(tx =>
      completeOnboardingStep(tx, context("cmd-step-1"), { stepId: 1 }),
    );
    expect(step1.checklist[0]).toMatchObject({ stepId: 1, completed: true });

    seedAdmin(client);
    const step2 = client.withTransaction(tx =>
      completeOnboardingStep(tx, context("cmd-step-2b"), { stepId: 2 }),
    );
    expect(step2.checklist[1]).toMatchObject({ stepId: 2, completed: true });
  });

  it("completar los 7 ítems libera la operación y deja el onboarding en solo lectura", async () => {
    const client = createClient();
    seedAllChecklist(client);

    const completed = client.withTransaction(tx =>
      completeOnboarding(tx, context("cmd-complete")),
    );
    expect(completed.completed).toBe(true);
    expect(completed.readOnly).toBe(true);
    expect(completed.completedAt).not.toBeNull();
    expect(completed.checklist.every(item => item.completed)).toBe(true);
    expect(() => assertOnboardingComplete(client.connection)).not.toThrow();

    const caller = appRouter.createCaller({ db: client, actor: ADMIN });
    await expect(caller.orders.list({})).resolves.toEqual([]);

    expect(() =>
      client.withTransaction(tx => completeOnboarding(tx, context("cmd-complete-2"))),
    ).toThrowError(ConfiguracionError);
    expect(() =>
      client.withTransaction(tx => completeOnboardingStep(tx, context("cmd-step-again"), { stepId: 1 })),
    ).toThrowError(ConfiguracionError);
    expect(() =>
      client.withTransaction(tx =>
        enableNoPrinterMode(tx, context("cmd-bypass-again"), { reason: "Motivo" }),
      ),
    ).toThrowError(ConfiguracionError);
  });

  it("P-15: sin test print exitoso el onboarding sigue bloqueado", () => {
    const client = createClient();
    const { printerId } = seedAllChecklist(client, { testPrint: false });

    const pending = getOnboardingStatus(client.connection);
    expect(pending.checklist[6]).toMatchObject({ stepId: 7, completed: false });
    expect(pending.completed).toBe(false);
    expect(() => assertOnboardingComplete(client.connection)).toThrowError(
      expect.objectContaining({ code: "ONBOARDING_INCOMPLETE" }),
    );

    // Un test print en cola no cuenta; sólo `done` cubre el ítem.
    seedTestPrint(client, printerId, "queued");
    expect(getOnboardingStatus(client.connection).checklist[6].completed).toBe(false);

    seedTestPrint(client, printerId, "done");
    const ready = getOnboardingStatus(client.connection);
    expect(ready.checklist.every(item => item.completed)).toBe(true);
    // Listo para finalizar no es lo mismo que finalizado: falta la acción
    // explícita que audita y purga el PIN inicial.
    expect(ready.completed).toBe(false);
    expect(ready.completedAt).toBeNull();
    expect(() => assertOnboardingComplete(client.connection)).toThrowError(
      expect.objectContaining({ code: "ONBOARDING_INCOMPLETE" }),
    );

    const completed = client.withTransaction(tx =>
      completeOnboarding(tx, context("cmd-complete-p15")),
    );
    expect(completed.completed).toBe(true);
    expect(completed.completedAt).not.toBeNull();
    expect(() => assertOnboardingComplete(client.connection)).not.toThrow();
  });

  it("el bypass Solo KDS exige motivo y actor administrador", () => {
    const client = createClient();
    seedAdmin(client);

    expect(() =>
      client.withTransaction(tx =>
        enableNoPrinterMode(tx, context("cmd-bypass-empty"), { reason: "   " }),
      ),
    ).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));

    expect(() =>
      client.withTransaction(tx =>
        enableNoPrinterMode(
          tx,
          { ...context("cmd-bypass-cashier"), actorRole: "cashier" },
          { reason: "Sin impresora" },
        ),
      ),
    ).toThrowError(expect.objectContaining({ code: "PERMISSION_DENIED" }));
  });

  it("el bypass Solo KDS con motivo libera, audita y finaliza si el resto está completo", () => {
    const client = createClient();
    seedAllChecklist(client, { testPrint: false });

    const result = client.withTransaction(tx =>
      enableNoPrinterMode(tx, context("cmd-bypass"), {
        reason: "Contingencia: impresora en reparación",
      }),
    );
    expect(result).toEqual({ ok: true });

    const status = getOnboardingStatus(client.connection);
    expect(status.noPrinterMode).toBe(true);
    expect(status.checklist[2]).toMatchObject({ stepId: 3, completed: true });
    expect(status.checklist[6]).toMatchObject({ stepId: 7, completed: true });
    expect(status.completed).toBe(true);
    expect(status.completedAt).not.toBeNull();
    expect(() => assertOnboardingComplete(client.connection)).not.toThrow();

    const audit = client.connection
      .prepare(
        "SELECT actor_id, action, reason, created_at, module, entity, entity_id FROM audit_log WHERE action = 'onboarding_bypass'",
      )
      .get() as {
      actor_id: string;
      action: string;
      reason: string;
      created_at: string;
      module: string;
      entity: string;
      entity_id: string;
    };
    expect(audit).toMatchObject({
      actor_id: ADMIN.id,
      action: "onboarding_bypass",
      reason: "Contingencia: impresora en reparación",
      module: "settings",
      entity: "onboarding",
      entity_id: "no_printer_mode",
    });
    expect(audit.created_at).toBeTruthy();
  });

  it("el bypass Solo KDS no libera la operación si faltan otros ítems", () => {
    const client = createClient();

    client.withTransaction(tx =>
      enableNoPrinterMode(tx, context("cmd-bypass-partial"), { reason: "Solo KDS" }),
    );
    const status = getOnboardingStatus(client.connection);
    expect(status.noPrinterMode).toBe(true);
    expect(status.checklist[2].completed).toBe(true);
    expect(status.checklist[6].completed).toBe(true);
    expect(status.completed).toBe(false);
    expect(() => assertOnboardingComplete(client.connection)).toThrowError(
      expect.objectContaining({ code: "ONBOARDING_INCOMPLETE" }),
    );
  });

  it("P-23: una estación activa sin impresora no se puede guardar salvo modo Solo KDS", () => {
    const client = createClient();

    expect(() =>
      client.withTransaction(tx => setActiveProfile(tx, { ...context("cmd-profile"), profileId: "bar" })),
    ).toThrowError(expect.objectContaining({ code: "MISSING_PRINTER" }));

    expect(() =>
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...context("cmd-flag-bar"),
          key: "bar.enabled",
          profileId: "restaurante",
          enabled: true,
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "MISSING_PRINTER" }));

    client.withTransaction(tx =>
      enableNoPrinterMode(tx, context("cmd-bypass-p23"), { reason: "Solo KDS" }),
    );
    expect(
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...context("cmd-flag-bar-bypass"),
          key: "bar.enabled",
          profileId: "restaurante",
          enabled: true,
        }),
      ),
    ).toMatchObject({ key: "bar.enabled", enabled: true });
  });

  it("P-29: no se desactiva una estación con comandas abiertas", () => {
    const client = createClient();
    const { productId, adminId } = seedAllChecklist(client);
    const orderContext = { ...context("cmd-order"), actorId: adminId };

    const created = client.withTransaction(tx =>
      createOrder(tx, orderContext, {
        origin: "pickup",
        customerName: "Cliente prueba",
        items: [{ productId, qty: 1 }],
      }),
    );
    const orderId = created.orderIds[0];

    expect(() =>
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...context("cmd-flag-off"),
          key: "kitchen.enabled",
          profileId: "restaurante",
          enabled: false,
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "STATION_IN_USE" }));

    client.withTransaction(tx =>
      updateOrderStatus(tx, { ...orderContext, commandId: "cmd-cancel" }, {
        orderId,
        status: "cancelled",
        reason: "Prueba P-29",
      }),
    );
    expect(
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...context("cmd-flag-off-ok"),
          key: "kitchen.enabled",
          profileId: "restaurante",
          enabled: false,
        }),
      ),
    ).toMatchObject({ key: "kitchen.enabled", enabled: false });
  });

  it("purga el PIN inicial al completar onboarding y deja marcador sin secretos", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-onboarding-pin-"));
    directories.push(directory);
    const pinFile = join(directory, "initial-activation.json");
    writeFileSync(pinFile, JSON.stringify({ pin: "1234" }));
    process.env.UASTASI_INITIAL_PIN_FILE = pinFile;
    process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

    const client = createClient();
    seedAllChecklist(client);
    client.withTransaction(tx => completeOnboarding(tx, context("cmd-complete-pin")));

    expect(existsSync(pinFile)).toBe(false);
    expect(existsSync(join(directory, "activation-complete.json"))).toBe(true);
    expect(process.env.UASTASI_INITIAL_ADMIN_PIN).toBeUndefined();
    const audit = client.connection
      .prepare("SELECT action FROM audit_log WHERE action = 'initial_pin_purged'")
      .get() as { action: string } | undefined;
    expect(audit?.action).toBe("initial_pin_purged");
  });

  it("purga el PIN inicial al cambiar el PIN de un empleado", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-pin-change-"));
    directories.push(directory);
    const pinFile = join(directory, "initial-activation.json");
    writeFileSync(pinFile, JSON.stringify({ pin: "1234" }));
    process.env.UASTASI_INITIAL_PIN_FILE = pinFile;

    const client = createClient();
    const adminId = seedAdmin(client);
    client.withTransaction(tx =>
      updateEmployee(tx, context("cmd-change-pin"), { id: adminId, pin: "5678" }),
    );

    expect(existsSync(pinFile)).toBe(false);
  });

  it("emite onboarding:completed al finalizar", () => {
    const client = createClient();
    seedAllChecklist(client);
    const events: ConfiguracionEvent[] = [];
    const emitter = new ConfiguracionEventEmitter(event => events.push(event));

    client.withTransaction(tx =>
      completeOnboarding(tx, context("cmd-complete-event"), { events: emitter }),
    );

    const completed = events.find(event => event.type === "onboarding:completed");
    expect(completed).toBeDefined();
    expect(completed?.payload).toMatchObject({
      completedAt: "2026-12-18T10:00:00.000Z",
      noPrinterMode: false,
      actor: ADMIN.id,
    });
    expect(events.some(event => event.type === "onboarding:statusChanged")).toBe(true);
  });

  it("completeOnboarding rechaza finalizar si faltan pasos", () => {
    const client = createClient();

    expect(() =>
      client.withTransaction(tx => completeOnboarding(tx, context("cmd-incomplete"))),
    ).toThrowError(expect.objectContaining({ code: "ONBOARDING_INCOMPLETE" }));
  });
});
