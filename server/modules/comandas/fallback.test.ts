/**
 * F3-03 — Fallback a papel cuando el KDS de una estación está offline
 * (RN-KDS-08). Cubre servicio Comandas (v2) y ruta real Socket.io + store.
 */

import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createSocketClient, type Socket } from "socket.io-client";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { registerPosSocket } from "../../pos/socketServer";
import { LocalPosStore } from "../../pos/store";
import {
  createCategory,
  saveProduct,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { createPrinter, setPrinterRoute, setSetting } from "../configuracion/service";
import {
  getKdsStationPresence,
  recordKdsHeartbeat,
} from "../tiempo-real/service";
import { ComandasEventEmitter, type ComandasEvent } from "./events";
import { createOrder, getOrder, type ComandasMutationContext } from "./service";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const TS = "2026-12-18T10:00:00.000Z";
const PRINT_CONTEXT = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
};
const BASE_CONTEXT: ComandasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  deviceId: "caja-1",
};
const CATALOG_CONTEXT: CatalogoMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
};

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };
type ClientOptions = Parameters<typeof createSocketClient>[1];

const clients: PosDbClient[] = [];
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const task of cleanup.splice(0).reverse()) {
    await task();
  }
  for (const client of clients.splice(0)) client.close();
});

function configureStationPrinter(client: PosDbClient, station: "kitchen" | "bar") {
  const printerId = `imp-${station}`;
  client.withTransaction(tx => {
    createPrinter(tx, {
      ...PRINT_CONTEXT,
      id: printerId,
      name: `Impresora ${station}`,
      ipAddress: station === "kitchen" ? "192.168.1.50" : "192.168.1.51",
      port: 9100,
      station,
      paperWidthMm: 80,
      codepage: "PC858",
      supportsDleEot: false,
      isDefaultFallback: false,
    });
    setPrinterRoute(tx, {
      ...PRINT_CONTEXT,
      station,
      categoryId: null,
      printerId,
      priority: 0,
    });
  });
  return printerId;
}

function createV2Client(options: { printer?: boolean } = {}): {
  client: PosDbClient;
  productId: string;
  printerId: string | null;
} {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  client.connection
    .prepare(
      `INSERT INTO business_profile (id, name, active, activated_at, updated_by, updated_at)
       VALUES ('restaurante', 'Restaurante', 1, ?, 'test', ?)`,
    )
    .run(TS, TS);
  clients.push(client);

  const category = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
  );
  const product = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BURGER-FBK",
      name: "Hamburguesa",
      categoryId: category.id,
      trackStock: false,
      priceCents: 5_000,
      costCents: 1_500,
    }),
  ).product;
  const printerId = options.printer === false ? null : configureStationPrinter(client, "kitchen");
  return { client, productId: product.id, printerId };
}

function createOrderWithEvents(
  client: PosDbClient,
  productId: string,
  commandId: string,
): { orderId: string; events: ComandasEvent[] } {
  const events: ComandasEvent[] = [];
  const emitter = new ComandasEventEmitter(event => events.push(event));
  const result = client.withTransaction(tx =>
    createOrder(
      tx,
      { ...BASE_CONTEXT, commandId },
      { origin: "direct", items: [{ productId, qty: 1 }] },
      { events: emitter },
    ),
  );
  return { orderId: result.orderIds[0]!, events };
}

function orderDeltaJobs(client: PosDbClient, commandId: string) {
  return client.connection
    .prepare(
      `SELECT id, printer_id, document_type, status, command_id
       FROM print_jobs WHERE command_id = ? AND document_type = 'order_delta'
       ORDER BY created_at, id`,
    )
    .all(commandId) as Array<Record<string, unknown>>;
}

function fallbackAuditCount(client: PosDbClient): number {
  const row = client.connection
    .prepare(
      `SELECT COUNT(*) AS total FROM audit_log
       WHERE module = 'kds' AND action = 'kds:fallback_activated'`,
    )
    .get() as { total: number };
  return row.total;
}

/* -------------------------------------------------------------------------- */
/* Servicio Comandas (v2)                                                     */
/* -------------------------------------------------------------------------- */

describe("F3-03 — fallback KDS a papel (Comandas)", () => {
  it("KDS conectado: emite order:created y deja solo el job normal de la estación", () => {
    const { client, productId, printerId } = createV2Client();
    recordKdsHeartbeat(client.connection, { station: "kitchen", at: TS });

    expect(getKdsStationPresence(client.connection, "kitchen", { now: TS }).online).toBe(true);

    const { orderId, events } = createOrderWithEvents(client, productId, "cmd-online-1");
    const created = events.filter(event => event.type === "order:created");
    expect(created).toHaveLength(1);
    expect(created[0]!.payload.orderId).toBe(orderId);
    expect(events.some(event => event.type === "kds:fallback_activated")).toBe(false);

    const jobs = orderDeltaJobs(client, "cmd-online-1");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.printer_id).toBe(printerId);
    expect(fallbackAuditCount(client)).toBe(0);
  });

  it("KDS offline: encola order_delta en la impresora de la estación, audita y emite kds:fallback_activated", () => {
    const { client, productId, printerId } = createV2Client();
    const { orderId, events } = createOrderWithEvents(client, productId, "cmd-offline-1");

    const jobs = orderDeltaJobs(client, "cmd-offline-1");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.printer_id).toBe(printerId);

    const fallback = events.find(event => event.type === "kds:fallback_activated");
    expect(fallback).toBeDefined();
    if (!fallback || fallback.type !== "kds:fallback_activated") return;
    expect(fallback.payload).toMatchObject({
      orderId,
      station: "kitchen",
      stationId: "kitchen",
      station_id: "kitchen",
      fallbackStatus: "queued",
      printerId,
      thresholdSeconds: 90,
    });
    expect(fallback.payload.jobId).toBe(jobs[0]!.id);

    const audit = client.connection
      .prepare(
        `SELECT module, entity, action, new_value FROM audit_log
         WHERE module = 'kds' AND action = 'kds:fallback_activated'`,
      )
      .get() as Record<string, string>;
    expect(audit.action).toBe("kds:fallback_activated");
    expect(JSON.parse(audit.new_value)).toMatchObject({
      station_id: "kitchen",
      orderId,
      fallbackStatus: "queued",
    });
  });

  it("KDS reconecta: futuras comandas vuelven a modo normal y no duplican jobs", () => {
    const { client, productId } = createV2Client();
    const first = createOrderWithEvents(client, productId, "cmd-reconnect-1");
    expect(first.events.some(event => event.type === "kds:fallback_activated")).toBe(true);

    // La estación vuelve a reportar heartbeat (conexión/reconexión KDS).
    recordKdsHeartbeat(client.connection, { station: "kitchen", at: TS });
    const second = createOrderWithEvents(client, productId, "cmd-reconnect-2");
    expect(second.events.some(event => event.type === "order:created")).toBe(true);
    expect(second.events.some(event => event.type === "kds:fallback_activated")).toBe(false);

    expect(orderDeltaJobs(client, "cmd-reconnect-1")).toHaveLength(1);
    expect(orderDeltaJobs(client, "cmd-reconnect-2")).toHaveLength(1);
    expect(fallbackAuditCount(client)).toBe(1);
  });

  it("umbral configurable: kds.offline_threshold_seconds decide si la estación está offline", () => {
    const { client, productId } = createV2Client();
    // Heartbeat 30 s antes del instante de la comanda: online con default 90 s.
    recordKdsHeartbeat(client.connection, {
      station: "kitchen",
      at: "2026-12-18T09:59:30.000Z",
    });

    const online = createOrderWithEvents(client, productId, "cmd-threshold-1");
    expect(online.events.some(event => event.type === "kds:fallback_activated")).toBe(false);

    client.withTransaction(tx =>
      setSetting(tx, {
        actorId: "emp-admin",
        actorName: "Admin",
        updatedAt: TS,
        commandId: "cmd-set-threshold",
        key: "kds.offline_threshold_seconds",
        category: "kds",
        value: 10,
      }),
    );
    const presence = getKdsStationPresence(client.connection, "kitchen", { now: TS });
    expect(presence.thresholdSeconds).toBe(10);
    expect(presence.online).toBe(false);

    const offline = createOrderWithEvents(client, productId, "cmd-threshold-2");
    const fallback = offline.events.find(event => event.type === "kds:fallback_activated");
    expect(fallback).toBeDefined();
    if (fallback && fallback.type === "kds:fallback_activated") {
      expect(fallback.payload.thresholdSeconds).toBe(10);
      expect(fallback.payload.fallbackStatus).toBe("queued");
    }
  });

  it("KDS offline y sin impresora: no bloquea la comanda, avisa missing_printer y audita", () => {
    const { client, productId } = createV2Client({ printer: false });
    const { orderId, events } = createOrderWithEvents(client, productId, "cmd-no-printer");

    expect(getOrder(client.connection, orderId)).not.toBeNull();
    expect(orderDeltaJobs(client, "cmd-no-printer")).toHaveLength(0);

    const fallback = events.find(event => event.type === "kds:fallback_activated");
    expect(fallback).toBeDefined();
    if (!fallback || fallback.type !== "kds:fallback_activated") return;
    expect(fallback.payload.fallbackStatus).toBe("missing_printer");
    expect(fallback.payload.error).toMatch(/MISSING_PRINTER/);
    expect(fallback.payload.station_id).toBe("kitchen");
    expect(fallbackAuditCount(client)).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Socket.io real: aviso a Caja y ciclo conectar/desconectar/reconectar KDS   */
/* -------------------------------------------------------------------------- */

function connectSocket(url: string, token: string, options: ClientOptions = {}) {
  const socket = createSocketClient(url, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
    auth: { token },
    ...options,
  });
  cleanup.push(() => socket.disconnect());
  return socket;
}

async function openSocket(url: string, token: string, options: ClientOptions = {}) {
  const socket = connectSocket(url, token, options);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.once("connect", () => resolve());
  socket.once("connect_error", error => reject(error));
  socket.connect();
  await promise;
  return socket;
}

function emitAck<T>(socket: Socket, event: string, payload: unknown) {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  socket.emit(event, payload, (response: SocketResponse<T>) => {
    if (response.ok) resolve(response.data as T);
    else reject(new Error(response.error));
  });
  return promise;
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("Tiempo de espera agotado");
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

function createStoreFixture() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-f3-03-"));
  const store = new LocalPosStore(join(directory, "pos.local.json"));
  store.initialize();
  cleanup.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "Fallback Test",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Caja", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  store.saveEmployee(admin.employee.id, {
    name: "Mesero",
    role: "waiter",
    hourlyRate: 4.5,
    pin: "3333",
  });
  const client = store.getDatabaseClient();
  // `printer_routes.category_id` referencia `categories` (dueño: Catálogo).
  client.connection.exec("CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY)");
  configureStationPrinter(client, "kitchen");
  return {
    store,
    admin: store.authenticate("1234"),
    cashier: store.authenticate("2222"),
    kitchen: store.authenticate("4444"),
    waiter: store.authenticate("3333"),
  };
}

async function startSocketServer(store: LocalPosStore) {
  const server = createServer();
  const io = new SocketServer(server, { transports: ["websocket"] });
  registerPosSocket(io, store);
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => {
    io.close();
    server.close();
  });
  return `http://127.0.0.1:${port}`;
}

function kitchenProductId(store: LocalPosStore): string {
  const product = store
    .publicState()
    .products.find(item => item.type === "sellable" && item.station === "kitchen");
  if (!product) throw new Error("Sin producto de cocina en el seed");
  return product.id;
}

function storeOrderDeltaJobs(store: LocalPosStore, commandId: string) {
  return store
    .getDatabaseClient()
    .connection.prepare(
      `SELECT id, printer_id, document_type, command_id FROM print_jobs
       WHERE command_id = ? AND document_type = 'order_delta'`,
    )
    .all(commandId) as Array<Record<string, unknown>>;
}

describe("F3-03 — fallback KDS vía Socket.io", () => {
  it("kds:fallback_activated llega solo a roles autorizados (Caja/Admin) y no a mesero", async () => {
    const { store, admin, cashier, waiter } = createStoreFixture();
    const url = await startSocketServer(store);
    const cashierSocket = await openSocket(url, cashier.token);
    const adminSocket = await openSocket(url, admin.token);
    const waiterSocket = await openSocket(url, waiter.token);

    const received = { cashier: 0, admin: 0, waiter: 0 };
    const cashierPayloads: Array<Record<string, unknown>> = [];
    cashierSocket.on("kds:fallback_activated", payload => {
      received.cashier += 1;
      cashierPayloads.push(payload as Record<string, unknown>);
    });
    adminSocket.on("kds:fallback_activated", () => {
      received.admin += 1;
    });
    waiterSocket.on("kds:fallback_activated", () => {
      received.waiter += 1;
    });

    await emitAck<{ orderIds: string[] }>(cashierSocket, "order:create", {
      commandId: "cmd-socket-roles",
      origin: "direct",
      items: [{ productId: kitchenProductId(store), qty: 1 }],
    });
    await waitFor(() => received.cashier === 1 && received.admin === 1);
    await new Promise(resolve => setTimeout(resolve, 80));

    expect(received.waiter).toBe(0);
    expect(cashierPayloads[0]).toMatchObject({
      station: "kitchen",
      stationId: "kitchen",
      station_id: "kitchen",
      fallbackStatus: "queued",
    });
    // Un solo job normal/fallback por comanda (idempotencia F1-05 + F3-03).
    expect(storeOrderDeltaJobs(store, "cmd-socket-roles")).toHaveLength(1);
    const audit = store
      .getDatabaseClient()
      .connection.prepare(
        `SELECT COUNT(*) AS total FROM audit_log
         WHERE module = 'kds' AND action = 'kds:fallback_activated'`,
      )
      .get() as { total: number };
    expect(audit.total).toBe(1);
  });

  it("socket KDS conectado evita fallback; al desconectarse se activa; al reconectar vuelve a normal", async () => {
    const { store, cashier, kitchen } = createStoreFixture();
    const url = await startSocketServer(store);
    const cashierSocket = await openSocket(url, cashier.token);
    const kitchenSocket = await openSocket(url, kitchen.token);
    const connection = store.getDatabaseClient().connection;

    // La conexión KDS registra heartbeat de estación.
    await waitFor(() => getKdsStationPresence(connection, "kitchen").online);

    const events: string[] = [];
    cashierSocket.onAny((event: string) => {
      if (event === "kds:fallback_activated") events.push(event);
    });
    const productId = kitchenProductId(store);

    // 1) KDS conectado: sin fallback, un solo job.
    await emitAck(cashierSocket, "order:create", {
      commandId: "cmd-kds-online",
      origin: "direct",
      items: [{ productId, qty: 1 }],
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(events).toHaveLength(0);
    expect(storeOrderDeltaJobs(store, "cmd-kds-online")).toHaveLength(1);

    // 2) KDS desconectado: fallback y aviso a Caja.
    kitchenSocket.disconnect();
    await waitFor(() => !getKdsStationPresence(connection, "kitchen").online);
    await emitAck(cashierSocket, "order:create", {
      commandId: "cmd-kds-offline",
      origin: "direct",
      items: [{ productId, qty: 1 }],
    });
    await waitFor(() => events.length === 1);
    expect(storeOrderDeltaJobs(store, "cmd-kds-offline")).toHaveLength(1);

    // 3) KDS reconectado: nueva comanda vuelve a modo normal.
    const reconnected = await openSocket(url, kitchen.token);
    await waitFor(() => getKdsStationPresence(connection, "kitchen").online);
    expect(reconnected.connected).toBe(true);
    await emitAck(cashierSocket, "order:create", {
      commandId: "cmd-kds-reconnected",
      origin: "direct",
      items: [{ productId, qty: 1 }],
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(events).toHaveLength(1);
    expect(storeOrderDeltaJobs(store, "cmd-kds-reconnected")).toHaveLength(1);
  });
});
