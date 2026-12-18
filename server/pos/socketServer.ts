import type { Server, Socket } from "socket.io";
import type { LocalSession } from "./store";
import { LocalPosStore } from "./store";
import { projectStateForRole } from "./roleSnapshot";

type Ack = (result: { ok: boolean; data?: unknown; error?: string }) => void;
type PinAttempt = { count: number; firstAttemptAt: number; blockedUntil: number };

const PIN_ATTEMPT_WINDOW_MS = 5 * 60_000;
const PIN_BLOCK_MS = 5 * 60_000;
const MAX_PIN_ATTEMPTS = 5;
// Capa secundaria por IP: umbral alto para frenar fuerza bruta distribuida sin que
// un empleado despistado bloquee a todo el restaurante que comparte gateway.
const MAX_IP_PIN_ATTEMPTS = 20;

function socketAddress(socket: Socket) {
  return String(socket.handshake.address || "unknown");
}

function pinAttemptKey(socket: Socket) {
  return `${socketAddress(socket)}::${socket.id}`;
}

function ipAttemptKey(socket: Socket) {
  return socketAddress(socket);
}

function attemptBlocked(attempt: PinAttempt | undefined) {
  return Boolean(attempt && attempt.blockedUntil > Date.now());
}

function recordFailure(map: Map<string, PinAttempt>, key: string, maxAttempts: number) {
  const now = Date.now();
  const previous = map.get(key);
  const attempt: PinAttempt = !previous || now - previous.firstAttemptAt > PIN_ATTEMPT_WINDOW_MS
    ? { count: 1, firstAttemptAt: now, blockedUntil: 0 }
    : { ...previous, count: previous.count + 1 };
  if (attempt.count >= maxAttempts) { attempt.blockedUntil = now + PIN_BLOCK_MS; attempt.count = 0; attempt.firstAttemptAt = now; }
  map.set(key, attempt);
}

function assertPinNotBlocked(socket: Socket, pinAttempts: Map<string, PinAttempt>, ipAttempts: Map<string, PinAttempt>) {
  for (const [attempts, key] of [[pinAttempts, pinAttemptKey(socket)], [ipAttempts, ipAttemptKey(socket)]] as const) {
    if (!attemptBlocked(attempts.get(key))) continue;
    const seconds = Math.ceil((attempts.get(key)!.blockedUntil - Date.now()) / 1000);
    throw new Error(`Demasiados intentos. Espera ${seconds} segundos antes de volver a intentar.`);
  }
}

function recordFailedPin(socket: Socket, pinAttempts: Map<string, PinAttempt>, ipAttempts: Map<string, PinAttempt>) {
  recordFailure(pinAttempts, pinAttemptKey(socket), MAX_PIN_ATTEMPTS);
  recordFailure(ipAttempts, ipAttemptKey(socket), MAX_IP_PIN_ATTEMPTS);
}

function broadcastState(io: Server, store: LocalPosStore) {
  store.setConnectedStations(io.sockets.sockets.size);
  // Un solo snapshot por broadcast; cada rol se proyecta una vez y se reutiliza entre estaciones.
  const state = store.publicState();
  const snapshots = new Map<string, Record<string, any>>();
  for (const station of Array.from(io.sockets.sockets.values())) {
    const session = station.data.posSession as LocalSession | null;
    if (!session) continue;
    const cacheKey = session.employee.role === "courier" ? `courier:${session.employee.id}` : session.employee.role;
    let snapshot = snapshots.get(cacheKey);
    if (!snapshot) {
      snapshot = projectStateForRole(state, session.employee.role, session.employee.id);
      snapshots.set(cacheKey, snapshot);
    }
    station.emit("pos:state", snapshot);
  }
}

function clearStationSessions(io: Server) {
  for (const station of Array.from(io.sockets.sockets.values())) {
    station.data.posSession = null;
    station.emit("auth:expired", { reason: "Se restauró un respaldo local. Inicia sesión nuevamente." });
  }
}

/** `print:jobUpdated` y `printer:statusChanged` solo los ven Caja y Admin (`RN-RT-03`). */
const PRINT_EVENT_ROLES = new Set(["cashier", "admin"]);

function receivesPrintEvents(socket: Socket) {
  const session = socket.data.posSession as LocalSession | null;
  return Boolean(session && PRINT_EVENT_ROLES.has(session.employee.role));
}

function broadcastPrintEvents(io: Server, store: LocalPosStore) {
  store.setPrintEventListener(event => {
    for (const station of Array.from(io.sockets.sockets.values())) {
      if (!receivesPrintEvents(station)) continue;
      station.emit(event.type, event.payload);
    }
  });
}

function bindAction(socket: Socket, event: string, handler: (payload: any, session: LocalSession) => unknown, store: LocalPosStore, io: Server, getSession: () => LocalSession | null) {
  socket.on(event, (payload: any, ack: Ack = () => undefined) => {
    try {
      const session = getSession();
      if (!session) throw new Error("Inicia sesión con tu PIN para continuar.");
      const data = handler(payload, session);
      broadcastState(io, store);
      ack({ ok: true, data });
    } catch (error) {
      ack({ ok: false, error: error instanceof Error ? error.message : "No fue posible completar la operación." });
    }
  });
}

export function registerPosSocket(io: Server, store: LocalPosStore) {
  const pinAttempts = new Map<string, PinAttempt>();
  const ipAttempts = new Map<string, PinAttempt>();
  broadcastPrintEvents(io, store);
  io.on("connection", socket => {
    socket.data.posSession = null;
    const getSession = () => (socket.data.posSession as LocalSession | null) || null;
    store.setConnectedStations(io.sockets.sockets.size);
    broadcastState(io, store);

    socket.on("auth:pin", (payload: { pin?: string }, ack: Ack = () => undefined) => {
      try {
        assertPinNotBlocked(socket, pinAttempts, ipAttempts);
        const session = store.authenticate(String(payload?.pin || ""));
        socket.data.posSession = session;
        pinAttempts.delete(pinAttemptKey(socket));
        broadcastState(io, store);
        ack({ ok: true, data: session });
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith("Demasiados intentos"))) recordFailedPin(socket, pinAttempts, ipAttempts);
        ack({ ok: false, error: error instanceof Error ? error.message : "No fue posible iniciar sesión." });
      }
    });

    socket.on("auth:resume", (payload: { token?: string }, ack: Ack = () => undefined) => {
      try {
        const session = store.resume(String(payload?.token || ""));
        socket.data.posSession = session;
        socket.emit("pos:state", projectStateForRole(store.publicState(), session.employee.role, session.employee.id));
        ack({ ok: true, data: session });
      } catch (error) {
        ack({ ok: false, error: error instanceof Error ? error.message : "La sesión local no pudo restaurarse." });
      }
    });

    socket.on("state:request", (...args: unknown[]) => {
      const last = args[args.length - 1];
      const ack: Ack = typeof last === "function" ? last as Ack : () => undefined;
      const session = getSession();
      if (!session) { ack({ ok: false, error: "Inicia sesión con tu PIN para continuar." }); return; }
      socket.emit("state:snapshot", projectStateForRole(store.publicState(), session.employee.role, session.employee.id));
      ack({ ok: true });
    });

    socket.on("auth:logout", (_payload: unknown, ack: Ack = () => undefined) => {
      const session = getSession();
      if (session) store.logout(session.token);
      socket.data.posSession = null;
      broadcastState(io, store);
      ack({ ok: true });
    });

    socket.on("disconnect", () => { pinAttempts.delete(pinAttemptKey(socket)); broadcastState(io, store); });

    bindAction(socket, "order:create", (payload, current) => store.createOrder(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "order:status", (payload, current) => store.updateOrderStatus(current.employee.id, payload.orderId, payload.status, payload.commandId), store, io, getSession);
    bindAction(socket, "delivery:update", (payload, current) => store.updateDelivery(current.employee.id, payload.deliveryId, payload.update), store, io, getSession);
    bindAction(socket, "table:checkout", (payload, current) => store.checkoutTable(current.employee.id, payload.tableId, payload.paymentMethod, payload.payments, payload.commandId), store, io, getSession);
    bindAction(socket, "table:transfer", (payload, current) => store.transferTable(current.employee.id, payload.fromTableId, payload.toTableId), store, io, getSession);
    bindAction(socket, "delivery:checkout", (payload, current) => store.checkoutDelivery(current.employee.id, payload.deliveryId, payload.paymentMethod, payload.payments, payload.commandId), store, io, getSession);
    bindAction(socket, "cash:open", (payload, current) => store.openShift(current.employee.id, payload.openingFloat), store, io, getSession);
    bindAction(socket, "cash:move", (payload, current) => store.addCashMovement(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "cash:close", (payload, current) => store.closeShift(current.employee.id, payload.countedCash), store, io, getSession);
    bindAction(socket, "product:save", (payload, current) => store.saveProduct(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "recipe:save", (payload, current) => store.saveRecipe(current.employee.id, payload.productId, payload.recipe), store, io, getSession);
    bindAction(socket, "inventory:adjust", (payload, current) => store.adjustInventory(current.employee.id, payload.productId, payload.update), store, io, getSession);
    bindAction(socket, "employee:save", (payload, current) => store.saveEmployee(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "business:configure", (payload, current) => store.configureBusiness(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "setup:complete", (payload, current) => store.completeInitialSetup(current.employee.id, payload), store, io, getSession);
    bindAction(socket, "backup:create", (_payload, current) => store.createBackup(current.employee.id), store, io, getSession);
    socket.on("backup:restore", (payload: { fileName?: string }, ack: Ack = () => undefined) => {
      try {
        const session = getSession();
        if (!session) throw new Error("Inicia sesión con tu PIN para continuar.");
        const data = store.restoreBackup(session.employee.id, String(payload?.fileName || ""));
        clearStationSessions(io);
        broadcastState(io, store);
        ack({ ok: true, data });
      } catch (error) {
        ack({ ok: false, error: error instanceof Error ? error.message : "No fue posible restaurar el respaldo." });
      }
    });
  });
}
