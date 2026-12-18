import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import { registerPosSocket, type RegisterPosSocketOptions } from "./socketServer";
import { LocalPosStore } from "./store";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };
type ClientOptions = Parameters<typeof createClient>[1];

const cleanup: Array<() => Promise<void> | void> = [];

function emit<T>(socket: Socket, event: string, payload: unknown) {
  return new Promise<T>((resolve, reject) => {
    socket.emit(event, payload, (response: SocketResponse<T>) => {
      if (response.ok) resolve(response.data as T);
      else reject(new Error(response.error));
    });
  });
}

function nextState(socket: Socket) {
  return new Promise<any>(resolve => socket.once("pos:state", resolve));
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
  return new Promise<Error>((resolve, reject) => {
    socket.once("connect_error", resolve);
    socket.once("connect", () => reject(new Error("La conexión se aceptó cuando debía rechazarse.")));
    socket.connect();
  });
}

function connectExpectingSuccess(socket: Socket) {
  return new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", error => reject(error));
    socket.connect();
  });
}

async function openSocket(url: string, token: string, options: ClientOptions = {}) {
  const socket = createSocket(url, { ...options, auth: { token } });
  await connectExpectingSuccess(socket);
  return socket;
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
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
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
    .connection.prepare(`SELECT COUNT(*) AS total FROM audit_log WHERE ${clause}`)
    .get(...params) as { total: number };
  return Number(row.total);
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

  it("permite un evento a un rol autorizado y difunde el estado", async () => {
    const store = createStoreFixture("uastasi-socket-allowed-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    const statePromise = nextState(cashier);

    const order = await emit<{ orderIds: string[] }>(cashier, "order:create", {
      origin: "direct",
      paymentMethod: "cash",
      items: [{ productId: product.id, qty: 1 }],
    });
    const broadcast = await statePromise;

    expect(order.orderIds).toHaveLength(1);
    expect(broadcast.orders).toEqual(expect.arrayContaining([expect.objectContaining({ id: order.orderIds[0] })]));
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

  it("difunde una nueva orden desde caja a la estación de cocina conectada", async () => {
    const store = createStoreFixture("uastasi-socket-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const kitchenProduct = store.publicState().products.find(product => product.station === "kitchen")!;
    const stateReceivedByKitchen = nextState(kitchen);

    await emit(cashier, "order:create", { origin: "direct", paymentMethod: "cash", items: [{ productId: kitchenProduct.id, qty: 1 }] });
    const synchronizedState = await stateReceivedByKitchen;

    expect(synchronizedState.orders).toEqual(expect.arrayContaining([expect.objectContaining({ station: "kitchen", status: "pending", paymentStatus: "paid" })]));
  });

  it("registra y sincroniza un cobro dividido con transferencia desde caja", async () => {
    const store = createStoreFixture("uastasi-split-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const state = store.publicState();
    const table = state.tables[0]!;
    const product = state.products.find(item => item.type === "sellable")!;
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    const afterCheckout = nextState(cashier);
    const total = Number((product.price * 1.16).toFixed(2));

    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "mixed", payments: [{ method: "cash", amount: 2, label: "Persona 1" }, { method: "transfer", amount: Number((total - 2).toFixed(2)), label: "Persona 2" }] });
    const synchronizedState = await afterCheckout;

    expect(synchronizedState.sales[0]).toMatchObject({ paymentMethod: "mixed", payments: [{ method: "cash", amount: 2, label: "Persona 1" }, { method: "transfer", amount: Number((total - 2).toFixed(2)), label: "Persona 2" }] });
  });

  it("invalida sesiones existentes después de restaurar un respaldo y corta los sockets", async () => {
    const store = createStoreFixture("uastasi-restore-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const admin = await openSocket(url, sessions.admin.token);
    const backup = await emit<{ fileName: string }>(admin, "backup:create", {});
    const expired = new Promise(resolve => admin.once("auth:expired", resolve));
    const disconnected = new Promise(resolve => admin.once("disconnect", resolve));

    await emit(admin, "backup:restore", { fileName: backup.fileName });
    await expired;
    await disconnected;
    expect(admin.connected).toBe(false);

    const reopened = createSocket(url, { auth: { token: sessions.admin.token } });
    const reconnectError = await connectExpectingError(reopened);
    expect(reconnectError.message).toContain("AUTH_FAILED");
  });

  it("filtra el snapshot de cocina: sin ventas, caja ni auditoría", async () => {
    const store = createStoreFixture("uastasi-role-snapshot-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const table = store.publicState().tables[0]!;
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "cash" });
    expect(store.publicState().sales.length).toBeGreaterThan(0);

    const kitchen = await openSocket(url, sessions.kitchen.token);
    const snapshotPromise = new Promise<any>(resolve => kitchen.once("state:snapshot", resolve));
    await emit(kitchen, "state:request", {});
    const snapshot = await snapshotPromise;

    expect(snapshot.orders.length).toBeGreaterThan(0);
    expect(snapshot.settings).toBeDefined();
    for (const key of ["sales", "shifts", "cashMovements", "audit", "employees", "reports", "openShift", "attendance", "inventoryMovements", "deliveries"]) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  it("calcula el snapshot una sola vez por broadcast", async () => {
    const store = createStoreFixture("uastasi-broadcast-once-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const spy = vi.spyOn(store, "publicState");
    // auth:logout responde su ack después del broadcast: la aserción no depende de un temporizador.
    await emit(cashier, "auth:logout", {});

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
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
    const cashierJob = new Promise<unknown>(resolve => cashier.once("print:jobUpdated", resolve));
    const cashierStatus = new Promise<unknown>(resolve => cashier.once("printer:statusChanged", resolve));

    store.getPrintEvents().jobUpdated({ jobId: "job-1", printerId: "imp-kitchen", status: "queued", commandId: "cmd-1" });
    store.getPrintEvents().printerStatusChanged({ printerId: "imp-kitchen", status: "online" });

    // La acción posterior difunde `pos:state` a todas las estaciones; cuando cocina
    // lo recibe, cualquier evento de impresión previo ya habría llegado si le correspondiera.
    const kitchenState = nextState(kitchen);
    await emit(cashier, "cash:open", { openingFloat: 0 });
    await Promise.all([cashierJob, cashierStatus, kitchenState]);

    expect(received.admin).toHaveLength(2);
    expect(received.cashier).toHaveLength(2);
    expect(received.kitchen).toHaveLength(0);
  });
});
