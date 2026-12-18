import { randomUUID } from "node:crypto";
import type { Server, Socket } from "socket.io";
import type {
  CreateOrderInput,
  Delivery as LegacyDelivery,
  LocalSession,
  Order as LegacyOrder,
  OrderStatus,
  PaymentInput,
  PaymentMethod,
  Role,
  Sale as LegacySale,
  SaveProductInput,
  Shift as LegacyShift,
  Station,
} from "./store";
import { LocalPosStore } from "./store";
import { createAuditService } from "../modules/auditoria/service";
import { AccessError, expireIdleSessions } from "../modules/acceso/service";
import type { AuthExpiredReason } from "../modules/acceso/events";
import { TiempoRealEvents } from "../modules/tiempo-real/events";
import {
  REALTIME_EVENT_POLICY,
  adjustConnectedSocketCount,
  buildRealtimeEvent,
  registerConnectedStation,
  touchConnectedStation,
  unregisterConnectedStation,
  buildStateSnapshot,
  currentEventSeq,
  filterEventForSession,
  nextEventSeq,
  ackKdsWatermark,
  getKdsOfflineThresholdSeconds,
  getKdsStationPresence,
  isSeqAckedForScreen,
  markKdsStationsOffline,
  recordKdsHeartbeat,
  recordOutboxEvent,
  refreshKdsStations,
  replayEventsForSession,
  resolveReplayAfterSeq,
  type RealtimeEvent,
} from "../modules/tiempo-real/service";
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
 * Permisos mínimos por evento cliente→server de Socket.io según `docs/reglas.md` §7.
 * El store sigue validando el dominio; aquí se corta antes de ejecutar y se audita.
 */
const CLIENT_EVENT_POLICY: Record<string, EventPolicy> = {
  "state:request": { permission: "pos", roles: ALL_ROLES },
  "auth:resume": { permission: "pos", roles: ALL_ROLES },
  "auth:logout": { permission: "pos", roles: ALL_ROLES },
  "order:create": { permission: "pos", roles: ["admin", "cashier", "waiter"] },
  "order:status": { permission: "kds", roles: ["admin", "kitchen"] },
  "kds:ack": { permission: "kds", roles: ["admin", "kitchen"] },
  "kds:heartbeat": { permission: "kds", roles: ["admin", "kitchen"] },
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

/**
 * Política completa de Socket.io: comandos cliente→server (F2-15) + eventos
 * incrementales server→client con sus roles autorizados (F2-08).
 */
export const SOCKET_EVENT_POLICY: Record<string, EventPolicy> = {
  ...CLIENT_EVENT_POLICY,
  ...Object.fromEntries(
    Object.entries(REALTIME_EVENT_POLICY).map(([event, roles]) => [
      event,
      { permission: "stream", roles } satisfies EventPolicy,
    ]),
  ),
};

class SocketSessionExpiredError extends Error {
  constructor(
    message: string,
    readonly reason: AuthExpiredReason = "logout",
  ) {
    super(message);
    this.name = "SocketSessionExpiredError";
  }
}

function wireExpiredReason(error: unknown): AuthExpiredReason {
  if (error instanceof AccessError) {
    if (error.reason === "idle") return "idle";
    if (error.reason === "backup_restore") return "backup_restore";
  }
  return "logout";
}

function socketAddress(socket: Socket) {
  return String(socket.handshake.address || "unknown");
}

function socketHeader(socket: Socket, name: string): string | undefined {
  const auth = socket.handshake.auth as Record<string, unknown> | undefined;
  const authValue = auth?.[name];
  const raw = authValue ?? socket.handshake.headers?.[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function socketDeviceId(socket: Socket): string {
  return socketHeader(socket, "deviceId") ?? socketHeader(socket, "x-device-id") ?? `socket:${socket.id}`;
}

/** Identidad de pantalla KDS: payload explícito o handshake/device persistido en el socket. */
function socketScreenId(socket: Socket, payload?: Record<string, unknown>): string | undefined {
  for (const key of ["screenId", "screen_id", "screen"]) {
    const value = payload?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const stored = socket.data.screenId;
  if (typeof stored === "string" && stored.trim()) return stored.trim();
  return (
    socketHeader(socket, "screenId") ??
    socketHeader(socket, "x-screen-id") ??
    socketHeader(socket, "deviceId") ??
    socketHeader(socket, "x-device-id") ??
    socketDeviceId(socket)
  );
}

function requestObject(payload: unknown): Record<string, unknown> {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : {};
}

function requestedLastSeq(payload: Record<string, unknown>): number | undefined {
  const raw = payload.lastSeq ?? payload.last_seq;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  return undefined;
}

function hasExplicitScreenId(socket: Socket, payload: Record<string, unknown>): boolean {
  for (const key of ["screenId", "screen_id", "screen"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) return true;
  }
  return ["screenId", "x-screen-id"].some(key => Boolean(socketHeader(socket, key)));
}

/** Estación declarada opcionalmente por el handshake (`kitchen`/`bar`). */
function socketStation(socket: Socket): Station | undefined {
  const value = socketHeader(socket, "station") ?? socketHeader(socket, "x-station");
  return value === "kitchen" || value === "bar" ? value : undefined;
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

function auditRealtimePolicyDenied(
  store: LocalPosStore,
  socket: Socket,
  session: LocalSession | null,
  eventType: string,
): void {
  try {
    createAuditService(store.getDatabaseClient().connection, {
      actorId: session?.employee.id ?? "system",
      actorName: session?.employee.name ?? "Tiempo Real",
      deviceId: socketDeviceId(socket),
      ip: socketAddress(socket),
    }).recordDenied({
      module: "permission_denied",
      entity: "socket_event",
      entityId: eventType,
      detail: `FORBIDDEN: Evento incremental sin política de visibilidad (${eventType}).`,
      newValue: { role: session?.employee.role ?? null, event: eventType },
    });
  } catch {
    // Un fallo de auditoría no debe tumbar el despacho de eventos.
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
  } catch (error) {
    auditSocketDenied(store, socket, {
      actorId: "anonymous",
      actorName: "Anónimo",
      entityId: "session",
      detail: "AUTH_FAILED: Sesión revocada o expirada.",
      newValue: { reason: "AUTH_FAILED" },
    });
    const reason = wireExpiredReason(error);
    throw new SocketSessionExpiredError(
      reason === "idle"
        ? "La sesión expiró por inactividad. Inicia sesión con tu PIN para continuar."
        : "Inicia sesión con tu PIN para continuar.",
      reason,
    );
  }
}

function authorizeSocketEvent(store: LocalPosStore, socket: Socket, event: string): LocalSession {
  const session = sessionFromSocket(store, socket);
  const policy = CLIENT_EVENT_POLICY[event];
  if (!policy) {
    auditSocketDenied(store, socket, {
      actorId: session.employee.id,
      actorName: session.employee.name,
      entityId: event,
      detail: `FORBIDDEN: Evento sin política de permisos (${event}).`,
      newValue: { role: session.employee.role, action: event },
    });
    throw new Error("FORBIDDEN: No tienes permiso para esta operación.");
  }
  if (!policy.roles.includes(session.employee.role)) {
    auditSocketDenied(store, socket, {
      actorId: session.employee.id,
      actorName: session.employee.name,
      entityId: event,
      detail: `FORBIDDEN: El rol ${session.employee.role} no tiene el permiso ${policy.permission} para ${event}.`,
      newValue: { permission: policy.permission, role: session.employee.role, action: event },
    });
    throw new Error("FORBIDDEN: No tienes permiso para esta operación.");
  }
  return session;
}

function handleSocketFailure(socket: Socket, ack: Ack, error: unknown): void {
  ack({ ok: false, error: error instanceof Error ? error.message : "No fue posible completar la operación." });
  if (error instanceof SocketSessionExpiredError) {
    socket.emit("auth:expired", { reason: error.reason, message: error.message });
    setImmediate(() => socket.disconnect(true));
  }
}

/* -------------------------------------------------------------------------- */
/* Despacho de eventos incrementales por rol (F2-08)                          */
/* -------------------------------------------------------------------------- */

type PublishContext = {
  socket: Socket;
  store: LocalPosStore;
  io: Server;
  session: LocalSession;
};

/** Entrega un evento ya construido solo a las sesiones cuyo rol lo autoriza. */
function dispatchRealtimeEvent(io: Server, store: LocalPosStore, event: RealtimeEvent): void {
  const connection = store.getDatabaseClient().connection;
  for (const station of Array.from(io.sockets.sockets.values())) {
    const session = station.data.posSession as LocalSession | null;
    if (!session) continue;
    if (
      !filterEventForSession(
        event,
        { role: session.employee.role, employeeId: session.employee.id },
        { station: socketStation(station) },
      )
    ) {
      continue;
    }
    const screenId = station.data.screenId;
    if (typeof screenId === "string" && screenId.trim()) {
      try {
        if (isSeqAckedForScreen(connection, screenId.trim(), event.seq)) continue;
      } catch {
        // Si no se puede consultar el watermark, se conserva la entrega normal.
      }
    }
    station.emit(event.type, event.payload);
  }
}

/**
 * Publica un evento de dominio ya construido por un servicio (p. ej. el job de
 * respaldos automáticos): valida política, escribe outbox y despacha por rol.
 */
export function publishServerEvent(
  io: Server,
  store: LocalPosStore,
  type: string,
  payload: Record<string, unknown>,
): RealtimeEvent | null {
  const event = buildRealtimeEvent(type, payload);
  if (!event) return null;
  try {
    const commandId =
      typeof payload.commandId === "string" && payload.commandId.trim()
        ? payload.commandId.trim()
        : null;
    recordOutboxEvent(store.getDatabaseClient().connection, event, {
      commandId,
      createdAt: typeof payload.timestamp === "string" ? payload.timestamp : undefined,
    });
  } catch {
    // Un fallo del outbox no debe tumbar el job; el evento se entrega igual.
  }
  dispatchRealtimeEvent(io, store, event);
  return event;
}

/**
 * Construye el sobre canónico `{ eventId, commandId, deviceId, actor,
 * timestamp, seq, ...fields }`, valida la política de visibilidad y despacha
 * por rol. Un evento sin política se deniega y se audita.
 */
function publishDomainEvent(
  context: PublishContext,
  clientPayload: unknown,
  type: string,
  fields: Record<string, unknown>,
): RealtimeEvent | null {
  const payloadObject =
    typeof clientPayload === "object" && clientPayload !== null
      ? (clientPayload as Record<string, unknown>)
      : undefined;
  const rawCommandId = payloadObject?.commandId;
  const commandId =
    typeof rawCommandId === "string" && rawCommandId.trim() ? rawCommandId.trim() : null;
  const seq = nextEventSeq(context.store.getDatabaseClient().connection);
  const payload: Record<string, unknown> = {
    eventId: randomUUID(),
    commandId,
    deviceId: socketDeviceId(context.socket),
    actor: context.session.employee.id,
    timestamp: new Date().toISOString(),
    seq,
    ...fields,
  };
  const event = buildRealtimeEvent(type, payload);
  if (!event) {
    auditRealtimePolicyDenied(context.store, context.socket, context.session, type);
    return null;
  }
  try {
    recordOutboxEvent(context.store.getDatabaseClient().connection, event, {
      commandId,
      createdAt: typeof payload.timestamp === "string" ? payload.timestamp : undefined,
    });
  } catch {
    // Un fallo del outbox no debe tumbar la mutación ya persistida; el evento se entrega igual.
  }
  dispatchRealtimeEvent(context.io, context.store, event);
  return event;
}

function emitLegacySaleCompleted(
  context: PublishContext,
  clientPayload: unknown,
  sale: LegacySale,
): void {
  publishDomainEvent(context, clientPayload, "sale:completed", {
    saleId: sale.id,
    folio: sale.code,
    totalCents: sale.totalCents,
    subtotalCents: sale.subtotalCents,
    taxCents: sale.taxCents,
    paymentMethod: sale.paymentMethod,
    payments: sale.payments.map(payment => ({
      method: payment.method,
      amountCents: payment.amountCents,
      ...(payment.label ? { label: payment.label } : {}),
    })),
    orderIds: sale.orderIds,
  });
}

function emitLegacyOrderCreated(
  context: PublishContext,
  clientPayload: unknown,
  order: LegacyOrder,
): void {
  publishDomainEvent(context, clientPayload, "order:created", {
    orderId: order.id,
    groupId: order.groupId,
    station: order.station,
    origin: order.origin,
    ...(order.tableId ? { tableId: order.tableId } : {}),
    ...(order.tableName ? { tableName: order.tableName } : {}),
    ...(order.deliveryId ? { deliveryId: order.deliveryId } : {}),
    customerName: order.customerName,
    items: order.items.map(item => ({
      productId: item.productId,
      name: item.name,
      qty: item.qty,
      ...(item.note ? { note: item.note } : {}),
      station: order.station,
    })),
    note: order.note,
  });
}

function activateLegacyKdsFallback(
  context: PublishContext,
  order: LegacyOrder,
  commandId: string,
): void {
  const connection = context.store.getDatabaseClient().connection;
  let presence: ReturnType<typeof getKdsStationPresence>;
  try {
    presence = getKdsStationPresence(connection, order.station);
  } catch {
    return;
  }
  if (presence.online) return;

  let fallback: {
    queued: boolean;
    jobId: string | null;
    printerId: string | null;
    error?: string;
  };
  try {
    fallback = context.store.ensureKdsFallbackPrint(order, commandId);
  } catch (error) {
    fallback = {
      queued: false,
      jobId: null,
      printerId: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const fallbackStatus = fallback.error ? "missing_printer" : "queued";

  try {
    createAuditService(connection, {
      actorId: context.session.employee.id,
      actorName: context.session.employee.name,
      deviceId: socketDeviceId(context.socket),
      ip: socketAddress(context.socket),
    }).record({
      module: "kds",
      entity: "kds_fallback",
      entityId: order.station,
      action: "kds:fallback_activated",
      detail: `kds:fallback_activated station_id=${order.station} order=${order.id} ${fallbackStatus}${
        fallback.error ? `: ${fallback.error}` : ""
      }`,
      newValue: {
        station: order.station,
        stationId: order.station,
        station_id: order.station,
        orderId: order.id,
        orderCode: order.code,
        groupId: order.groupId,
        printerId: fallback.printerId,
        jobId: fallback.jobId,
        thresholdSeconds: presence.thresholdSeconds,
        lastSeenAt: presence.lastSeenAt,
        fallbackStatus,
        ...(fallback.error ? { error: fallback.error } : {}),
      },
      commandId,
    });
  } catch {
    // La comanda ya quedó confirmada; un fallo de auditoría no la revierte.
  }

  publishDomainEvent(context, { commandId }, "kds:fallback_activated", {
    orderId: order.id,
    orderCode: order.code,
    groupId: order.groupId,
    station: order.station,
    stationId: order.station,
    station_id: order.station,
    thresholdSeconds: presence.thresholdSeconds,
    lastSeenAt: presence.lastSeenAt,
    fallbackStatus,
    printerId: fallback.printerId,
    jobId: fallback.jobId,
    ...(fallback.error ? { error: fallback.error } : {}),
  });
}

function emitLegacyDeliveryUpdated(
  context: PublishContext,
  clientPayload: unknown,
  delivery: LegacyDelivery,
): void {
  publishDomainEvent(context, clientPayload, "delivery:updated", {
    deliveryId: delivery.id,
    status: delivery.status,
    courierId: delivery.courierId,
    paymentStatus: delivery.paymentStatus,
  });
}

/** `state:request` → `state:snapshot` filtrado por rol + replay `seq > lastSeq`. */
function emitStateSnapshot(
  store: LocalPosStore,
  socket: Socket,
  session: LocalSession,
  payload: Record<string, unknown> = {},
): void {
  const connection = store.getDatabaseClient().connection;
  const screenId = socketScreenId(socket, payload);
  if (screenId) socket.data.screenId = screenId;
  const lastSeq = requestedLastSeq(payload);
  const hasReplayRequest = lastSeq !== undefined || hasExplicitScreenId(socket, payload);
  const afterSeq = resolveReplayAfterSeq(connection, { lastSeq, screenId });
  const seq = currentEventSeq(connection);
  const snapshot = buildStateSnapshot(
    store.publicState(),
    session.employee.role,
    session.employee.id,
    seq,
    { station: socketStation(socket) },
  );
  socket.emit(TiempoRealEvents.StateSnapshot, snapshot);
  if (!hasReplayRequest) return;
  const replay = replayEventsForSession(connection, {
    afterSeq,
    screenId,
    role: session.employee.role,
    employeeId: session.employee.id,
    station: socketStation(socket),
  });
  for (const event of replay) {
    socket.emit(event.type, event.payload);
  }
}

function clearStationSessions(io: Server) {
  for (const station of Array.from(io.sockets.sockets.values())) {
    station.data.posSession = null;
    station.data.actor = null;
    station.data.token = null;
    station.data.skipDisconnectBroadcast = true;
    station.emit("auth:expired", {
      reason: "backup_restore",
      message: "Se restauró un respaldo local. Inicia sesión nuevamente.",
    });
    setImmediate(() => station.disconnect(true));
  }
}

/** `print:jobUpdated` y `printer:statusChanged` solo los ven Caja y Admin (`RN-RT-03`). */
function broadcastPrintEvents(io: Server, store: LocalPosStore) {
  store.setPrintEventListener(event => {
    const seq = nextEventSeq(store.getDatabaseClient().connection);
    const realtimeEvent = buildRealtimeEvent(event.type, { ...event.payload, seq });
    if (!realtimeEvent) return;
    try {
      recordOutboxEvent(store.getDatabaseClient().connection, realtimeEvent);
    } catch {
      // El outbox no bloquea la impresión.
    }
    dispatchRealtimeEvent(io, store, realtimeEvent);
  });
}

function bindAction<TPayload>(
  socket: Socket,
  event: string,
  handler: (payload: TPayload, session: LocalSession, socket: Socket) => unknown,
  store: LocalPosStore,
  _io: Server,
) {
  socket.on(event, (payload: TPayload, ack: Ack = () => undefined) => {
    try {
      const session = authorizeSocketEvent(store, socket, event);
      const data = handler(payload, session, socket);
      ack({ ok: true, data });
    } catch (error) {
      handleSocketFailure(socket, ack, error);
    }
  });
}

export type RegisterPosSocketOptions = {
  allowedOrigins?: readonly string[];
  nodeEnv?: string;
  /** Intervalo del job de expiración por inactividad (ms); 0 desactiva el job. */
  sessionExpiryIntervalMs?: number;
};

export type SessionExpiryScanOptions = {
  updatedAt?: string;
};

function notifyEmployeeSockets(
  io: Server,
  employeeId: string,
  reason: AuthExpiredReason,
  message: string,
): void {
  for (const station of Array.from(io.sockets.sockets.values())) {
    const session = station.data.posSession as LocalSession | null | undefined;
    if (!session || session.employee.id !== employeeId) continue;
    station.data.posSession = null;
    station.data.actor = null;
    station.data.token = null;
    station.data.skipDisconnectBroadcast = true;
    station.emit("auth:expired", { reason, message });
    setImmediate(() => station.disconnect(true));
  }
}

/**
 * Una pasada del job de expiración por idle (F3-01): revoca sesiones vencidas
 * en SQLite, audita sin token y avisa `auth:expired { reason:'idle' }` solo a
 * los sockets del empleado afectado. No cierra fichajes (`RN-SES-03`).
 */
export function runSessionExpiryScan(
  io: Server,
  store: LocalPosStore,
  options: SessionExpiryScanOptions = {},
) {
  const client = store.getDatabaseClient();
  const result = client.withTransaction(tx =>
    expireIdleSessions(tx, options.updatedAt ? { updatedAt: options.updatedAt } : {}),
  );
  const notified = new Set<string>();
  for (const expired of result.expired) {
    if (notified.has(expired.employeeId)) continue;
    notified.add(expired.employeeId);
    notifyEmployeeSockets(
      io,
      expired.employeeId,
      "idle",
      "La sesión expiró por inactividad. Inicia sesión nuevamente.",
    );
  }
  return result;
}

export function registerPosSocket(
  io: Server,
  store: LocalPosStore,
  options: RegisterPosSocketOptions = {},
) {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const allowedOrigins = options.allowedOrigins ?? resolveSocketAllowedOrigins({ nodeEnv });
  const activeKdsSockets = new Map<Station, Set<string>>();

  const kdsStationsForSocket = (socket: Socket): Station[] => {
    const declared = socketStation(socket);
    if (declared) return [declared];
    const role =
      (socket.data.actor as SocketActor | undefined)?.role ??
      (socket.data.posSession as LocalSession | undefined)?.employee.role;
    return role === "kitchen" ? ["kitchen", "bar"] : [];
  };

  const registerSocketKds = (socket: Socket): void => {
    const stations = kdsStationsForSocket(socket);
    if (stations.length === 0) return;
    socket.data.kdsStations = stations;
    for (const station of stations) {
      const set = activeKdsSockets.get(station) ?? new Set<string>();
      set.add(socket.id);
      activeKdsSockets.set(station, set);
    }
    try {
      refreshKdsStations(store.getDatabaseClient().connection, stations);
    } catch {
      // Si la base aún no está disponible, la presencia quedará offline.
    }
  };

  const refreshSocketKds = (socket: Socket, requestedStation?: unknown): void => {
    const stations: Station[] =
      requestedStation === "kitchen" || requestedStation === "bar"
        ? [requestedStation as Station]
        : ((socket.data.kdsStations as Station[] | undefined) ?? []);
    if (stations.length === 0) return;
    try {
      refreshKdsStations(store.getDatabaseClient().connection, stations);
    } catch {
      // Sin heartbeat persistido la estación se detecta offline.
    }
  };

  const releaseSocketKds = (socket: Socket): void => {
    const stations = (socket.data.kdsStations as Station[] | undefined) ?? [];
    if (stations.length === 0) return;
    try {
      const connection = store.getDatabaseClient().connection;
      for (const station of stations) {
        const set = activeKdsSockets.get(station);
        set?.delete(socket.id);
        if (!set || set.size === 0) {
          activeKdsSockets.delete(station);
          markKdsStationsOffline(connection, [station]);
        }
      }
    } catch {
      // Base cerrada durante apagado/pruebas.
    }
    socket.data.kdsStations = [];
  };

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
    socket.data.station = socketStation(socket);
    next();
  });

  broadcastPrintEvents(io, store);
  // Job de expiración por inactividad por rol (F3-01). Timer unref: no impide
  // cerrar el proceso; se limpia cuando se cierra el servidor HTTP subyacente.
  const expiryIntervalMs = options.sessionExpiryIntervalMs ?? 2_000;
  if (expiryIntervalMs > 0) {
    const timer = setInterval(() => {
      try {
        runSessionExpiryScan(io, store);
      } catch (error) {
        // Si el store ya se cerró durante el apagado, no es un fallo operativo.
        if (error instanceof Error && /base local todavía no está disponible/i.test(error.message)) return;
        console.error(
          "[session-expiry-job] No fue posible revisar sesiones inactivas:",
          error instanceof Error ? error.message : error,
        );
      }
    }, expiryIntervalMs);
    timer.unref?.();
    const stopTimer = () => clearInterval(timer);
    io.httpServer?.once("close", stopTimer);
    io.engine?.once("close", stopTimer);
  }
  io.on("connection", socket => {
    if (!socket.data.posSession) {
      socket.disconnect(true);
      return;
    }
    adjustConnectedSocketCount(1);
    store.setConnectedStations(io.sockets.sockets.size);
    registerSocketKds(socket);
    const connectedSession = socket.data.posSession as LocalSession;
    const connectedAt = new Date().toISOString();
    registerConnectedStation({
      id: socket.id,
      name: connectedSession.employee.name,
      role: connectedSession.employee.role,
      station: socket.data.station ?? null,
      ipAddress: socketAddress(socket),
      connectedAt,
      lastActivityAt: connectedAt,
    });

    // Cualquier evento entrante sin política se rechaza y se audita (F2-15/F2-08).
    socket.onAny((event: string, ...args: unknown[]) => {
      touchConnectedStation(socket.id);
      if (Object.prototype.hasOwnProperty.call(CLIENT_EVENT_POLICY, event)) return;
      const last = args[args.length - 1];
      const ack: Ack | null = typeof last === "function" ? (last as Ack) : null;
      const session = socket.data.posSession as LocalSession | null;
      auditSocketDenied(store, socket, {
        actorId: session?.employee.id ?? "anonymous",
        actorName: session?.employee.name ?? "Anónimo",
        entityId: event,
        detail: `FORBIDDEN: Evento sin política de permisos (${event}).`,
        newValue: { role: session?.employee.role ?? null, action: event },
      });
      ack?.({ ok: false, error: "No tienes permiso para esta operación." });
    });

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
        ack({ ok: true, data: session });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on(TiempoRealEvents.StateRequest, (payload: unknown, ackArg?: Ack) => {
      const ack: Ack =
        typeof payload === "function"
          ? (payload as Ack)
          : typeof ackArg === "function"
            ? ackArg
            : () => undefined;
      try {
        const session = authorizeSocketEvent(store, socket, TiempoRealEvents.StateRequest);
        const request = typeof payload === "function" ? {} : requestObject(payload);
        refreshSocketKds(socket, request.station);
        emitStateSnapshot(store, socket, session, request);
        ack({ ok: true });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("kds:ack", (payload: unknown, ackArg?: Ack) => {
      const ack: Ack =
        typeof payload === "function"
          ? (payload as Ack)
          : typeof ackArg === "function"
            ? ackArg
            : () => undefined;
      try {
        authorizeSocketEvent(store, socket, "kds:ack");
        const request = requestObject(payload);
        const screenId = socketScreenId(socket, request);
        const lastSeq = request.lastSeq ?? request.last_seq;
        if (!screenId) {
          throw new Error("INVALID_INPUT: screenId es obligatorio.");
        }
        if (typeof lastSeq !== "number" || !Number.isInteger(lastSeq) || lastSeq < 0) {
          throw new Error("INVALID_INPUT: lastSeq debe ser un entero >= 0.");
        }
        const result = store.getDatabaseClient().withTransaction(tx =>
          ackKdsWatermark(tx.connection, { screenId, lastSeq }),
        );
        socket.data.screenId = screenId;
        refreshSocketKds(socket, request.station);
        ack({ ok: true, data: { ackedSeq: result.ackedSeq } });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("kds:heartbeat", (payload: unknown, ackArg?: Ack) => {
      const ack: Ack =
        typeof payload === "function"
          ? (payload as Ack)
          : typeof ackArg === "function"
            ? ackArg
            : () => undefined;
      try {
        authorizeSocketEvent(store, socket, "kds:heartbeat");
        const request = requestObject(payload);
        const stations: Station[] =
          request.station === "kitchen" || request.station === "bar"
            ? [request.station as Station]
            : ((socket.data.kdsStations as Station[] | undefined) ?? kdsStationsForSocket(socket));
        const connection = store.getDatabaseClient().connection;
        const explicitScreenId =
          typeof request.screenId === "string" && request.screenId.trim()
            ? request.screenId.trim()
            : typeof socket.data.screenId === "string"
              ? socket.data.screenId
              : undefined;
        const heartbeat = recordKdsHeartbeat(connection, {
          screenId: explicitScreenId,
          stations,
        });
        ack({
          ok: true,
          data: {
            stations,
            at: heartbeat.at,
            thresholdSeconds: getKdsOfflineThresholdSeconds(connection),
          },
        });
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
        store.setConnectedStations(io.sockets.sockets.size);
        ack({ ok: true });
        setImmediate(() => socket.disconnect(true));
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });

    socket.on("disconnect", () => {
      releaseSocketKds(socket);
      unregisterConnectedStation(socket.id);
      adjustConnectedSocketCount(-1);
      store.setConnectedStations(io.sockets.sockets.size);
    });

    const context = (session: LocalSession): PublishContext => ({ socket, store, io, session });

    bindAction<CreateOrderInput>(socket, "order:create", (payload, current) => {
      const basePayload =
        payload && typeof payload === "object" ? payload : ({} as CreateOrderInput);
      const commandId =
        typeof basePayload.commandId === "string" && basePayload.commandId.trim()
          ? basePayload.commandId.trim()
          : randomUUID();
      const requestPayload = { ...basePayload, commandId } as CreateOrderInput;
      const data = store.createOrder(current.employee.id, requestPayload) as {
        orderIds: string[];
        deliveryId: string | null;
      };
      const ctx = context(current);
      const state = store.publicState();
      const createdOrders = (state.orders as LegacyOrder[]).filter(order =>
        data.orderIds.includes(order.id),
      );
      for (const order of createdOrders) {
        emitLegacyOrderCreated(ctx, payload, order);
        activateLegacyKdsFallback(ctx, order, commandId);
      }
      const sale = (state.sales as LegacySale[]).find(item =>
        item.orderIds.some(orderId => data.orderIds.includes(orderId)),
      );
      if (sale) emitLegacySaleCompleted(ctx, payload, sale);
      return data;
    }, store, io);

    bindAction<{ orderId: string; status: OrderStatus; commandId?: string }>(
      socket,
      "order:status",
      (payload, current) => {
        const orderId = String(payload?.orderId ?? "");
        // `publicState()` devuelve las órdenes por referencia: se captura el estado
        // anterior en primitivos antes de que el store lo mute.
        const previous = (store.publicState().orders as LegacyOrder[]).find(
          order => order.id === orderId,
        );
        const previousStatus = previous?.status;
        const previousStation = previous?.station;
        const data = store.updateOrderStatus(
          current.employee.id,
          payload.orderId,
          payload.status,
          payload.commandId,
        );
        if (previous && previousStatus && previousStation) {
          const updated = (store.publicState().orders as LegacyOrder[]).find(
            order => order.id === previous.id,
          );
          publishDomainEvent(context(current), payload, "order:statusChanged", {
            orderId: previous.id,
            station: previousStation,
            status: payload.status,
            previousStatus,
            ...(typeof updated?.statusSeq === "number" ? { statusSeq: updated.statusSeq } : {}),
          });
        }
        return data;
      },
      store,
      io,
    );

    bindAction<{
      deliveryId: string;
      update: { status?: LegacyDelivery["status"]; courierId?: string | null };
      commandId?: string;
    }>(socket, "delivery:update", (payload, current) => {
      const data = store.updateDelivery(current.employee.id, payload.deliveryId, payload.update);
      const delivery = (store.publicState().deliveries as LegacyDelivery[]).find(
        item => item.id === payload.deliveryId,
      );
      if (delivery) emitLegacyDeliveryUpdated(context(current), payload, delivery);
      return data;
    }, store, io);

    bindAction<{
      tableId: string;
      paymentMethod: PaymentMethod;
      payments?: PaymentInput[];
      commandId?: string;
    }>(socket, "table:checkout", (payload, current) => {
      const sale = store.checkoutTable(
        current.employee.id,
        payload.tableId,
        payload.paymentMethod,
        payload.payments,
        payload.commandId,
      ) as LegacySale;
      emitLegacySaleCompleted(context(current), payload, sale);
      return sale;
    }, store, io);

    bindAction<{ fromTableId: string; toTableId: string; commandId?: string }>(
      socket,
      "table:transfer",
      (payload, current) => {
      const data = store.transferTable(
        current.employee.id,
        payload.fromTableId,
        payload.toTableId,
      ) as { fromTableId: string; toTableId: string; orderIds: string[] };
      publishDomainEvent(context(current), payload, "tables:updated", {
        tableId: data.toTableId,
        action: "move",
      });
        return data;
      },
      store,
      io,
    );

    bindAction<{
      deliveryId: string;
      paymentMethod: PaymentMethod;
      payments?: PaymentInput[];
      commandId?: string;
    }>(socket, "delivery:checkout", (payload, current) => {
      const sale = store.checkoutDelivery(
        current.employee.id,
        payload.deliveryId,
        payload.paymentMethod,
        payload.payments,
        payload.commandId,
      ) as LegacySale;
      emitLegacySaleCompleted(context(current), payload, sale);
      return sale;
    }, store, io);

    bindAction<{ openingFloat: number }>(socket, "cash:open", (payload, current) =>
      store.openShift(current.employee.id, payload.openingFloat), store, io);

    bindAction<{ type: "in" | "out"; amount: number; reason: string }>(
      socket,
      "cash:move",
      (payload, current) => store.addCashMovement(current.employee.id, payload),
      store,
      io,
    );

    bindAction<{ countedCash: number }>(socket, "cash:close", (payload, current) => {
      const data = store.closeShift(current.employee.id, payload.countedCash) as {
        shift: LegacyShift;
        expectedCents: number;
      };
      publishDomainEvent(context(current), payload, "shift:closed", {
        shiftId: data.shift.id,
        expectedCents: data.expectedCents,
        countedCents: data.shift.countedCashCents ?? 0,
        differenceCents: data.shift.differenceCents ?? 0,
      });
      // F3-01: el cierre de turno revoca las sesiones del titular y cierra su
      // fichaje. Si el titular es este socket, se le avisa y desconecta tras el ack.
      const ownerId =
        typeof data.shift.openedBy === "string" && data.shift.openedBy.trim()
          ? data.shift.openedBy.trim()
          : current.employee.id;
      notifyEmployeeSockets(
        io,
        ownerId,
        "logout",
        "Turno cerrado. Inicia sesión nuevamente.",
      );
      return data;
    }, store, io);

    bindAction<SaveProductInput>(socket, "product:save", (payload, current) =>
      store.saveProduct(current.employee.id, payload), store, io);

    bindAction<{ productId: string; recipe: Array<{ ingredientId: string; qty: number }> }>(
      socket,
      "recipe:save",
      (payload, current) => store.saveRecipe(current.employee.id, payload.productId, payload.recipe),
      store,
      io,
    );

    bindAction<{ productId: string; update: { qty: number; reason: string } }>(
      socket,
      "inventory:adjust",
      (payload, current) =>
        store.adjustInventory(current.employee.id, payload.productId, payload.update),
      store,
      io,
    );

    bindAction<{
      id?: string;
      name: string;
      role: Role;
      hourlyRate: number;
      active?: boolean;
      pin?: string;
    }>(socket, "employee:save", (payload, current) => {
      const employee = store.saveEmployee(current.employee.id, payload) as { id: string };
      publishDomainEvent(context(current), payload, "employees:updated", {
        employeeId: employee.id,
        action: payload?.active === false ? "deactivate" : payload?.id ? "update" : "create",
      });
      return employee;
    }, store, io);

    bindAction<Parameters<LocalPosStore["configureBusiness"]>[1]>(
      socket,
      "business:configure",
      (payload, current) => store.configureBusiness(current.employee.id, payload),
      store,
      io,
    );

    bindAction<Parameters<LocalPosStore["completeInitialSetup"]>[1]>(
      socket,
      "setup:complete",
      (payload, current) => store.completeInitialSetup(current.employee.id, payload),
      store,
      io,
    );

    bindAction<unknown>(socket, "backup:create", (_payload, current) =>
      store.createBackup(current.employee.id), store, io);

    socket.on("backup:restore", (payload: { fileName?: string }, ack: Ack = () => undefined) => {
      try {
        const session = authorizeSocketEvent(store, socket, "backup:restore");
        const data = store.restoreBackup(session.employee.id, String(payload?.fileName || ""));
        clearStationSessions(io);
        ack({ ok: true, data });
      } catch (error) {
        handleSocketFailure(socket, ack, error);
      }
    });
  });
}
