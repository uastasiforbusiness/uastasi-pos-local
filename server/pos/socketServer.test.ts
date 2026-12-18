import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import { registerPosSocket } from "./socketServer";
import { LocalPosStore } from "./store";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };

const cleanup: Array<() => Promise<void> | void> = [];

function emit<T>(socket: Socket, event: string, payload: unknown) {
  return new Promise<T>((resolve, reject) => {
    socket.emit(event, payload, (response: SocketResponse<T>) => response.ok ? resolve(response.data as T) : reject(new Error(response.error)));
  });
}

function nextState(socket: Socket) {
  return new Promise<any>(resolve => socket.once("pos:state", resolve));
}

function connected(socket: Socket) {
  return new Promise<void>(resolve => socket.connected ? resolve() : socket.once("connect", () => resolve()));
}

function bootstrapStore(store: LocalPosStore) {
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, { businessName: "Socket Test", profile: "restaurant", taxRate: 0.16, deliveryFee: 0, adminPin: "1234", staff: [{ name: "Caja", role: "cashier", pin: "2222" }, { name: "Cocina", role: "kitchen", pin: "4444" }] });
}

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

describe("Socket.io POS local", () => {
  it("no expone el estado operativo a una estación sin PIN", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-private-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const anonymous = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { anonymous.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    let stateReceived = false;
    anonymous.on("pos:state", () => { stateReceived = true; });
    await connected(anonymous);
    await new Promise(resolve => setTimeout(resolve, 40));

    expect(stateReceived).toBe(false);
  });

  it("bloquea temporalmente intentos repetidos de PIN inválido", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-pin-limit-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const station = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { station.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(station);
    for (let attempt = 0; attempt < 5; attempt += 1) await expect(emit(station, "auth:pin", { pin: "9999" })).rejects.toThrow("PIN inválido");

    await expect(emit(station, "auth:pin", { pin: "1234" })).rejects.toThrow("Demasiados intentos");
  });

  it("no bloquea a otra estación de la misma IP cuando una falla su PIN", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-pin-stations-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    // Ambas estaciones comparten IP (127.0.0.1): el bloqueo debe ser por estación, no por red.
    const clumsy = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    const cashier = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { clumsy.disconnect(); cashier.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await Promise.all([connected(clumsy), connected(cashier)]);
    for (let attempt = 0; attempt < 5; attempt += 1) await expect(emit(clumsy, "auth:pin", { pin: "9999" })).rejects.toThrow("PIN inválido");

    await expect(emit(clumsy, "auth:pin", { pin: "9999" })).rejects.toThrow("Demasiados intentos");
    const session = await emit<{ employee: { role: string } }>(cashier, "auth:pin", { pin: "1234" });
    expect(session.employee.role).toBe("admin");
  });

  it("bloquea órdenes y caja por Socket.io hasta completar la activación inicial", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-setup-block-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const admin = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { admin.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(admin);
    await emit(admin, "auth:pin", { pin: "1234" });
    const product = store.publicState().products.find(item => item.type === "sellable")!;

    await expect(emit(admin, "order:create", { origin: "direct", items: [{ productId: product.id, qty: 1 }] })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(admin, "cash:open", { openingFloat: 0 })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(admin, "table:checkout", { tableId: "mesa-prueba", paymentMethod: "cash" })).rejects.toThrow("Completa la activación inicial");
    await expect(emit(admin, "delivery:checkout", { deliveryId: "delivery-prueba", paymentMethod: "cash" })).rejects.toThrow("Completa la activación inicial");
  });

  it("difunde una nueva orden desde caja a la estación de cocina conectada", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-socket-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const url = `http://127.0.0.1:${port}`;
    const cashier = createClient(url, { transports: ["websocket"], forceNew: true });
    const kitchen = createClient(url, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { cashier.disconnect(); kitchen.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await Promise.all([connected(cashier), connected(kitchen)]);
    await emit(cashier, "auth:pin", { pin: "2222" });
    await emit(kitchen, "auth:pin", { pin: "4444" });
    const kitchenProduct = store.publicState().products.find(product => product.station === "kitchen")!;
    const stateReceivedByKitchen = nextState(kitchen);

    await emit(cashier, "order:create", { origin: "direct", paymentMethod: "cash", items: [{ productId: kitchenProduct.id, qty: 1 }] });
    const synchronizedState = await stateReceivedByKitchen;

    expect(synchronizedState.orders).toEqual(expect.arrayContaining([expect.objectContaining({ station: "kitchen", status: "pending", paymentStatus: "paid" })]));
  });

  it("registra y sincroniza un cobro dividido con transferencia desde caja", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-split-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const cashier = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { cashier.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(cashier);
    await emit(cashier, "auth:pin", { pin: "2222" });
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

  it("invalida sesiones existentes después de restaurar un respaldo", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-restore-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const admin = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { admin.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(admin);
    await emit(admin, "auth:pin", { pin: "1234" });
    const backup = await emit<{ fileName: string }>(admin, "backup:create", {});
    const expired = new Promise(resolve => admin.once("auth:expired", resolve));

    await emit(admin, "backup:restore", { fileName: backup.fileName });
    await expired;

    await expect(emit(admin, "cash:open", { openingFloat: 0 })).rejects.toThrow("Inicia sesión");
  });

  it("filtra el snapshot de cocina: sin ventas, caja ni auditoría", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-role-snapshot-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const url = `http://127.0.0.1:${port}`;
    const cashier = createClient(url, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { cashier.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(cashier);
    await emit(cashier, "auth:pin", { pin: "2222" });
    const table = store.publicState().tables[0]!;
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    await emit(cashier, "order:create", { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    await emit(cashier, "table:checkout", { tableId: table.id, paymentMethod: "cash" });
    expect(store.publicState().sales.length).toBeGreaterThan(0);

    const kitchen = createClient(url, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => kitchen.disconnect());
    await connected(kitchen);
    const kitchenState = nextState(kitchen);
    await emit(kitchen, "auth:pin", { pin: "4444" });
    const snapshot = await kitchenState;

    expect(snapshot.orders.length).toBeGreaterThan(0);
    expect(snapshot.settings).toBeDefined();
    for (const key of ["sales", "shifts", "cashMovements", "audit", "employees", "reports", "openShift", "attendance", "inventoryMovements", "deliveries"]) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  it("no entrega snapshot a una estación sin PIN", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-anonymous-snapshot-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const anonymous = createClient(`http://127.0.0.1:${port}`, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { anonymous.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await connected(anonymous);
    let snapshotReceived = false;
    anonymous.on("state:snapshot", () => { snapshotReceived = true; });

    const { promise: responsePromise, resolve: resolveResponse } = Promise.withResolvers<SocketResponse<unknown>>();
    anonymous.emit("state:request", {}, resolveResponse);
    const response = await responsePromise;

    expect(response.ok).toBe(false);
    expect(snapshotReceived).toBe(false);
  });

  it("calcula el snapshot una sola vez por broadcast", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-broadcast-once-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const url = `http://127.0.0.1:${port}`;
    const cashier = createClient(url, { transports: ["websocket"], forceNew: true });
    const kitchen = createClient(url, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { cashier.disconnect(); kitchen.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await Promise.all([connected(cashier), connected(kitchen)]);
    await emit(cashier, "auth:pin", { pin: "2222" });
    await emit(kitchen, "auth:pin", { pin: "4444" });
    const spy = vi.spyOn(store, "publicState");
    // auth:logout responde su ack después del broadcast: la aserción no depende de un temporizador.
    await emit(cashier, "auth:logout", {});

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("emite eventos de impresión solo a caja y admin, no a cocina ni estaciones anónimas", async () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-print-events-"));
    const store = new LocalPosStore(join(directory, "pos.json"));
    store.initialize();
    bootstrapStore(store);
    const server = createServer();
    const io = new SocketServer(server, { transports: ["websocket"] });
    registerPosSocket(io, store);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const url = `http://127.0.0.1:${port}`;
    const admin = createClient(url, { transports: ["websocket"], forceNew: true });
    const cashier = createClient(url, { transports: ["websocket"], forceNew: true });
    const kitchen = createClient(url, { transports: ["websocket"], forceNew: true });
    const anonymous = createClient(url, { transports: ["websocket"], forceNew: true });
    cleanup.push(() => { admin.disconnect(); cashier.disconnect(); kitchen.disconnect(); anonymous.disconnect(); io.close(); server.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
    await Promise.all([connected(admin), connected(cashier), connected(kitchen), connected(anonymous)]);
    await emit(admin, "auth:pin", { pin: "1234" });
    await emit(cashier, "auth:pin", { pin: "2222" });
    await emit(kitchen, "auth:pin", { pin: "4444" });

    const received = { admin: [] as unknown[], cashier: [] as unknown[], kitchen: [] as unknown[], anonymous: [] as unknown[] };
    for (const [name, socket] of Object.entries({ admin, cashier, kitchen, anonymous })) {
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
    expect(received.anonymous).toHaveLength(0);
  });
});
