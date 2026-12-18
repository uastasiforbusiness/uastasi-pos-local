/**
 * Aceptación F3 (F3-09): escenarios que ya existían en pruebas de módulo pero
 * no tenían etiqueta P-XX explícita (P-07 KDS reconnect, P-28 PIN rate limit).
 */

import express from "express";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import { registerBodyParsers } from "../_core/bodyLimits";
import { createPinLoginHandler } from "../pos/authHttp";
import { registerPosSocket } from "../pos/socketServer";
import { LocalPosStore } from "../pos/store";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

type SocketResponse<T> = { ok: boolean; data?: T; error?: string };
type SnapshotPayload = {
  generatedAt: string;
  seq: number;
  orders: Array<Record<string, unknown>>;
  [key: string]: unknown;
};
type ReplayEvent = { type: string; payload: Record<string, unknown> };

const cleanup: Array<() => Promise<void> | void> = [];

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
    businessName: "Aceptación F3",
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
  return { url: `http://127.0.0.1:${port}` };
}

function createSocket(url: string, token: string) {
  const socket = createClient(url, {
    auth: { token },
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
  });
  cleanup.push(() => socket.disconnect());
  return socket;
}

function connectSocket(socket: Socket) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.once("connect", () => resolve());
  socket.once("connect_error", reject);
  socket.connect();
  return promise;
}

async function openSocket(url: string, token: string) {
  const socket = createSocket(url, token);
  await connectSocket(socket);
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

function kitchenProduct(store: LocalPosStore) {
  return store.publicState().products.find(
    item => item.type === "sellable" && item.station === "kitchen",
  )!;
}

async function requestSnapshotWithReplay(
  socket: Socket,
  payload: Record<string, unknown>,
): Promise<{ snapshot: SnapshotPayload; events: ReplayEvent[] }> {
  const events: ReplayEvent[] = [];
  const types = ["order:created", "order:statusChanged"];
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
  await new Promise(resolve => setTimeout(resolve, 30));
  for (const [type, listener] of listeners) socket.off(type, listener);
  return { snapshot, events };
}

async function startLoginServer(store: LocalPosStore) {
  const app = express();
  registerBodyParsers(app);
  app.post("/api/auth/login", createPinLoginHandler(store));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${port}`;
}

async function login(url: string, pin: string, deviceId: string) {
  const response = await fetch(`${url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-device-id": deviceId },
    body: JSON.stringify({ pin }),
  });
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

describe("Aceptación F3 — P-07 KDS reconecta sin duplicar ni perder tickets", () => {
  it("P-07: reconexión con seq watermark recupera ambos tickets y no reenvía eventos ya confirmados", async () => {
    const store = createStoreFixture("uastasi-f309-p07-");
    const sessions = bootstrapStore(store);
    const { url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const admin = await openSocket(url, sessions.admin.token);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const productId = kitchenProduct(store).id;

    const createdA = waitForEvent<Record<string, unknown>>(cashier, "order:created");
    const resultA = await emit<{ orderIds: string[] }>(cashier, "order:create", {
      origin: "direct",
      items: [{ productId, qty: 1 }],
    });
    const eventA = await createdA;
    const orderA = resultA.orderIds[0]!;
    const seqA = Number(eventA.seq);
    await emit(kitchen, "kds:ack", { screenId: "kds-p07", lastSeq: seqA });

    // El KDS se desconecta con su watermark confirmado.
    kitchen.disconnect();

    // Cambio de estado del ticket A mientras el KDS está offline.
    const statusPromise = waitForEvent<Record<string, unknown>>(admin, "order:statusChanged");
    await emit(admin, "order:status", { orderId: orderA, status: "preparing" });
    const statusEvent = await statusPromise;
    const seqStatus = Number(statusEvent.seq);
    expect(seqStatus).toBeGreaterThan(seqA);

    // Ticket B creado mientras el KDS está offline: no se pierde.
    const createdB = waitForEvent<Record<string, unknown>>(cashier, "order:created");
    const resultB = await emit<{ orderIds: string[] }>(cashier, "order:create", {
      origin: "direct",
      items: [{ productId, qty: 1 }],
    });
    const eventB = await createdB;
    const orderB = resultB.orderIds[0]!;
    const seqB = Number(eventB.seq);
    expect(seqB).toBeGreaterThan(seqStatus);

    const reconnected = await openSocket(url, sessions.kitchen.token);
    const { snapshot, events } = await requestSnapshotWithReplay(reconnected, {
      screenId: "kds-p07",
      lastSeq: seqA,
    });

    // No se pierde nada: el snapshot tiene A preparándose y B pendiente.
    expect(snapshot.orders.find(order => order.id === orderA)).toMatchObject({ status: "preparing" });
    expect(snapshot.orders.find(order => order.id === orderB)).toMatchObject({ status: "pending" });

    // No se duplica ni se reenvía lo ya confirmado: cada seq > seqA aparece una sola vez.
    const replaySeqs = events
      .map(event => Number(event.payload.seq))
      .filter(seq => Number.isFinite(seq));
    expect(replaySeqs.every(seq => seq > seqA)).toBe(true);
    expect(replaySeqs).toContain(seqStatus);
    expect(replaySeqs).toContain(seqB);
    expect(new Set(replaySeqs).size).toBe(replaySeqs.length);
    expect(replaySeqs.filter(seq => seq === seqA)).toHaveLength(0);
  });
});

describe("Aceptación F3 — P-28 rate limit de PIN activo", () => {
  it("P-28: cinco PIN inválidos bloquean el dispositivo con PIN_RATE_LIMITED", async () => {
    const store = createStoreFixture("uastasi-f309-p28-");
    bootstrapStore(store);
    const url = await startLoginServer(store);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await login(url, "9999", "estacion-p28");
      expect(failed.status).toBe(401);
      expect(failed.payload).toMatchObject({ ok: false, code: "AUTH_FAILED" });
    }

    const blocked = await login(url, "2222", "estacion-p28");
    expect(blocked.status).toBe(429);
    expect(blocked.payload).toMatchObject({ ok: false, code: "PIN_RATE_LIMITED" });
    expect(String(blocked.payload.error)).toContain("Demasiados intentos");

    const otherDevice = await login(url, "2222", "estacion-p28-b");
    expect(otherDevice.status).toBe(200);
  });
});
