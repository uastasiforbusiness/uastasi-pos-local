import type { Server, Socket } from "socket.io";
import type { LocalSession, Role } from "./store";
import { LocalPosStore } from "./store";
import { projectStateForRole } from "./roleSnapshot";
import { createAuditService } from "../modules/auditoria/service";
import {
  handshakeOrigin,
  isOriginAllowed,
  resolveSocketAllowedOrigins,
  resolveSocketAuthToken,
} from "./socketSecurity";

type Ack = (result: { ok: boolean; data?: unknown; error?: string }) => void;

/** Snapshot en vivo para las pruebas del middleware de handshake. */
type SocketActor = { id: string; role: Role; name: string };

const ALL_ROLES: readonly Role[] = ["admin", "cashier", "waiter", "kitchen", "courier"];

type EventPolicy = { permission: string; roles: readonly Role[] };

/**
 * Permisos mínimos por evento de Socket.io según `docs/reglas.md` §7.
 * El store sigue validando el dominio; aquí se corta antes de ejecutar y se audita.
 */
export const SOCKET_EVENT_POLICY: Record<string, EventPolicy> = {
  "state:request": { permission: "pos", roles: ALL_ROLES },
  "auth:resume": { permission: "pos", roles: ALL_ROLES },
  "auth:logout": { permission: "pos", roles: ALL_ROLES },
  "order:create": { permission: "pos", roles: ["admin", "cashier", "waiter"] },
  "order:status": { permission: "kds", roles: ["admin", "kitchen"] },
  "delivery:update": { permission: "delivery", roles: ["admin", "cashier", "courier"] },
  "table:transfer": { permission: "tables", roles: ["admin", "cashier", "waiter"] },
  "table:checkout": { permission: "cash", roles: ["admin", "cashier"] },
  "delivery:checkout": { permission: "cash", roles: ["admin", "cashier"] },
  "cash:open": { permission: "cash", roles: ["admin", "cashier"] },
  "cash:move": { permission: "cash", roles: ["admin", "cashier"] },
  "cash:close": { permission: "cash", roles: ["admin", "cashier"] },
  "product:save": { permission: "products", roles: ["admin"] },
  "recipe:save": { permission: "products", roles: ["admin"] },
  "inventory:adjust": { permission: "inventory", roles: ["admin"] },
  "employee:save": { permission: "personal", roles: ["admin"] },
  "business:configure": { permission: "admin", roles: ["admin"] },
  "setup:complete": { permission: "admin", roles: ["admin"] },
  "backup:create": { permission: "admin", roles: ["admin"] },
  "backup:restore": { permission: "admin", roles: ["admin"] },
};

class SocketSessionExpiredError extends Error {}

function socketAddress(socket: Socket) {
  return String(socket.handshake.address || "unknown");
}

type DeniedAuditInput = {
  actorId: string;
  actorName: string;
  entityId: string;
  detail: string;
  newValue?: unknown;
};

function auditSocketDenied(store: LocalPosStore, socket: Socket, input: DeniedAuditInput): void {
  try {
    createAuditService(store.getDatabaseClient().connection, {
      actorId: input.actorId,
      actorName: input.actorName,
      deviceId: null,
      ip: socketAddress(socket),
    }).recordDenied({
      module: "permission_denied",
      entity: "socket",
      entityId: input.entityId,
      detail: input.detail,
      newValue: input.newValue,
    });
  } catch {
    // El rechazo de seguridad nunca se enmascara por un fallo de auditoría.
  }
}

function publicEmployee(employee: ReturnType<LocalPosStore["getEmployeeFromToken"]>) {
  const { pinHash: _pinHash, ...safe } = employee;
  return safe;
}

function sessionFromSocket(store: LocalPosStore, socket: Socket): LocalSession {
  const token = typeof socket.data.token === "string" ? socket.data.token : "";
  if (!token) {
    auditSocketDenied(store, socket, {
      actorId: "anonymous",
      actorName: "Anónimo",
      entityId: "session",
      detail: "AUTH_FAILED: Token de sesión ausente.",
      newValue: { reason: "AUTH_FAILED" },
    });
    throw new SocketSessionExpiredError("Inicia sesión con tu PIN para continuar.");
  }
  try {
    const employee = store.getEmployeeFromToken(token);
    const safe = publicEmployee(employee);
    socket.data.actor = { id: employee.id, role: employee.role, name: employee.name } satisfies SocketActor;
    socket.data.posSession = { token, employee: safe } satisfies LocalSession;
    return { token, employee: safe };
  } catch {
    auditSocketDenied(store, socket, {
      actorId: "anonymous",
      actorName: "Anónimo",
      entityId: "session",
      detail: "AUTH_FAILED: Sesión revocada o expirada.",
      newValue: { reason: "AUTH_FAILED" },
    });
    throw new SocketSessionExpiredError("Inicia sesión con tu PIN para continuar.");
  }
}

function authorizeSocketEvent(store: LocalPosStore, socket: Socket, event: string): LocalSession {
  const session = sessionFromSocket(store, socket);
  const policy = SOCKET_EVENT_POLICY[event];
  if (!policy) {
    auditSocketDenied(store, socket, {
      actorId: "anonymous",
      actorName: "Anónimo",
      entityId: event,
      detail: `FORBIDDEN: Evento sin política de permisos (${event}).`,
      newValue: { role: session.employee.role, action: event },
    });
    throw new Error("No tienes permiso para esta operación.");
  }
  if (!policy.roles.includes(session.employee.role)) {
    auditSocketDenied(store, socket, {
      actorId: session.employee.id,
      actorName: session.employee.name,
      entityId: event,
      detail: `El rol ${session.employee.role} no tiene el permiso ${policy.permission} para ${event}.`,
      newValue: { permission: policy.permission, role: session.employee.role, action: event },
    });
    throw new Error("No tienes permiso para esta operación.");
  }
  return session;
}

function handleSocketFailure(socket: Socket, ack: Ack, error: unknown): void {
  ack({ ok: false, error: error instanceof Error ? error.message : "No fue posible completar la operación." });
  if (error instanceof SocketSessionExpiredError) {
    socket.emit("auth:expired", { reason: error.message });
    setImmediate(() => socket.disconnect(true));
  }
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
    station.data.actor = null;
    station.data.token = null;
    station.data.skipDisconnectBroadcast = true;
    station.emit("auth:expired", { reason: "Se restauró un respaldo local. Inicia sesión nuevamente." });
    setImmediate(() => station.disconnect(true));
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

function bindAction(
  socket: Socket,
  event: string,
  handler: (payload: any, session: LocalSession) => unknown,
  store: LocalPosStore,
  io: Server,
) {
  socket.on(event, (payload: any, ack: Ack = () => undefined) => {
    try {
      const session = authorizeSocketEvent(store, socket, event);
      const data = handler(payload, session);
      broadcastState(io, store);
      ack({ ok: true, data });
    } catch (error) {
      handleSocketFailure(socket, ack, error);
    }
  });
}

export type RegisterPosSocketOptions = {
  allowedOrigins?: readonly string[];
  nodeEnv?: string;
};

export function registerPosSocket(
  io: Server,
  store: LocalPosStore,
  options: RegisterPosSocketOptions = {},
) {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const allowedOrigins = options.allowedOrigins ?? resolveSocketAllowedOrigins({ nodeEnv });

  // Middleware de handshake: primero origen permitido, luego token de sesión válido.
  io.use((socket, next) => {
    const origin = handshakeOrigin(socket.handshake.headers);
    if (origin && !isOriginAllowed(origin, allowedOrigins)) {
      auditSocketDenied(store, socket, {
        actorId: "anonymous",
        actorName: "Anónimo",
        entityId: "handshake",
        detail: "ORIGIN_NOT_ALLOWED: Origen no permitido.",
        newValue: { reason: "ORIGIN_NOT_ALLOWED", origin },
      });
      next(new Error("ORIGIN_NOT_ALLOWED: Origen no permitido."));
      return;
    }
    const token = resolveSocketAuthToken(socket.handshake);
    if (!token) {
      auditSocketDenied(store, socket, {
        actorId: "anonymous",
        actorName: "Anónimo",
        entityId: "handshake",
        detail: "AUTH_FAILED: Token de sesión ausente.",
        newValue: { reason: "AUTH_FAILED" },
      });
      next(new Error("AUTH_FAILED: Token de sesión ausente."));
      return;
    }
    let employee: ReturnType<LocalPosStore["getEmployeeFromToken"]>;
    try {
      employee = store.getEmployeeFromToken(token);
    } catch {
      auditSocketDenied(store, socket, {
        actorId: "anonymous",
        actorName: "Anónimo",
        entityId: "handshake",
        detail: "AUTH_FAILED: Token de sesión inválido o expirado.",
        newValue: { reason: "AUTH_FAILED" },
      });
      next(new Error("AUTH_FAILED: Token de sesión inválido o expirado."));
      return;
    }
    const safe = publicEmployee(employee);
    socket.data.token = token;
    socket.data.actor = { id: employee.id, role: employee.role, name: employee.name } satisfies SocketActor;
    socket.data.posSession = { token, employee: safe } satisfies LocalSession;
    next();
  });

  broadcastPrintEvents(io, store);
  io.on("connection", socket => {
    if (!socket.data.posSession) {
      socket.disconnect(true);
      return;
    }
    store.setConnectedStations(io.sockets.sockets.size);
    broadcastState(io, store);

    socket.on("auth:resume", (payload: { token?: string }, ack: Ack = () => undefined) => {
      try {
        const requested = typeof payload?.token === "string" && payload.token ? payload.token : socket.data.token;
        if (requested !== socket.data.token) {
          auditSocketDenied(store, socket, {
            actorId: "anonymous",
            actorName: "Anónimo",
            entityId: "auth:resume",
            detail: "AUTH_FAILED: El token no corresponde a la sesión del socket.",
            newValue: { reason: "AUTH_FAILED", action: "auth:resume" },
          });
          throw new Error("La sesión local no pudo restaurarse.");
        }
        const session = authorizeSocketEvent(store, socket, "auth:resume");
        socket.emit("pos:state", projectStateForRole(store.publicState(), session.employee.role, session.employee.id));
        ack({ ok: true, data: session });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("state:request", (...args: unknown[]) => {
      const last = args[args.length - 1];
      const ack: Ack = typeof last === "function" ? last as Ack : () => undefined;
      try {
        const session = authorizeSocketEvent(store, socket, "state:request");
        socket.emit("state:snapshot", projectStateForRole(store.publicState(), session.employee.role, session.employee.id));
        ack({ ok: true });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("auth:logout", (_payload: unknown, ack: Ack = () => undefined) => {
      try {
        const session = authorizeSocketEvent(store, socket, "auth:logout");
        store.logout(session.token);
        socket.data.posSession = null;
        socket.data.actor = null;
        socket.data.token = null;
        socket.data.skipDisconnectBroadcast = true;
        broadcastState(io, store);
        ack({ ok: true });
        setImmediate(() => socket.disconnect(true));
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("disconnect", () => {
      // Logout/restore ya difundieron el estado; solo se actualiza el conteo de estaciones.
      if (socket.data.skipDisconnectBroadcast) {
        store.setConnectedStations(io.sockets.sockets.size);
        return;
      }
      broadcastState(io, store);
    });

    bindAction(socket, "order:create", (payload, current) => store.createOrder(current.employee.id, payload), store, io);
    bindAction(socket, "order:status", (payload, current) => store.updateOrderStatus(current.employee.id, payload.orderId, payload.status, payload.commandId), store, io);
    bindAction(socket, "delivery:update", (payload, current) => store.updateDelivery(current.employee.id, payload.deliveryId, payload.update), store, io);
    bindAction(socket, "table:checkout", (payload, current) => store.checkoutTable(current.employee.id, payload.tableId, payload.paymentMethod, payload.payments, payload.commandId), store, io);
    bindAction(socket, "table:transfer", (payload, current) => store.transferTable(current.employee.id, payload.fromTableId, payload.toTableId), store, io);
    bindAction(socket, "delivery:checkout", (payload, current) => store.checkoutDelivery(current.employee.id, payload.deliveryId, payload.paymentMethod, payload.payments, payload.commandId), store, io);
    bindAction(socket, "cash:open", (payload, current) => store.openShift(current.employee.id, payload.openingFloat), store, io);
    bindAction(socket, "cash:move", (payload, current) => store.addCashMovement(current.employee.id, payload), store, io);
    bindAction(socket, "cash:close", (payload, current) => store.closeShift(current.employee.id, payload.countedCash), store, io);
    bindAction(socket, "product:save", (payload, current) => store.saveProduct(current.employee.id, payload), store, io);
    bindAction(socket, "recipe:save", (payload, current) => store.saveRecipe(current.employee.id, payload.productId, payload.recipe), store, io);
    bindAction(socket, "inventory:adjust", (payload, current) => store.adjustInventory(current.employee.id, payload.productId, payload.update), store, io);
    bindAction(socket, "employee:save", (payload, current) => store.saveEmployee(current.employee.id, payload), store, io);
    bindAction(socket, "business:configure", (payload, current) => store.configureBusiness(current.employee.id, payload), store, io);
    bindAction(socket, "setup:complete", (payload, current) => store.completeInitialSetup(current.employee.id, payload), store, io);
    bindAction(socket, "backup:create", (_payload, current) => store.createBackup(current.employee.id), store, io);
    socket.on("backup:restore", (payload: { fileName?: string }, ack: Ack = () => undefined) => {
      try {
        const session = authorizeSocketEvent(store, socket, "backup:restore");
        const data = store.restoreBackup(session.employee.id, String(payload?.fileName || ""));
        clearStationSessions(io);
        broadcastState(io, store);
        ack({ ok: true, data });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });
  });
}
