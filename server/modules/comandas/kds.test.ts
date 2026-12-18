import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import { registerPosSocket } from "../../pos/socketServer";
import { LocalPosStore, type Order } from "../../pos/store";
import { ackKdsWatermark, getKdsAck } from "../tiempo-real/service";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };
type ClientOptions = Parameters<typeof createClient>[1];
type SnapshotPayload = {
  generatedAt: string;
  seq: number;
  orders: Array<Record<string, unknown>>;
  [key: string]: unknown;
};
type ReplayEvent = { type: string; payload: Record<string, unknown> };

const cleanup: Array<() => Promise<void> | void> = [];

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

function connectExpectingSuccess(socket: Socket) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.once("connect", () => resolve());
  socket.once("connect_error", error => reject(error));
  socket.connect();
  return promise;
}

function connectExpectingError(socket: Socket) {
  const { promise, resolve, reject } = Promise.withResolvers<Error>();
  socket.once("connect_error", resolve);
  socket.once("connect", () => reject(new Error("La conexión se aceptó cuando debía rechazarse.")));
  socket.connect();
  return promise;
}

async function openSocket(url: string, token: string, options: ClientOptions = {}) {
  const socket = createSocket(url, { ...options, auth: { token } });
  await connectExpectingSuccess(socket);
  return socket;
}

function emit<T>(socket: Socket, event: string, payload: unknown) {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  socket.emit(event, payload, (response: SocketResponse<T>) => {
    if (response.ok) resolve(response.data as T);
    else reject(new Error(response.error));
  });
  return promise;
}

function waitForEvent<T = Record<string, unknown>>(socket: Socket, event: string) {
  const { promise, resolve } = Promise.withResolvers<T>();
  socket.once(event, (payload: T) => resolve(payload));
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
    businessName: "KDS Test",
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
  return {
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
  return { io, server, url: `http://127.0.0.1:${port}` };
}

function kitchenProduct(store: LocalPosStore) {
  return store.publicState().products.find(
    item => item.type === "sellable" && item.station === "kitchen",
  )!;
}

async function createKitchenOrder(cashier: Socket, store: LocalPosStore) {
  const created = waitForEvent<Record<string, unknown>>(cashier, "order:created");
  const result = await emit<{ orderIds: string[] }>(cashier, "order:create", {
    origin: "direct",
    items: [{ productId: kitchenProduct(store).id, qty: 1 }],
  });
  const event = await created;
  return { orderId: result.orderIds[0]!, createdEvent: event };
}

/**
 * Envía `state:request` recolectando snapshot + eventos incrementales emitidos
 * por el servidor para este socket. El ack del servidor llega después del replay.
 */
async function requestSnapshotWithReplay(
  socket: Socket,
  payload: Record<string, unknown>,
): Promise<{ snapshot: SnapshotPayload; events: ReplayEvent[] }> {
  const events: ReplayEvent[] = [];
  const types = [
    "order:created",
    "order:statusChanged",
    "sale:completed",
    "shift:closed",
    "delivery:updated",
    "print:jobUpdated",
    "printer:statusChanged",
  ];
  const listeners = types.map(type => {
    const listener = (eventPayload: Record<string, unknown>) => {
      events.push({ type, payload: eventPayload });
    };
    socket.on(type, listener);
    return [type, listener] as const;
  });
  const snapshotPromise = waitForEvent<SnapshotPayload>(socket, "state:snapshot");
  const ackPromise = emit<unknown>(socket, "state:request", payload);
  const snapshot = await snapshotPromise;
  await ackPromise;
  // El ack confirma que el servidor ya emitió el replay; deja drenar el socket.
  await new Promise(resolve => setTimeout(resolve, 30));
  for (const [type, listener] of listeners) socket.off(type, listener);
  return { snapshot, events };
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

describe("KDS idempotente con seq watermark y kds:ack (F3-02)", () => {
  it("orders.status_seq se incrementa en cada cambio de estado y se expone en el snapshot", async () => {
    const store = createStoreFixture("uastasi-kds-status-seq-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const { orderId } = await createKitchenOrder(cashier, store);

    const initial = (store.publicState().orders as Order[]).find(order => order.id === orderId)!;
    expect(initial.statusSeq).toBe(0);

    await emit(kitchen, "order:status", { orderId, status: "preparing" });
    const preparing = (store.publicState().orders as Order[]).find(order => order.id === orderId)!;
    expect(preparing.statusSeq).toBe(1);

    await emit(kitchen, "order:status", { orderId, status: "ready" });
    const ready = (store.publicState().orders as Order[]).find(order => order.id === orderId)!;
    expect(ready.statusSeq).toBe(2);

    const { snapshot } = await requestSnapshotWithReplay(kitchen, { lastSeq: 2 });
    const snapshotOrder = snapshot.orders.find(order => order.id === orderId)!;
    expect(snapshotOrder.status).toBe("ready");
    expect(snapshotOrder.statusSeq).toBe(2);
  });

  it("kds:ack persiste el watermark por pantalla en kds_acks", async () => {
    const store = createStoreFixture("uastasi-kds-ack-persist-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const result = await emit<{ ackedSeq: number }>(kitchen, "kds:ack", {
      screenId: "kds-cocina-1",
      lastSeq: 5,
    });
    expect(result).toEqual({ ackedSeq: 5 });
    expect(getKdsAck(store.getDatabaseClient().connection, "kds-cocina-1")).toMatchObject({
      screenId: "kds-cocina-1",
      lastSeq: 5,
    });
  });

  it("ack repetido con el mismo lastSeq es idempotente: sin error y sin cambio en DB", async () => {
    const store = createStoreFixture("uastasi-kds-ack-repeat-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    await emit(kitchen, "kds:ack", { screenId: "kds-repeat", lastSeq: 4 });
    const first = getKdsAck(store.getDatabaseClient().connection, "kds-repeat")!;
    await new Promise(resolve => setTimeout(resolve, 10));
    const repeated = await emit<{ ackedSeq: number }>(kitchen, "kds:ack", {
      screenId: "kds-repeat",
      lastSeq: 4,
    });
    const second = getKdsAck(store.getDatabaseClient().connection, "kds-repeat")!;

    expect(repeated).toEqual({ ackedSeq: 4 });
    expect(second.lastSeq).toBe(4);
    expect(second.updatedAt).toBe(first.updatedAt);
  });

  it("ack menor al watermark actual es no-op: no retrocede ni cambia updated_at", async () => {
    const store = createStoreFixture("uastasi-kds-ack-lower-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const admin = await openSocket(url, sessions.admin.token);

    await emit(admin, "kds:ack", { screenId: "kds-lower", lastSeq: 8 });
    const before = getKdsAck(store.getDatabaseClient().connection, "kds-lower")!;
    const result = await emit<{ ackedSeq: number }>(admin, "kds:ack", {
      screenId: "kds-lower",
      lastSeq: 3,
    });
    const after = getKdsAck(store.getDatabaseClient().connection, "kds-lower")!;

    expect(result).toEqual({ ackedSeq: 8 });
    expect(after.lastSeq).toBe(8);
    expect(after.updatedAt).toBe(before.updatedAt);
  });

  it("kds:ack sin token se rechaza en el handshake (política F2-15) y se audita", async () => {
    const store = createStoreFixture("uastasi-kds-ack-no-token-");
    bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const socket = createSocket(url);
    const error = await connectExpectingError(socket);

    expect(error.message).toMatch(/AUTH_FAILED|UNAUTHORIZED/);
    expect(countAudit(store, "module = ? AND detail LIKE ?", "permission_denied", "AUTH_FAILED:%")).toBeGreaterThanOrEqual(1);
  });

  it("kds:ack con rol mesero responde FORBIDDEN y deja auditoría de permiso denegado", async () => {
    const store = createStoreFixture("uastasi-kds-ack-waiter-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const waiter = await openSocket(url, sessions.waiter.token);

    await expect(
      emit(waiter, "kds:ack", { screenId: "kds-mesero", lastSeq: 1 }),
    ).rejects.toThrow(/FORBIDDEN/);
    expect(
      countAudit(
        store,
        "module = ? AND entity = ? AND entity_id = ?",
        "permission_denied",
        "socket",
        "kds:ack",
      ),
    ).toBeGreaterThanOrEqual(1);
    expect(getKdsAck(store.getDatabaseClient().connection, "kds-mesero")).toBeNull();
  });

  it("reconexión con lastSeq=X recibe snapshot actual + eventos con seq > X", async () => {
    const store = createStoreFixture("uastasi-kds-reconnect-replay-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const { orderId, createdEvent } = await createKitchenOrder(cashier, store);
    const lastSeq = Number(createdEvent.seq);
    kitchen.disconnect();

    const statusEvent = waitForEvent<Record<string, unknown>>(admin, "order:statusChanged");
    await emit(admin, "order:status", { orderId, status: "preparing" });
    const statusPayload = await statusEvent;
    expect(Number(statusPayload.seq)).toBeGreaterThan(lastSeq);

    const reconnected = await openSocket(url, sessions.kitchen.token);
    const { snapshot, events } = await requestSnapshotWithReplay(reconnected, {
      screenId: "kds-cocina-replay",
      lastSeq,
    });

    expect(snapshot.orders.find(order => order.id === orderId)).toMatchObject({
      status: "preparing",
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(event => Number(event.payload.seq) > lastSeq)).toBe(true);
    expect(events.some(event => event.type === "order:statusChanged" && Number(event.payload.seq) === Number(statusPayload.seq))).toBe(true);
  });

  it("reconexión con lastSeq=X no recibe eventos con seq ≤ X (sin duplicados)", async () => {
    const store = createStoreFixture("uastasi-kds-reconnect-no-dup-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const { orderId } = await createKitchenOrder(cashier, store);
    const statusEvent = waitForEvent<Record<string, unknown>>(admin, "order:statusChanged");
    await emit(admin, "order:status", { orderId, status: "preparing" });
    const statusPayload = await statusEvent;
    const lastSeq = Number(statusPayload.seq);
    kitchen.disconnect();

    const reconnected = await openSocket(url, sessions.kitchen.token);
    const { snapshot, events } = await requestSnapshotWithReplay(reconnected, {
      screenId: "kds-cocina-no-dup",
      lastSeq,
    });

    expect(snapshot.seq).toBeGreaterThanOrEqual(lastSeq);
    expect(events).toHaveLength(0);
  });

  it("KDS desconectado durante un cambio de estado recupera el estado actual en el snapshot", async () => {
    const store = createStoreFixture("uastasi-kds-offline-snapshot-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const { orderId, createdEvent } = await createKitchenOrder(cashier, store);
    kitchen.disconnect();

    await emit(admin, "order:status", { orderId, status: "preparing" });
    await emit(admin, "order:status", { orderId, status: "ready" });

    const reconnected = await openSocket(url, sessions.kitchen.token);
    const { snapshot } = await requestSnapshotWithReplay(reconnected, {
      screenId: "kds-cocina-offline",
      lastSeq: Number(createdEvent.seq),
    });
    expect(snapshot.orders.find(order => order.id === orderId)).toMatchObject({
      status: "ready",
      statusSeq: 2,
    });
  });

  it("el replay respeta el watermark persistido: no re-emite seq ≤ ack aunque el cliente pida lastSeq=0", async () => {
    const store = createStoreFixture("uastasi-kds-ack-watermark-replay-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);

    const { orderId } = await createKitchenOrder(cashier, store);
    const statusEvent = waitForEvent<Record<string, unknown>>(admin, "order:statusChanged");
    await emit(admin, "order:status", { orderId, status: "preparing" });
    const statusPayload = await statusEvent;
    const ackedSeq = Number(statusPayload.seq);
    await emit(admin, "kds:ack", { screenId: "kds-watermark", lastSeq: ackedSeq });
    kitchen.disconnect();

    // Un evento posterior al ack sí debe reenviarse.
    const readyEvent = waitForEvent<Record<string, unknown>>(admin, "order:statusChanged");
    await emit(admin, "order:status", { orderId, status: "ready" });
    const readyPayload = await readyEvent;
    const readySeq = Number(readyPayload.seq);
    expect(readySeq).toBeGreaterThan(ackedSeq);

    const reconnected = await openSocket(url, sessions.kitchen.token);
    const { events } = await requestSnapshotWithReplay(reconnected, {
      screenId: "kds-watermark",
      lastSeq: 0,
    });
    expect(events.every(event => Number(event.payload.seq) > ackedSeq)).toBe(true);
    expect(events.map(event => Number(event.payload.seq))).toContain(readySeq);
  });

  it("el watermark sobrevive un reinicio simulado del store (persistido en SQLite)", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-kds-restart-"));
    const path = join(directory, "pos.json");
    const store = new LocalPosStore(path);
    store.initialize();
    const first = store.authenticate("1234");
    store.completeInitialSetup(first.employee.id, {
      businessName: "KDS Restart",
      profile: "restaurant",
      taxRate: 0.16,
      deliveryFee: 0,
      adminPin: "1234",
      staff: [
        { name: "Caja", role: "cashier", pin: "2222" },
        { name: "Cocina", role: "kitchen", pin: "4444" },
      ],
    });
    ackKdsWatermark(store.getDatabaseClient().connection, {
      screenId: "kds-restart",
      lastSeq: 9,
      updatedAt: "2026-12-18T00:00:00.000Z",
    });
    store.close();

    const reopened = new LocalPosStore(path);
    reopened.initialize();
    try {
      expect(getKdsAck(reopened.getDatabaseClient().connection, "kds-restart")).toMatchObject({
        screenId: "kds-restart",
        lastSeq: 9,
      });
    } finally {
      reopened.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
