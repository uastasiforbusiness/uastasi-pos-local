/**
 * F4-06 — Verificación técnica de go-live del piloto La Recaída Bar (parte A).
 *
 * Cubre el perfil `bar` con override de cocina y barra (P-16), el bloqueo de
 * cambio de perfil con comandas abiertas (P-17), el bloqueo de estación en uso
 * (P-29), el mapeo de ejemplo categorías → estaciones, el IVA 16 % sobre
 * 270.00 = 43.20 (P-21), el respaldo automático activo cada 15 min (P-27), la
 * existencia del runbook y el acta de piloto sin firmar. No crea datos de
 * producción: usa SQLite en memoria y directorios temporales.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import {
  createCategory,
  resolveProductStation,
  saveProduct,
  type CatalogoMutationContext,
} from "./catalogo/service";
import { openShift } from "./caja/service";
import { createOrder, listOrders, type ComandasMutationContext } from "./comandas/service";
import {
  configureProfile,
  createPrinter,
  getActiveProfile,
  getBusinessInfo,
  getProfileSectionState,
  getSetting,
  initializeConfiguration,
  resolveProfileFeatureFlags,
  setActiveProfile,
  setFeatureFlag,
  setPrinterRoute,
  setSetting,
  type MutationContext,
} from "./configuracion/service";
import {
  getBackupPolicy,
  resolveLocalBackupDirectory,
  runAutomaticBackup,
  startAutomaticBackupScheduler,
  verifyBackup,
} from "./respaldos/service";
import {
  getSale,
  registerSale,
  type VentasMutationContext,
} from "./ventas/service";

const TS = "2026-12-18T10:00:00.000Z";
const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CONFIG_CONTEXT: MutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
  commandId: "cmd-f406",
  deviceId: "caja-1",
};
const CATALOG_CONTEXT: CatalogoMutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
};
const ORDER_CONTEXT: ComandasMutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
  commandId: "cmd-f406-order",
  deviceId: "caja-1",
};
const VENTAS_CONTEXT: VentasMutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
  commandId: "cmd-f406-sale",
  deviceId: "caja-1",
};

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: TS,
  });
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-f406-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  const client = openDatabase(dbPath);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: TS,
  });
  clients.push(client);
  return {
    client,
    backupDir: resolveLocalBackupDirectory(client),
  };
}

function addPrinter(client: PosDbClient, station: "kitchen" | "bar"): string {
  const id = `imp-${station}`;
  client.withTransaction(tx => {
    createPrinter(tx, {
      ...CONFIG_CONTEXT,
      id,
      name: station === "kitchen" ? "Cocina" : "Barra",
      ipAddress: station === "kitchen" ? "192.168.1.51" : "192.168.1.52",
      port: 9100,
      station,
      paperWidthMm: 80,
      codepage: "PC858",
    });
    setPrinterRoute(tx, {
      ...CONFIG_CONTEXT,
      station,
      categoryId: null,
      printerId: id,
      priority: 0,
    });
  });
  return id;
}

function seedBarCatalog(client: PosDbClient) {
  const kitchen = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Alimentos", station: "kitchen" }),
  );
  const bar = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Bebidas", station: "bar" }),
  );
  const food = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "F406-ALIMENTO",
      name: "Hamburguesa del piloto",
      categoryId: kitchen.id,
      trackStock: false,
      priceCents: 9_000,
      costCents: 3_000,
    }),
  ).product;
  const drink = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "F406-BEBIDA",
      name: "Cerveza del piloto",
      categoryId: bar.id,
      trackStock: false,
      priceCents: 4_500,
      costCents: 1_000,
    }),
  ).product;
  return { kitchen, bar, food, drink };
}

function printJobs(client: PosDbClient, commandId: string) {
  return client.connection
    .prepare(
      `SELECT printer_id, document_type, status FROM print_jobs
       WHERE command_id = ? ORDER BY printer_id, document_type`,
    )
    .all(commandId) as Array<{
    printer_id: string;
    document_type: string;
    status: string;
  }>;
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("F4-06 — checklist técnico de go-live (parte A)", () => {
  it("P-16: perfil bar con override kitchen+bar existe y la comanda va a cocina y barra sin cambiar de perfil", () => {
    const client = createClient();
    addPrinter(client, "kitchen");
    addPrinter(client, "bar");
    const { food, drink } = seedBarCatalog(client);

    const state = getProfileSectionState(client.connection);
    expect(state.profiles.map(profile => profile.id)).toContain("bar");
    const kitchenFlag = state.flagsByProfile.bar.find(flag => flag.key === "kitchen.enabled");
    const barFlag = state.flagsByProfile.bar.find(flag => flag.key === "bar.enabled");
    expect(kitchenFlag).toMatchObject({
      enabled: true,
      isOverride: true,
      defaultEnabled: false,
    });
    expect(barFlag).toMatchObject({
      enabled: true,
      isOverride: false,
      defaultEnabled: true,
    });

    const desiredFlags = state.flagsByProfile.bar.map(flag => ({
      key: flag.key,
      enabled: flag.enabled,
    }));
    client.withTransaction(tx =>
      configureProfile(tx, {
        ...CONFIG_CONTEXT,
        commandId: "cmd-f406-p16-profile",
        profileId: "bar",
        flags: desiredFlags,
      }),
    );

    expect(getActiveProfile(client.connection)?.id).toBe("bar");
    expect(resolveProfileFeatureFlags(client.connection, "bar")).toMatchObject({
      "kitchen.enabled": true,
      "bar.enabled": true,
    });

    const created = client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-p16" },
        {
          origin: "direct",
          items: [
            { productId: food.id, qty: 1 },
            { productId: drink.id, qty: 1 },
          ],
        },
      ),
    );

    expect(created.orderIds).toHaveLength(2);
    expect(
      listOrders(client.connection, { openOnly: true })
        .map(order => order.station)
        .sort(),
    ).toEqual(["bar", "kitchen"]);
    expect(printJobs(client, "cmd-f406-p16")).toEqual([
      { printer_id: "imp-bar", document_type: "order_delta", status: "queued" },
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);
    expect(getActiveProfile(client.connection)?.id).toBe("bar");
  });

  it("P-17: cambiar a bar con una comanda abierta devuelve PENDING_ORDERS_EXIST y conserva restaurante", () => {
    const client = createClient();
    addPrinter(client, "kitchen");
    addPrinter(client, "bar");
    const { food } = seedBarCatalog(client);

    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-p17-open" },
        { origin: "direct", items: [{ productId: food.id, qty: 1 }] },
      ),
    );

    expect(() =>
      client.withTransaction(tx =>
        setActiveProfile(tx, {
          ...CONFIG_CONTEXT,
          commandId: "cmd-f406-p17-profile",
          profileId: "bar",
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "PENDING_ORDERS_EXIST" }));
    expect(getActiveProfile(client.connection)?.id).toBe("restaurante");
  });

  it("P-29: no se desactiva cocina mientras tiene comandas activas", () => {
    const client = createClient();
    addPrinter(client, "kitchen");
    const { food } = seedBarCatalog(client);

    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-p29-open" },
        { origin: "direct", items: [{ productId: food.id, qty: 1 }] },
      ),
    );

    expect(() =>
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...CONFIG_CONTEXT,
          commandId: "cmd-f406-p29-off",
          key: "kitchen.enabled",
          profileId: "restaurante",
          enabled: false,
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "STATION_IN_USE" }));
    expect(resolveProfileFeatureFlags(client.connection, "restaurante")["kitchen.enabled"]).toBe(
      true,
    );
  });

  it("categorías → estaciones: Bebidas se enruta a barra y Alimentos a cocina", () => {
    const client = createClient();
    addPrinter(client, "kitchen");
    addPrinter(client, "bar");
    const { bar, kitchen, food, drink } = seedBarCatalog(client);

    expect(bar.station).toBe("bar");
    expect(kitchen.station).toBe("kitchen");
    expect(resolveProductStation(client.connection, drink.id)).toBe("bar");
    expect(resolveProductStation(client.connection, food.id)).toBe("kitchen");

    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-categories" },
        {
          origin: "direct",
          items: [
            { productId: drink.id, qty: 2 },
            { productId: food.id, qty: 1 },
          ],
        },
      ),
    );

    expect(
      listOrders(client.connection, { openOnly: true })
        .map(order => order.station)
        .sort(),
    ).toEqual(["bar", "kitchen"]);
    expect(printJobs(client, "cmd-f406-categories")).toEqual([
      { printer_id: "imp-bar", document_type: "order_delta", status: "queued" },
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);
  });

  it("P-21: IVA 16 % sobre 270.00 = 43.20 exacto en La Recaída y no altera ventas históricas", () => {
    const client = createClient();
    expect(getBusinessInfo(client.connection).ivaRate).toBe(16);
    expect(getSetting(client.connection, "tax.iva_rate")?.value).toBe(16);

    const category = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Alimentos", station: "kitchen" }),
    );
    const product = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "F406-IVA-270",
        name: "Producto de 270.00",
        categoryId: category.id,
        trackStock: false,
        priceCents: 27_000,
        costCents: 10_000,
      }),
    ).product;

    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        commandId: "cmd-f406-iva-16",
        key: "tax.iva_rate",
        category: "tax",
        value: 16,
      }),
    );
    client.withTransaction(tx => openShift(tx, VENTAS_CONTEXT, { openingFloatCents: 0 }));

    const firstOrder = client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-iva-order-1" },
        { origin: "direct", items: [{ productId: product.id, qty: 1 }] },
      ),
    );
    const firstOrderId = firstOrder.orderIds[0]!;
    const firstSale = client.withTransaction(tx =>
      registerSale(
        tx,
        { ...VENTAS_CONTEXT, commandId: "cmd-f406-iva-sale-1" },
        { orderIds: [firstOrderId], paymentMethod: "cash" },
      ),
    );
    expect(firstSale.subtotalCents).toBe(27_000);
    expect(firstSale.taxCents).toBe(4_320);
    expect(firstSale.totalCents).toBe(31_320);

    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        commandId: "cmd-f406-iva-8",
        key: "tax.iva_rate",
        category: "tax",
        value: 8,
      }),
    );
    const historical = getSale(client.connection, firstSale.id);
    expect(historical?.taxCents).toBe(4_320);
    expect(historical?.totalCents).toBe(31_320);

    const secondOrder = client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-f406-iva-order-2" },
        { origin: "direct", items: [{ productId: product.id, qty: 1 }] },
      ),
    );
    const secondSale = client.withTransaction(tx =>
      registerSale(
        tx,
        { ...VENTAS_CONTEXT, commandId: "cmd-f406-iva-sale-2" },
        { orderIds: [secondOrder.orderIds[0]!], paymentMethod: "cash" },
      ),
    );
    expect(secondSale.taxCents).toBe(2_160);
    expect(secondSale.totalCents).toBe(29_160);
  });

  it("P-27: respaldo automático activo cada 15 min, no desactivable y genera un archivo verificado", () => {
    const { client, backupDir } = createFileClient();
    const policy = getBackupPolicy(client);
    expect(policy).toMatchObject({
      intervalMinutes: 15,
      autoEnabled: true,
      closeOfShift: true,
    });
    expect(policy.externalPath).toBeNull();

    const scheduler = startAutomaticBackupScheduler(client, {
      runPendingOnStart: false,
      wait: async () => undefined,
      logger: () => undefined,
    });
    try {
      expect(scheduler.intervalMs).toBe(15 * 60_000);
    } finally {
      scheduler.stop();
    }

    const meta = runAutomaticBackup(client, { now: TS });
    expect(meta.fileId).toBe("auto-2026-12-18T10-00-00-000Z.db");
    expect(meta.verified).toBe(true);
    expect(existsSync(join(backupDir, meta.fileId))).toBe(true);
    expect(verifyBackup(client, meta.fileId, { backupDir })).toMatchObject({
      valid: true,
      hasPosTables: true,
    });
  });

  it("el runbook de piloto existe y contiene todas las secciones operativas", () => {
    const source = readFileSync(resolve(process.cwd(), "docs/runbook-piloto.md"), "utf8");
    for (const term of [
      "Abrir turno",
      "Cerrar turno",
      "KDS",
      "fallback a papel",
      "dead_letter",
      "Reimpresión",
      "restore",
      "puerto",
      "single-instance",
      "Exportar reportes",
      "Contacto de soporte",
      "Test print",
    ]) {
      expect(source, `falta «${term}» en el runbook`).toContain(term);
    }
  });

  it("el acta de piloto existe con checklist, métricas y firmas en blanco", () => {
    const source = readFileSync(resolve(process.cwd(), "docs/piloto-recaida.md"), "utf8");
    expect(source).toContain("PENDIENTE DE FIRMA DEL OPERADOR");
    expect(source).toContain("Checklist técnico");
    expect(source).toContain("## Acta");
    for (const term of [
      "Fecha de inicio del piloto",
      "Fecha de fin del piloto",
      "métricas esperadas del piloto",
      "responsables",
      "observaciones",
      "Uptime del servidor",
      "Pedidos perdidos",
      "Diferencias de caja",
      "Tickets de soporte",
    ]) {
      expect(source, `falta «${term}» en el acta`).toContain(term);
    }
    expect(source).toMatch(/\| Fecha de inicio del piloto \| ____\/____\/________ \|/);
    expect(source).toMatch(/\| Fecha de fin del piloto \| ____\/____\/________ \|/);
    expect(source).toMatch(/Firma del operador\/encargado:\s*_{8,}/);
    expect(source).toMatch(/Firma del administrador:\s*_{8,}/);
    expect(source).toMatch(/Firma del responsable de soporte técnico:\s*_{8,}/);
  });

  it("docs/estado-actual-codigo.md documenta la sección Configuración del piloto", () => {
    const source = readFileSync(resolve(process.cwd(), "docs/estado-actual-codigo.md"), "utf8");
    expect(source).toContain("## 11. Configuración del piloto La Recaída Bar (F4-06)");
    for (const term of [
      "kitchen.enabled=true",
      "bar.enabled=true",
      "Bebidas",
      "Alimentos",
      "43.20",
      "backups.interval_minutes=15",
      "external_path",
    ]) {
      expect(source, `falta «${term}» en la configuración del piloto`).toContain(term);
    }
  });
});
