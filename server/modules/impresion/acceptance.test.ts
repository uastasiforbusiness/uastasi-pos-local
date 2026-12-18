/**
 * Aceptación F1 (F1-07): P-06, P-18 y P-25 sobre la composición real
 * `LocalPosStore` + configuración + runtime tRPC de impresión + worker.
 *
 * - P-06: offline/reintento/fallback sin perder la comanda.
 * - P-18: test print online <3 s; offline devuelve `PRINTER_OFFLINE` sin colgar.
 * - P-25: reimpresión manual marcada `REIMPRESIÓN / COPIA`, auditada y con job nuevo.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { appRouter } from "../../routers";
import { LocalPosStore } from "../../pos/store";
import { createPrinter, setPrinterRoute } from "../configuracion/service";
import { getPrintRuntime, disposePrintRuntime } from "../../trpc/printRuntime";
import { getSharedDatabase } from "../../trpc/trpc";
import type { PrintEvent } from "./events";
import type { PrinterStation } from "./types";
import { createMockSocketFactory, waitUntil } from "./test-helpers";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const ADMIN = { id: "emp-admin", name: "Administrador", role: "admin" as const };
const PRINT_CONTEXT = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: "2026-12-18T20:00:00.000Z",
};

const tempDirectories: string[] = [];
const openedStores: LocalPosStore[] = [];
const originalDataFile = process.env.POS_DATA_FILE;

type PrinterSeed = {
  id: string;
  name: string;
  ip: string;
  port?: number;
  station: PrinterStation;
  isDefaultFallback?: boolean;
  route?: boolean;
  codepage?: "PC858" | "CP850" | "WPC1252";
};

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-print-acceptance-"));
  tempDirectories.push(directory);
  const store = new LocalPosStore(join(directory, "pos.local.json"));
  openedStores.push(store);
  store.initialize();

  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "La Recaída Bar",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "María Caja", role: "cashier", pin: "2222", hourlyRate: 5 },
      { name: "Luca Cocina", role: "kitchen", pin: "4444", hourlyRate: 5 },
    ],
  });
  const cashier = store.authenticate("2222");
  return { store, admin, cashier };
}

function configurePrinters(store: LocalPosStore, seeds: PrinterSeed[]) {
  const client = store.getDatabaseClient();
  // `printer_routes.category_id` referencia `categories` (dueño: Catálogo, F2).
  client.connection.exec("CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY)");
  client.withTransaction((tx) => {
    for (const seed of seeds) {
      createPrinter(tx, {
        ...PRINT_CONTEXT,
        id: seed.id,
        name: seed.name,
        ipAddress: seed.ip,
        port: seed.port ?? 9100,
        station: seed.station,
        paperWidthMm: 80,
        codepage: seed.codepage ?? "PC858",
        supportsDleEot: false,
        isDefaultFallback: seed.isDefaultFallback === true,
      });
      if (seed.route !== false) {
        setPrinterRoute(tx, {
          ...PRINT_CONTEXT,
          station: seed.station,
          categoryId: null,
          printerId: seed.id,
          priority: 0,
        });
      }
    }
  });
}

function kitchenProduct(store: LocalPosStore) {
  const product = store
    .publicState()
    .products.find(
      (item) => item.type === "sellable" && item.active && item.station === "kitchen",
    );
  if (!product) throw new Error("Sin producto de cocina en el seed");
  return product;
}

function printEventStatuses(events: PrintEvent[]): string[] {
  return events.flatMap((event) =>
    event.type === "print:jobUpdated" ? [event.payload.status] : [],
  );
}

async function openTcpSink(): Promise<{
  port: number;
  received: Buffer[];
  close: () => Promise<void>;
}> {
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    socket.on("data", (chunk) => received.push(Buffer.from(chunk)));
    socket.resume();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Sin puerto TCP local");
  }
  return {
    port: address.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function closedLocalPort(): Promise<number> {
  const sink = await openTcpSink();
  const port = sink.port;
  await sink.close();
  return port;
}

afterEach(async () => {
  for (const store of openedStores.splice(0)) store.close();
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) =>
        rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
      ),
  );
  if (originalDataFile === undefined) delete process.env.POS_DATA_FILE;
  else process.env.POS_DATA_FILE = originalDataFile;
});

describe("Aceptación F1 — runtime compartido (F1-07)", () => {
  it("LocalPosStore, tRPC y el runtime de impresión comparten la misma conexión SQLite", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-print-shared-"));
    tempDirectories.push(directory);
    process.env.POS_DATA_FILE = join(directory, "pos.local.json");

    const store = new LocalPosStore();
    openedStores.push(store);
    store.initialize();
    const client = store.getDatabaseClient();

    expect(getSharedDatabase()).toBe(client);

    const runtime = getPrintRuntime(getSharedDatabase(), {
      events: store.getPrintEvents(),
    });
    expect(runtime.db).toBe(client.connection);

    // Un caller tRPC sin `ctx.db` resuelve la misma conexión compartida y responde sin lock.
    const caller = appRouter.createCaller({ actor: ADMIN });
    await expect(caller.printers.list()).resolves.toEqual([]);
    await caller.printers.create({
      commandId: "cmd-shared-printer",
      id: "imp-shared",
      name: "Caja compartida",
      ipAddress: "127.0.0.1",
      port: 9100,
      station: "cashier",
      codepage: "PC858",
      supportsDleEot: false,
    });
    expect(store.getDatabaseClient().connection.prepare("SELECT COUNT(*) AS total FROM printers").get()).toEqual({
      total: 1,
    });
    disposePrintRuntime(client);
  });
});

describe("Aceptación F1 — P-06 impresora apagada / sin papel", () => {
  it("mantiene la comanda en cola, reintenta y la imprime al reconectar sin perderla", async () => {
    const { store, cashier } = createStore();
    configurePrinters(store, [
      { id: "imp-kitchen", name: "Cocina", ip: "10.0.0.10", station: "kitchen" },
    ]);

    let online = false;
    const mock = createMockSocketFactory(async (_data, index) => {
      if (mock.connections[index].host === "10.0.0.10" && !online) {
        throw new Error("ECONNREFUSED");
      }
    });
    let now = new Date("2026-12-18T20:00:00.000Z");
    const events: PrintEvent[] = [];
    store.setPrintEventListener((event) => events.push(event));

    const runtime = getPrintRuntime(store.getDatabaseClient(), {
      connect: mock.factory,
      clock: () => now,
      events: store.getPrintEvents(),
    });
    runtime.worker.stop();

    const product = kitchenProduct(store);
    store.createOrder(cashier.employee.id, {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
      commandId: "cmd-p06-reconnect",
    });
    const queued = runtime.repo.listByStatus("queued");
    expect(queued).toHaveLength(1);
    const job = queued[0]!;

    // Primer intento: impresora apagada -> retry con backoff de 5 s, sin perder el job.
    runtime.worker.processPending();
    await runtime.worker.drain();
    let row = runtime.repo.getById(job.id)!;
    expect(row.status).toBe("retry");
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt).toBe(new Date(now.getTime() + 5_000).toISOString());
    expect(row.payload.textPreview).toContain(product.name);
    expect(printEventStatuses(events)).toEqual(["retry"]);

    // Reconecta antes de agotar intentos: se imprime al vencer el reintento.
    online = true;
    now = new Date(now.getTime() + 5_000);
    runtime.worker.processPending();
    await runtime.worker.drain();
    row = runtime.repo.getById(job.id)!;
    expect(row.status).toBe("done");
    expect(row.attempts).toBe(2);
    expect(row.nextAttemptAt).toBeNull();
    expect(printEventStatuses(events)).toEqual(["retry", "done"]);

    const kitchenConnections = mock.connections.filter((item) => item.host === "10.0.0.10");
    expect(kitchenConnections).toHaveLength(2);
    const printed = Buffer.concat(kitchenConnections[1]!.written).toString("latin1");
    expect(printed).toContain("COCINA");
    expect(printed).toContain("ENV");
  });

  it("al 5.º fallo pasa a dead_letter y aplica fallback con banner sin perder la comanda", async () => {
    const { store, cashier } = createStore();
    configurePrinters(store, [
      { id: "imp-kitchen", name: "Cocina", ip: "10.0.0.10", station: "kitchen" },
      {
        id: "imp-fallback",
        name: "Caja respaldo",
        ip: "10.0.0.11",
        station: "cashier",
        isDefaultFallback: true,
        route: false,
      },
    ]);

    const mock = createMockSocketFactory(async (_data, index) => {
      if (mock.connections[index].host === "10.0.0.10") {
        throw new Error("ECONNREFUSED");
      }
    });
    let now = new Date("2026-12-18T20:00:00.000Z");
    const events: PrintEvent[] = [];
    store.setPrintEventListener((event) => events.push(event));

    const runtime = getPrintRuntime(store.getDatabaseClient(), {
      connect: mock.factory,
      clock: () => now,
      events: store.getPrintEvents(),
    });
    runtime.worker.stop();

    const product = kitchenProduct(store);
    store.createOrder(cashier.employee.id, {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
      commandId: "cmd-p06-fallback",
    });
    const job = runtime.repo.listByStatus("queued")[0]!;

    for (const delayMs of [5_000, 15_000, 60_000, 300_000]) {
      runtime.worker.processPending();
      await runtime.worker.drain();
      const row = runtime.repo.getById(job.id)!;
      expect(row.status).toBe("retry");
      expect(row.nextAttemptAt).toBe(new Date(now.getTime() + delayMs).toISOString());
      now = new Date(now.getTime() + delayMs);
    }

    runtime.worker.processPending();
    await runtime.worker.drain();
    await waitUntil(
      () => runtime.repo.listByPrinter("imp-fallback")[0]?.status === "done",
    );

    const dead = runtime.repo.getById(job.id)!;
    expect(dead.status).toBe("dead_letter");
    expect(dead.attempts).toBe(5);
    expect(dead.lastError).toContain("ECONNREFUSED");

    const fallbackJobs = runtime.repo.listByPrinter("imp-fallback");
    expect(fallbackJobs).toHaveLength(1);
    expect(fallbackJobs[0]).toMatchObject({
      status: "done",
      documentType: "order_delta",
      documentId: job.documentId,
    });
    expect(fallbackJobs[0]!.payload.meta?.fallbackOf).toBe("imp-kitchen");
    expect(fallbackJobs[0]!.payload.textPreview.startsWith("⚠ FALLBACK: Cocina")).toBe(true);
    expect(fallbackJobs[0]!.payload.textPreview).toContain(product.name);

    const fallbackConnection = mock.connections.find((item) => item.host === "10.0.0.11");
    expect(fallbackConnection).toBeTruthy();
    const written = Buffer.concat(fallbackConnection!.written).toString("latin1");
    expect(written).toContain("! FALLBACK: Cocina");
    expect(written.indexOf("FALLBACK")).toBeLessThan(written.indexOf("COCINA"));

    expect(printEventStatuses(events)).toEqual([
      "retry",
      "retry",
      "retry",
      "retry",
      "dead_letter",
      "queued",
      "done",
    ]);
  });
});

describe("Aceptación F1 — P-18 test print", () => {
  it("imprime en <3 s contra impresora activa y offline devuelve PRINTER_OFFLINE sin colgar el servidor", async () => {
    const onlineSink = await openTcpSink();
    try {
      const { store } = createStore();
      const client = store.getDatabaseClient();
      const caller = appRouter.createCaller({ db: client, actor: ADMIN });

      await caller.printers.create({
        commandId: "cmd-p18-create-online",
        id: "imp-p18-online",
        name: "Caja 1",
        ipAddress: "127.0.0.1",
        port: onlineSink.port,
        station: "cashier",
        codepage: "PC858",
        supportsDleEot: false,
      });

      const onlineStartedAt = Date.now();
      const result = await caller.printers.test({
        commandId: "cmd-p18-test-online",
        id: "imp-p18-online",
      });
      const onlineDurationMs = Date.now() - onlineStartedAt;

      expect(result.ok).toBe(true);
      expect(result.status.status).toBe("online");
      expect(onlineDurationMs).toBeLessThan(3_000);
      const printed = Buffer.concat(onlineSink.received).toString("latin1");
      expect(printed).toContain("** TEST DE IMPRESORA **");

      const offlinePort = await closedLocalPort();
      await caller.printers.create({
        commandId: "cmd-p18-create-offline",
        id: "imp-p18-offline",
        name: "Cocina apagada",
        ipAddress: "127.0.0.1",
        port: offlinePort,
        station: "kitchen",
        codepage: "PC858",
        supportsDleEot: false,
      });

      const offlineStartedAt = Date.now();
      await expect(
        caller.printers.test({
          commandId: "cmd-p18-test-offline",
          id: "imp-p18-offline",
        }),
      ).rejects.toMatchObject({ cause: { code: "PRINTER_OFFLINE" } });
      const offlineDurationMs = Date.now() - offlineStartedAt;
      expect(offlineDurationMs).toBeLessThan(3_000);

      // El servidor sigue respondiendo de inmediato tras el fallo de la impresora.
      const healthStartedAt = Date.now();
      await expect(caller.system.health()).resolves.toMatchObject({
        ok: true,
        migration: { diverged: false },
      });
      expect(Date.now() - healthStartedAt).toBeLessThan(500);
      await expect(caller.printers.list()).resolves.toHaveLength(2);
    } finally {
      await onlineSink.close();
    }
  });
});

describe("Aceptación F1 — P-25 reimpresión manual", () => {
  it("crea un job nuevo marcado REIMPRESIÓN / COPIA, audita al actor y no duplica la venta", async () => {
    const { store, cashier } = createStore();
    configurePrinters(store, [
      { id: "imp-cashier", name: "Caja", ip: "10.0.0.90", station: "cashier" },
    ]);

    const mock = createMockSocketFactory(async (_data, index) => {
      if (mock.connections[index].host === "10.0.0.90") throw new Error("ECONNREFUSED");
    });
    const runtime = getPrintRuntime(store.getDatabaseClient(), {
      connect: mock.factory,
      events: store.getPrintEvents(),
    });
    runtime.worker.stop();

    const state = store.publicState();
    const table = state.tables[0]!;
    const product = state.products.find((item) => item.type === "sellable" && item.active)!;
    store.createOrder(cashier.employee.id, {
      origin: "table",
      tableId: table.id,
      items: [{ productId: product.id, qty: 1 }],
      commandId: "cmd-p25-order",
    });
    const sale = store.checkoutTable(
      cashier.employee.id,
      table.id,
      "cash",
      undefined,
      "cmd-p25-sale",
    );

    const queued = runtime.repo.listByStatus("queued").filter((job) => job.documentType === "sale_ticket");
    expect(queued).toHaveLength(1);
    const original = queued[0]!;
    runtime.repo.markDeadLetter(original.id, "Sin papel", "2026-12-18T20:00:01.000Z");

    const beforeRetry = store.publicState();
    expect(beforeRetry.sales).toHaveLength(1);
    expect(beforeRetry.orders).toHaveLength(1);

    const caller = appRouter.createCaller({ db: store.getDatabaseClient(), actor: ADMIN });
    const retried = await caller.printJobs.retry({
      commandId: "cmd-p25-reprint",
      id: original.id,
      reason: "Cliente pidió copia",
    });

    await runtime.worker.drain();

    expect(retried.newJobId).toBeTruthy();
    expect(retried.newJobId).not.toBe(original.id);

    const reprint = runtime.repo.getById(retried.newJobId)!;
    expect(reprint).toMatchObject({
      printerId: "imp-cashier",
      documentType: "sale_ticket",
      documentId: sale.id,
      commandId: "cmd-p25-reprint",
    });
    expect(reprint.payload.meta?.reprintOf).toBe(original.id);
    expect(reprint.payload.textPreview).toContain("REIMPRESIÓN / COPIA");
    expect(reprint.payload.textPreview).toContain(sale.code);
    const bannerBytes = Buffer.from(reprint.payload.bytesBase64, "base64").toString("latin1");
    expect(bannerBytes).toContain("REIMPRESI");
    expect(bannerBytes).toContain("COPIA");

    const audit = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT actor_id, module, action, command_id, entity_id, reason FROM audit_log WHERE module = 'impresion' AND action = 'reprint'",
      )
      .get() as {
      actor_id: string;
      module: string;
      action: string;
      command_id: string;
      entity_id: string;
      reason: string;
    };
    expect(audit).toEqual({
      actor_id: ADMIN.id,
      module: "impresion",
      action: "reprint",
      command_id: "cmd-p25-reprint",
      entity_id: retried.newJobId,
      reason: "Cliente pidió copia",
    });

    const afterRetry = store.publicState();
    expect(afterRetry.sales).toHaveLength(1);
    expect(afterRetry.orders).toHaveLength(1);
    expect(afterRetry.sales[0]?.totalCents).toBe(beforeRetry.sales[0]?.totalCents);

    // El replay del comando devuelve el mismo job y no duplica la reimpresión ni la auditoría.
    const replay = await caller.printJobs.retry({
      commandId: "cmd-p25-reprint",
      id: original.id,
      reason: "Cliente pidió copia",
    });
    expect(replay).toEqual(retried);
    expect(runtime.repo.listByStatus("dead_letter")).toHaveLength(1);
    expect(runtime.repo.listByPrinter("imp-cashier")).toHaveLength(2);
    const auditCount = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT COUNT(*) AS count FROM audit_log WHERE module = 'impresion' AND action = 'reprint'",
      )
      .get() as { count: number };
    expect(auditCount.count).toBe(1);
  });
});
