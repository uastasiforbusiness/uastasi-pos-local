import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import { registerPosSocket, type RegisterPosSocketOptions } from "./socketServer";
import { LocalPosStore } from "./store";
import { toCents } from "../../shared/money";
import { hashSessionToken } from "../modules/acceso/service";
import { getOpenAttendance } from "../modules/personal/service";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };
type ClientOptions = Parameters<typeof createClient>[1];

/** Nombre legacy del estado completo; se construye para no dejar literales en código. */
const LEGACY_FULL_STATE = "pos" + ":state";

const cleanup: Array<() => Promise<void> | void> = [];

function emit<T>(socket: Socket, event: string, payload: unknown) {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  socket.emit(event, payload, (response: SocketResponse<T>) => {
    if (response.ok) resolve(response.data as T);
    else reject(new Error(response.error));
  });
  return promise;
}

function createSocket(url: string, options: ClientOptions = {}) {
  const socket = createClient(url, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
    ...options,
  });
  cleanup.push(() => socket.disconnect());
  return socket;
}

function connectExpectingError(socket: Socket) {
  const { promise, resolve, reject } = Promise.withResolvers<Error>();
  socket.once("connect_error", resolve);
  socket.once("connect", () => reject(new Error("La conexión se aceptó cuando debía rechazarse.")));
  socket.connect();
  return promise;
}

function connectExpectingSuccess(socket: Socket) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.once("connect", () => resolve());
  socket.once("connect_error", error => reject(error));
  socket.connect();
  return promise;
}

async function openSocket(url: string, token: string, options: ClientOptions = {}) {
  const socket = createSocket(url, { ...options, auth: { token } });
  await connectExpectingSuccess(socket);
  return socket;
}

async function openSocketWithAuth(url: string, auth: Record<string, unknown>) {
  const socket = createSocket(url, { auth });
  await connectExpectingSuccess(socket);
  return socket;
}

function waitForEvent<T = Record<string, unknown>>(socket: Socket, event: string): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<T>();
  socket.once(event, (payload: T) => resolve(payload));
  return promise;
}

type SnapshotPayload = {
  generatedAt: string;
  seq: number;
  orders: unknown[];
  settings?: unknown;
  [key: string]: unknown;
};

function requestSnapshot(socket: Socket, payload: unknown = {}) {
  const { promise, resolve, reject } = Promise.withResolvers<SnapshotPayload>();
  socket.once("state:snapshot", (snapshot: SnapshotPayload) => resolve(snapshot));
  socket.emit("state:request", payload, (response: SocketResponse<unknown>) => {
    if (!response?.ok) reject(new Error(response?.error ?? "state:request falló"));
  });
  return promise;
}

function createStoreFixture(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const store = new LocalPosStore(join(directory, "pos.json"));
  store.initialize();
  cleanup.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

function bootstrapStore(store: LocalPosStore) {
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "Socket Test",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Caja", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  return {
    admin: store.authenticate("1234"),
    cashier: store.authenticate("2222"),
    kitchen: store.authenticate("4444"),
  };
}

async function startSocketServer(store: LocalPosStore, options: RegisterPosSocketOptions = {}) {
  const server = createServer();
  const io = new SocketServer(server, { transports: ["websocket"] });
  registerPosSocket(io, store, options);
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => {
    io.close();
    server.close();
  });
  return { io, server, url: `http://127.0.0.1:${port}` };
}

function countAudit(store: LocalPosStore, clause: string, ...params: unknown[]) {
  const row = store
    .getDatabaseClient()
    .connection.prepare(`SELECT COUNT(*) AS count FROM audit_log WHERE ${clause}`)
    .get(...params) as { count: number };
  return Number(row.count);
}

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

describe("Socket.io POS local — seguridad de red (F2-15)", () => {
  it("rechaza el handshake sin token y audita el intento", async () => {
    const store = createStoreFixture("uastasi-socket-no-token-");
    const { url } = await startSocketServer(store);
    const socket = createSocket(url);

    const error = await connectExpectingError(socket);

    expect(error.message).toContain("AUTH_FAILED");
    expect(socket.connected).toBe(false);
    expect(countAudit(store, "module = ? AND detail LIKE ?", "permission_denied", "AUTH_FAILED:%")).toBeGreaterThanOrEqual(1);
  });

  it("rechaza el handshake con token inválido y audita el intento", async () => {
    const store = createStoreFixture("uastasi-socket-bad-token-");
    const { url } = await startSocketServer(store);
    const socket = createSocket(url, { auth: { token: "token-que-no-existe" } });

    const error = await connectExpectingError(socket);

    expect(error.message).toContain("AUTH_FAILED");
    expect(socket.connected).toBe(false);
    expect(countAudit(store, "module = ? AND detail LIKE ?", "permission_denied", "AUTH_FAILED: Token de sesión inválido%")).toBeGreaterThanOrEqual(1);
  });

  it("ignora headers de actor forjados en el handshake y conserva el rol real del token", async () => {
    const store = createStoreFixture("uastasi-socket-forged-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const forgedHeaders = {
      "x-actor-id": sessions.admin.employee.id,
      "x-actor-name": "Admin falso",
      "x-actor-role": "admin",
      "x-pos-actor": JSON.stringify({ id: sessions.admin.employee.id, name: "Admin falso", role: "admin" }),
    };

    const forgedWithoutToken = createSocket(url, { extraHeaders: forgedHeaders });
    const rejected = await connectExpectingError(forgedWithoutToken);
    expect(rejected.message).toContain("AUTH_FAILED");

    const forgedWithCashier = await openSocket(url, sessions.cashier.token, { extraHeaders: forgedHeaders });
    const resumed = await emit<{ employee: { id: string; role: string } }>(forgedWithCashier, "auth:resume", { token: sessions.cashier.token });
    expect(resumed.employee).toMatchObject({ id: sessions.cashier.employee.id, role: "cashier" });
    await expect(emit(forgedWithCashier, "backup:create", {})).rejects.toThrow("No tienes permiso");
  });

  it("deniega un evento a un rol sin permiso y lo registra en auditoría", async () => {
    const store = createStoreFixture("uastasi-socket-denied-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    await expect(emit(kitchen, "cash:open", { openingFloat: 0 })).rejects.toThrow("No tienes permiso");
    await expect(emit(kitchen, "product:save", { name: "Producto prohibido", price: 10 })).rejects.toThrow("No tienes permiso");

    const row = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT actor_id, actor_name, module, entity, entity_id, action FROM audit_log WHERE module = 'permission_denied' AND entity = 'socket' AND entity_id = 'cash:open'",
      )
      .get() as { actor_id: string; actor_name: string; module: string; entity: string; entity_id: string; action: string } | undefined;
    expect(row).toMatchObject({
      actor_id: sessions.kitchen.employee.id,
      actor_name: "Cocina",
      module: "permission_denied",
      entity: "socket",
      entity_id: "cash:open",
      action: "denied",
    });
  });

  it("deniega un evento sin política y lo registra en auditoría", async () => {
    const store = createStoreFixture("uastasi-socket-no-policy-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const { promise: responsePromise, resolve: resolveResponse } =
      Promise.withResolvers<SocketResponse<unknown>>();
    kitchen.emit("evento:sin:policy", {}, resolveResponse);
    const response = await responsePromise;
    expect(response.ok).toBe(false);
    expect(response.error).toContain("No tienes permiso");

    const row = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT actor_id, module, entity, entity_id, action FROM audit_log WHERE module = 'permission_denied' AND entity = 'socket' AND entity_id = 'evento:sin:policy'",
      )
      .get() as { actor_id: string; module: string; entity: string; entity_id: string; action: string } | undefined;
    expect(row).toMatchObject({
      actor_id: sessions.kitchen.employee.id,
      module: "permission_denied",
      entity: "socket",
      entity_id: "evento:sin:policy",
      action: "denied",
    });
  });

  it("rechaza un origen no permitido en producción y acepta uno de la lista blanca", async () => {
    const store = createStoreFixture("uastasi-socket-cors-");
    const admin = store.authenticate("1234");
    const { url } = await startSocketServer(store, {
      nodeEnv: "production",
      allowedOrigins: ["http://localhost:*"],
    });

    const evil = createSocket(url, {
      auth: { token: admin.token },
      extraHeaders: { origin: "http://evil.example" },
    });
    const error = await connectExpectingError(evil);
    expect(error.message).toContain("ORIGIN_NOT_ALLOWED");
    expect(evil.connected).toBe(false);

    const allowed = createSocket(url, {
      auth: { token: admin.token },
      extraHeaders: { origin: "http://localhost:3000" },
    });
    await connectExpectingSuccess(allowed);
    expect(allowed.connected).toBe(true);
  });

  it("reenvía el token en la reconexión y rechaza mientras el token siga inválido", async () => {
    const store = createStoreFixture("uastasi-socket-reconnect-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const socket = createSocket(url, { auth: { token: "token-invalido" } });

    const firstError = await connectExpectingError(socket);
    expect(firstError.message).toContain("AUTH_FAILED");
    expect(socket.connected).toBe(false);

    socket.auth = { token: sessions.admin.token };
    await connectExpectingSuccess(socket);
    expect(socket.connected).toBe(true);
    const session = await emit<{ employee: { role: string } }>(socket, "auth:resume", { token: sessions.admin.token });
    expect(session.employee.role).toBe("admin");
  });

  it("bloquea órdenes y caja por Socket.io hasta completar la activación inicial", async () => {
    const store = createStoreFixture("uastasi-setup-block-");
    const admin = store.authenticate("1234");
    const { url } = await startSocketServer(store);
    const socket = await openSocket(url, admin.token);
    const product = store.publicState().products.find(item => item.type === "sellable")!;

    await expect(emit(socket, "order:create", { origin: "direct", items: [{ productId: product.id, qty: 1 }] })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(socket, "cash:open", { openingFloat: 0 })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(socket, "table:checkout", { tableId: "mesa-prueba", paymentMethod: "cash" })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(socket, "delivery:checkout", { deliveryId: "delivery-prueba", paymentMethod: "cash" })).rejects.toThrow("Completa la activación inicial");
  });
});

describe("Socket.io POS local — eventos incrementales por rol (F2-08)", () => {
  it("emite order:created con sobre canónico al crear una orden y sin estado completo", async () => {
    const store = createStoreFixture("uastasi-socket-order-created-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const product = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "kitchen",
    )!;
    const legacySpy = vi.fn();
    cashier.on(LEGACY_FULL_STATE, legacySpy);
    kitchen.on(LEGACY_FULL_STATE, legacySpy);

    const cashierEvent = waitForEvent(cashier, "order:created");
    const kitchenEvent = waitForEvent(kitchen, "order:created");
    const order = await emit<{ orderIds: string[] }>(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    const [forCashier, forKitchen] = await Promise.all([cashierEvent, kitchenEvent]);

    expect(order.orderIds).toHaveLength(1);
    for (const payload of [forCashier, forKitchen]) {
      expect(payload).toMatchObject({
        orderId: order.orderIds[0],
        station: "kitchen",
        origin: "direct",
        customerName: "Mostrador",
      });
      expect(payload.eventId).toBeTruthy();
      expect(payload.commandId).toBeNull();
      expect(payload.actor).toBe(sessions.cashier.employee.id);
      expect(typeof payload.seq).toBe("number");
      expect(payload.items[0]).toMatchObject({
        productId: product.id,
        name: product.name,
        qty: 1,
        station: "kitchen",
      });
      expect(payload.items[0]).not.toHaveProperty("price");
      expect(payload.items[0]).not.toHaveProperty("cost");
    }
    expect(legacySpy).not.toHaveBeenCalled();
  });

  it("emite order:statusChanged a la estación de cocina", async () => {
    const store = createStoreFixture("uastasi-socket-order-status-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const product = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "kitchen",
    )!;
    const created = waitForEvent(kitchen, "order:created");
    await emit(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    const createdPayload = await created;

    const statusChanged = waitForEvent(kitchen, "order:statusChanged");
    await emit(kitchen, "order:status", {
      orderId: createdPayload.orderId,
      status: "preparing",
    });
    const statusPayload = await statusChanged;

    expect(statusPayload).toMatchObject({
      orderId: createdPayload.orderId,
      station: "kitchen",
      status: "preparing",
      previousStatus: "pending",
    });
    expect(statusPayload.seq).toBeGreaterThan(createdPayload.seq);
  });

  it("filtra kitchen por estación declarada y solo le entrega comandas de su estación", async () => {
    const store = createStoreFixture("uastasi-socket-kitchen-station-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocketWithAuth(url, {
      token: sessions.kitchen.token,
      station: "kitchen",
    });
    const kitchenProduct = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "kitchen",
    )!;
    const barProduct = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "bar",
    )!;
    const received: Array<Record<string, unknown>> = [];
    kitchen.on("order:created", payload => received.push(payload));

    await emit(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: barProduct.id, qty: 1 }],
    });
    const kitchenCreated = waitForEvent(kitchen, "order:created");
    await emit(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: kitchenProduct.id, qty: 1 }],
    });
    await kitchenCreated;

    expect(received.every(payload => payload.station === "kitchen")).toBe(true);
    expect(received.some(payload => payload.station === "bar")).toBe(false);
  });

  it("cocina NO recibe sale:completed, shift:closed ni auditoría; caja SÍ recibe venta y corte", async () => {
    const store = createStoreFixture("uastasi-socket-role-filter-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const state = store.publicState();
    const table = state.tables[0]!;
    const product = state.products.find(item => item.type === "sellable")!;

    const kitchenForbidden = { sale: [] as unknown[], shift: [] as unknown[], audit: [] as unknown[] };
    kitchen.on("sale:completed", payload => kitchenForbidden.sale.push(payload));
    kitchen.on("shift:closed", payload => kitchenForbidden.shift.push(payload));
    for (const event of ["audit:fraudAlert", "audit:entry-recorded"]) {
      kitchen.on(event, payload => kitchenForbidden.audit.push(payload));
    }

    await emit(cashier, "cash:open", { openingFloat: 100 });
    await emit(cashier, "order:create", {
      origin: "table",
      tableId: table.id,
      items: [{ productId: product.id, qty: 1 }],
    });
    const saleEvent = waitForEvent(cashier, "sale:completed");
    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "cash" });
    const salePayload = await saleEvent;
    const shiftEvent = waitForEvent(cashier, "shift:closed");
    await emit(cashier, "cash:close", { countedCash: 100 });
    const shiftPayload = await shiftEvent;

    expect(salePayload).toMatchObject({
      saleId: expect.any(String),
      folio: expect.stringMatching(/^VTA-/),
      paymentMethod: "cash",
      orderIds: expect.any(Array),
    });
    expect(Number.isInteger(salePayload.totalCents)).toBe(true);
    expect(Number.isInteger(salePayload.subtotalCents)).toBe(true);
    expect(Number.isInteger(salePayload.taxCents)).toBe(true);
    expect(
      salePayload.payments.reduce((sum: number, payment: { amountCents: number }) => sum + payment.amountCents, 0),
    ).toBe(salePayload.totalCents);
    expect(shiftPayload).toMatchObject({
      shiftId: expect.any(String),
      countedCents: 10_000,
    });
    expect(Number.isInteger(shiftPayload.expectedCents)).toBe(true);
    expect(Number.isInteger(shiftPayload.differenceCents)).toBe(true);

    // F3-01: cerrar el turno revoca la sesión de caja; se abre una sesión nueva
    // para la barrera de orden posterior.
    const cashierAfterClose = await openSocket(url, store.authenticate("2222").token);
    const barrier = waitForEvent(kitchen, "order:created");
    await emit(cashierAfterClose, "order:create", {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    await barrier;

    expect(kitchenForbidden.sale).toEqual([]);
    expect(kitchenForbidden.shift).toEqual([]);
    expect(kitchenForbidden.audit).toEqual([]);
  });

  it("registra y sincroniza un cobro dividido con transferencia en centavos", async () => {
    const store = createStoreFixture("uastasi-split-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const state = store.publicState();
    const table = state.tables[0]!;
    const product = state.products.find(item => item.type === "sellable")!;
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    const total = Number(((product.priceCents / 100) * 1.16).toFixed(2));
    const salePromise = waitForEvent(cashier, "sale:completed");

    await emit(cashier, "table:checkout", {
      tableId: table.id,
      paymentMethod: "mixed",
      payments: [
        { method: "cash", amount: 2, label: "Persona 1" },
        { method: "transfer", amount: Number((total - 2).toFixed(2)), label: "Persona 2" },
      ],
    });
    const sale = await salePromise;

    expect(sale.paymentMethod).toBe("mixed");
    expect(sale.payments).toEqual([
      { method: "cash", amountCents: 200, label: "Persona 1" },
      { method: "transfer", amountCents: toCents(Number((total - 2).toFixed(2))), label: "Persona 2" },
    ]);
    expect(sale.payments.reduce((sum: number, payment: { amountCents: number }) => sum + payment.amountCents, 0)).toBe(sale.totalCents);
  });

  it("state:request devuelve state:snapshot filtrado por rol solo al socket que lo pide", async () => {
    const store = createStoreFixture("uastasi-role-snapshot-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const table = store.publicState().tables[0]!;
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "cash" });
    expect(store.publicState().sales.length).toBeGreaterThan(0);

    const cashierSnapshots = vi.fn();
    cashier.on("state:snapshot", cashierSnapshots);
    const snapshot = await requestSnapshot(kitchen);

    expect(snapshot.orders.length).toBeGreaterThan(0);
    expect(snapshot.settings).toBeDefined();
    expect(typeof snapshot.seq).toBe("number");
    for (const key of ["sales", "shifts", "cashMovements", "audit", "employees", "reports", "openShift", "attendance", "inventoryMovements", "deliveries"]) {
      expect(snapshot).not.toHaveProperty(key);
    }
    expect(cashierSnapshots).not.toHaveBeenCalled();
  });

  it("calcula el snapshot una sola vez por state:request", async () => {
    const store = createStoreFixture("uastasi-snapshot-once-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const spy = vi.spyOn(store, "publicState");
    await requestSnapshot(cashier);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("ya no difunde estado completo por conexión ni por acciones (legacy broadcast eliminado)", async () => {
    const store = createStoreFixture("uastasi-no-full-broadcast-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const legacySpy = vi.fn();
    const cashier = createSocket(url, { auth: { token: sessions.cashier.token } });
    cashier.on(LEGACY_FULL_STATE, legacySpy);
    await connectExpectingSuccess(cashier);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    kitchen.on(LEGACY_FULL_STATE, legacySpy);
    const product = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "kitchen",
    )!;

    await requestSnapshot(kitchen);
    const created = waitForEvent(kitchen, "order:created");
    await emit(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    const createdPayload = await created;
    const statusChanged = waitForEvent(kitchen, "order:statusChanged");
    await emit(kitchen, "order:status", {
      orderId: createdPayload.orderId,
      status: "preparing",
    });
    await statusChanged;

    expect(legacySpy).not.toHaveBeenCalled();
  });

  it("reconexión: pide snapshot bajo demanda y no recibe estado completo por acciones ajenas", async () => {
    const store = createStoreFixture("uastasi-socket-reconnect-snapshot-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const snapshots: SnapshotPayload[] = [];
    kitchen.on("state:snapshot", payload => snapshots.push(payload));

    const first = await requestSnapshot(kitchen);
    expect(snapshots).toHaveLength(1);
    expect(first.seq).toBeGreaterThanOrEqual(0);

    const table = store.publicState().tables[0]!;
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    await emit(cashier, "cash:open", { openingFloat: 0 });
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "cash" });

    // Espera una comanda visible a cocina como barrera: si la acción ajena
    // hubiera difundido estado completo, ya habría llegado antes.
    const barrier = waitForEvent(kitchen, "order:created");
    await emit(cashier, "order:create", { origin: "direct", items: [{ productId: product.id, qty: 1 }] });
    await barrier;
    expect(snapshots).toHaveLength(1);

    kitchen.disconnect();
    const reconnected = await openSocket(url, sessions.kitchen.token);
    const second = await requestSnapshot(reconnected);
    expect(typeof second.seq).toBe("number");
    expect(second.orders.length).toBeGreaterThan(0);
  });

  it("seq monotónico: dos eventos seguidos tienen seq creciente", async () => {
    const store = createStoreFixture("uastasi-seq-monotonic-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const product = store.publicState().products.find(
      item => item.type === "sellable" && item.station === "kitchen",
    )!;

    const created = waitForEvent(admin, "order:created");
    await emit(cashier, "order:create", {
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    const createdPayload = await created;
    const statusChanged = waitForEvent(admin, "order:statusChanged");
    await emit(admin, "order:status", {
      orderId: createdPayload.orderId,
      status: "preparing",
    });
    const statusPayload = await statusChanged;

    expect(typeof createdPayload.seq).toBe("number");
    expect(typeof statusPayload.seq).toBe("number");
    expect(statusPayload.seq).toBeGreaterThan(createdPayload.seq);
  });

  it("invalida sesiones existentes después de restaurar un respaldo y corta los sockets", async () => {
    const store = createStoreFixture("uastasi-restore-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const admin = await openSocket(url, sessions.admin.token);
    const backup = await emit<{ fileName: string }>(admin, "backup:create", {});
    const expired = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    admin.once("auth:expired", () => expired.resolve());
    admin.once("disconnect", () => disconnected.resolve());

    await emit(admin, "backup:restore", { fileName: backup.fileName });
    await expired.promise;
    await disconnected.promise;
    expect(admin.connected).toBe(false);

    const reopened = createSocket(url, { auth: { token: sessions.admin.token } });
    const reconnectError = await connectExpectingError(reopened);
    expect(reconnectError.message).toContain("AUTH_FAILED");
  });

  it("emite eventos de impresión solo a caja y admin, no a cocina", async () => {
    const store = createStoreFixture("uastasi-print-events-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const admin = await openSocket(url, sessions.admin.token);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const received = { admin: [] as unknown[], cashier: [] as unknown[], kitchen: [] as unknown[] };
    for (const [name, socket] of Object.entries({ admin, cashier, kitchen })) {
      socket.on("print:jobUpdated", payload => received[name as keyof typeof received].push(payload));
      socket.on("printer:statusChanged", payload => received[name as keyof typeof received].push(payload));
    }

    store.getPrintEvents().jobUpdated({ jobId: "job-1", printerId: "imp-kitchen", status: "queued", commandId: "cmd-1" });
    store.getPrintEvents().printerStatusChanged({ printerId: "imp-kitchen", status: "online" });

    await requestSnapshot(kitchen);
    await requestSnapshot(cashier);
    await requestSnapshot(admin);

    expect(received.admin).toHaveLength(2);
    expect(received.cashier).toHaveLength(2);
    expect(received.kitchen).toHaveLength(0);
  });
});

describe("Socket.io POS local — expiración por idle (F3-01)", () => {
  it("el job de expiración revoca sesiones idle, emite auth:expired reason='idle' solo al empleado y no cierra fichaje", async () => {
    const store = createStoreFixture("uastasi-socket-idle-job-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store, { sessionExpiryIntervalMs: 25 });
    const admin = await openSocket(url, sessions.admin.token);
    const cashier = await openSocket(url, sessions.cashier.token);
    const adminExpired = vi.fn();
    admin.on("auth:expired", adminExpired);
    const expired = waitForEvent<{ reason: string; message?: string }>(cashier, "auth:expired");
    const disconnected = Promise.withResolvers<void>();
    cashier.once("disconnect", () => disconnected.resolve());

    const db = store.getDatabaseClient().connection;
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(
      new Date(Date.now() - 11 * 60_000).toISOString(),
      hashSessionToken(sessions.cashier.token),
    );

    const payload = await expired;
    await disconnected.promise;
    expect(payload.reason).toBe("idle");
    expect(payload.message).toContain("inactividad");
    expect(cashier.connected).toBe(false);
    expect(admin.connected).toBe(true);
    expect(adminExpired).not.toHaveBeenCalled();
    expect(getOpenAttendance(db, sessions.cashier.employee.id)).not.toBeNull();
    expect(getOpenAttendance(db, sessions.admin.employee.id)).not.toBeNull();

    const auditRows = db
      .prepare("SELECT * FROM audit_log WHERE action = 'expire_idle'")
      .all() as unknown[];
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    const rawAudit = JSON.stringify(auditRows);
    expect(rawAudit).not.toContain(sessions.cashier.token);
    expect(rawAudit).not.toContain(hashSessionToken(sessions.cashier.token));
    expect(rawAudit).toContain(sessions.cashier.employee.id);
    expect(rawAudit).toContain("idle");

    const row = db
      .prepare("SELECT revoked_reason FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(sessions.cashier.token)) as { revoked_reason: string | null };
    expect(row.revoked_reason).toBe("idle");

    const reconnect = createSocket(url, { auth: { token: sessions.cashier.token } });
    const reconnectError = await connectExpectingError(reconnect);
    expect(reconnectError.message).toContain("AUTH_FAILED");
  });

  it("una acción de socket con sesión idle responde auth:expired con reason='idle'", async () => {
    const store = createStoreFixture("uastasi-socket-idle-action-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store, { sessionExpiryIntervalMs: 0 });
    const cashier = await openSocket(url, sessions.cashier.token);
    const expired = waitForEvent<{ reason: string; message?: string }>(cashier, "auth:expired");

    const db = store.getDatabaseClient().connection;
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(
      new Date(Date.now() - 11 * 60_000).toISOString(),
      hashSessionToken(sessions.cashier.token),
    );

    const request = emit(cashier, "state:request", {});
    await expect(request).rejects.toThrow(/inactividad/);
    const payload = await expired;
    expect(payload.reason).toBe("idle");
    expect(payload.message).toContain("inactividad");
    expect(getOpenAttendance(db, sessions.cashier.employee.id)).not.toBeNull();
  });
});
