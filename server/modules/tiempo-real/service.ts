/**
 * Módulo Tiempo Real — API pública (RT-12).
 *
 * Núcleo puro del gateway de eventos incrementales:
 * - Proyección de `state:snapshot` filtrada por rol (`RN-RT-03`, `RN-RT-04`).
 * - Política de visibilidad por evento (`REALTIME_EVENT_POLICY`): todo evento
 *   incremental debe tener roles autorizados; uno sin política se deniega.
 * - Sobre `{ type, seq, payload, role_visible }` y secuencia global monotónica
 *   persistida en `sequences(name='event')` (`docs/reglas.md` §8).
 * - `state:request` → `state:snapshot` solo para el socket solicitante.
 *
 * No abre sockets ni conoce Socket.io: `server/pos/socketServer.ts` es el
 * adaptador delgado que entrega los eventos ya filtrados.
 */

import type { Role, Station } from "../../../shared/types";
import type { SqliteDb } from "../../db/sqlite";
import { getSetting } from "../configuracion/service";
import type {
  RealtimeEvent,
  StateSnapshotPayload,
} from "./events";
import { TiempoRealRepo } from "./repo";
export type { RealtimeEvent } from "./events";

type Snapshot = {
  settings?: unknown;
  permissions?: unknown;
  generatedAt?: string;
  server?: Record<string, unknown>;
  products?: Snapshot[];
  orders?: Snapshot[];
  tables?: unknown;
  deliveries?: Snapshot[];
  employees?: unknown;
  audit?: unknown;
  [key: string]: unknown;
};

const ALL_ROLES: readonly Role[] = ["admin", "cashier", "waiter", "kitchen", "courier"];

/**
 * Roles autorizados para cada evento server→client (`docs/reglas.md` §8,
 * `docs/eventos.md` §2, `docs/esquema-v2.md` §4.3).
 *
 * Un evento que no aparezca aquí no se publica: el gateway audita el intento
 * como `permission_denied` (`RN-AUD-01`).
 */
export const REALTIME_EVENT_POLICY: Readonly<Record<string, readonly Role[]>> = {
  "order:created": ["admin", "cashier", "waiter", "kitchen"],
  "order:statusChanged": ["admin", "cashier", "waiter", "kitchen", "courier"],
  "kds:fallback_activated": ["admin", "cashier"],
  "delivery:updated": ["admin", "cashier", "courier"],
  "sale:completed": ["admin", "cashier"],
  "shift:closed": ["admin", "cashier"],
  "print:jobUpdated": ["admin", "cashier"],
  "printer:statusChanged": ["admin", "cashier"],
  "printers:updated": ["admin", "cashier"],
  "inventory:lowStock": ["admin", "cashier"],
  "settings:updated": ["admin", "cashier"],
  "featureFlags:updated": ["admin", "cashier", "waiter", "kitchen"],
  "profile:changed": ["admin", "cashier", "waiter", "kitchen"],
  "tables:updated": ["admin", "cashier", "waiter"],
  "employees:updated": ["admin", "cashier"],
  "onboarding:statusChanged": ["admin"],
  "onboarding:completed": ["admin"],
  "backup:completed": ["admin"],
  "restore:completed": ["admin"],
  "audit:fraudAlert": ["admin"],
  "auth:expired": ALL_ROLES,
  "state:snapshot": ALL_ROLES,
};

export function rolesForRealtimeEvent(type: string): readonly Role[] | null {
  return Object.prototype.hasOwnProperty.call(REALTIME_EVENT_POLICY, type)
    ? (REALTIME_EVENT_POLICY[type] ?? null)
    : null;
}

/** Construye el sobre incremental; devuelve `null` si el evento no tiene política. */
export function buildRealtimeEvent(
  type: string,
  payload: Record<string, unknown>,
): RealtimeEvent | null {
  const role_visible = rolesForRealtimeEvent(type);
  if (!role_visible) return null;
  const seq = typeof payload.seq === "number" && Number.isFinite(payload.seq) ? payload.seq : 0;
  return { type, seq, payload, role_visible };
}

export function canRoleReceiveEvent(type: string, role: Role): boolean {
  const roles = rolesForRealtimeEvent(type);
  return Boolean(roles?.includes(role));
}

export type RealtimeSessionAudience = {
  role: Role;
  employeeId?: string | null;
};

/**
 * Decide si una sesión recibe un evento incremental ya construido:
 * - rol en `role_visible`;
 * - `kitchen`: solo `order:created` / `order:statusChanged` de su estación si
 *   el socket declara `station` (el rol `kitchen` cubre Cocina y Barra);
 * - `courier`: `delivery:updated` solo de pedidos asignados a él.
 */
export function filterEventForSession(
  event: RealtimeEvent,
  session: RealtimeSessionAudience,
  options: { station?: Station } = {},
): boolean {
  if (!event.role_visible.includes(session.role)) return false;
  if (
    (event.type === "order:created" || event.type === "order:statusChanged") &&
    session.role === "kitchen"
  ) {
    if (options.station) return event.payload.station === options.station;
    return event.payload.station === "kitchen" || event.payload.station === "bar";
  }
  if (event.type === "delivery:updated" && session.role === "courier") {
    return Boolean(session.employeeId) && event.payload.courierId === session.employeeId;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Secuencia global de eventos                                                */
/* -------------------------------------------------------------------------- */

/** Último `seq` asignado en `sequences(name='event')` (0 si aún no existe). */
export function currentEventSeq(db: SqliteDb): number {
  try {
    const row = db.prepare("SELECT value FROM sequences WHERE name = 'event'").get() as
      | { value?: number }
      | undefined;
    return typeof row?.value === "number" ? row.value : 0;
  } catch {
    return 0;
  }
}

/**
 * Sana bases donde la secuencia quedó por detrás del outbox (migraciones que
 * la reseteaban a 0): sin esto se reutilizan `seq` ya emitidos y las pantallas
 * descartan avisos nuevos por dedupe. Idempotente; se llama al arrancar.
 */
export function reconcileEventSequence(db: SqliteDb): number {
  try {
    const outbox = db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM event_outbox")
      .get() as { max_seq: number };
    const target = Math.max(currentEventSeq(db), Number(outbox.max_seq));
    db.prepare(
      "INSERT INTO sequences (name, value) VALUES ('event', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    ).run(target);
    return target;
  } catch {
    return currentEventSeq(db);
  }
}

/** Toma el siguiente entero monotónico global para un evento incremental. */
export function nextEventSeq(db: SqliteDb): number {
  db.prepare("INSERT INTO sequences (name, value) VALUES ('event', 0) ON CONFLICT(name) DO NOTHING").run();
  db.prepare("UPDATE sequences SET value = value + 1 WHERE name = 'event'").run();
  return currentEventSeq(db);
}

/* -------------------------------------------------------------------------- */
/* Snapshot filtrado por rol                                                  */
/* -------------------------------------------------------------------------- */

function publicServer(server: Record<string, unknown> | undefined) {
  if (!server) return undefined;
  return {
    startedAt: server.startedAt,
    connectedStations: server.connectedStations,
    port: server.port,
    ticketDisclaimer: server.ticketDisclaimer,
  };
}

function isSellableActive(product: Snapshot): boolean {
  const active = product.active !== false;
  const sellable = product.type ? product.type === "sellable" : product.sellable === true;
  return active && sellable;
}

/** Producto vendible sin costos ni receta (catálogo de estación / mesero). */
function publicProduct(product: Snapshot): Snapshot {
  const { cost: _cost, costCents: _costCents, recipe: _recipe, ...safe } = product;
  return safe;
}

function sellableProducts(state: Snapshot): Snapshot[] {
  return (state.products || []).filter(isSellableActive).map(publicProduct);
}

function ordersForStation(state: Snapshot, station?: Station): Snapshot[] {
  const orders = state.orders || [];
  if (!station) return orders;
  return orders.filter((order: Snapshot) => order.station === station);
}

function minimalDelivery(delivery: Snapshot): Snapshot {
  return {
    id: delivery.id,
    code: delivery.code,
    type: delivery.type,
    customerName: delivery.customerName,
    status: delivery.status,
    courierId: delivery.courierId ?? null,
    createdAt: delivery.createdAt,
  };
}

export type RoleSnapshotOptions = {
  /** Estación declarada por el socket (solo aplica al rol `kitchen`). */
  station?: Station;
};

/**
 * Proyección pura del estado completo según el rol autenticado (`RN-RT-03`).
 * Recibe un snapshot ya construido para no recalcularlo por estación (`RN-RT-04`).
 */
export function projectStateForRole(
  state: Snapshot,
  role: Role,
  employeeId?: string,
  options: RoleSnapshotOptions = {},
): Snapshot {
  const base = {
    settings: state.settings,
    permissions: state.permissions,
    generatedAt: state.generatedAt,
    server: publicServer(state.server),
  };

  switch (role) {
    case "admin":
      return state;
    case "cashier": {
      // Caja opera el turno y consulta reportes operativos, pero no la auditoría de administración.
      const { audit: _audit, ...operational } = state;
      return { ...operational, server: publicServer(state.server) };
    }
    case "waiter":
      return {
        ...base,
        products: sellableProducts(state),
        tables: state.tables,
        orders: state.orders,
        deliveries: (state.deliveries || []).map(minimalDelivery),
      };
    case "kitchen":
      // Cocina/Bar solo produce: comandas de su estación y configuración de estaciones.
      // Sin dinero, caja, ventas, auditoría, empleados ni reparto.
      return {
        ...base,
        products: sellableProducts(state),
        orders: ordersForStation(state, options.station),
      };
    case "courier": {
      const assigned = (state.deliveries || []).filter(
        (delivery: Snapshot) => delivery.courierId === employeeId,
      );
      const assignedIds = new Set(assigned.map((delivery: Snapshot) => delivery.id));
      return {
        ...base,
        // El cliente de reparto usa el directorio de repartidores para mostrar la estación; no incluye PINes.
        employees: state.employees,
        deliveries: assigned,
        orders: (state.orders || []).filter(
          (order: Snapshot) => order.deliveryId && assignedIds.has(order.deliveryId),
        ),
      };
    }
  }
}

/**
 * Snapshot de reconexión (`state:snapshot`): estado filtrado por rol + `seq`
 * actual para que el cliente pida eventos incrementales mayores a ese `seq`.
 */
export function buildStateSnapshot(
  state: Snapshot,
  role: Role,
  employeeId: string | undefined,
  seq: number,
  options: RoleSnapshotOptions = {},
): StateSnapshotPayload {
  const projected = projectStateForRole(state, role, employeeId, options);
  return {
    ...projected,
    generatedAt:
      typeof projected.generatedAt === "string" ? projected.generatedAt : new Date().toISOString(),
    seq,
  } as StateSnapshotPayload;
}

/* -------------------------------------------------------------------------- */
/* Conteo de conexiones para healthcheck                                      */
/* -------------------------------------------------------------------------- */

let connectedSocketCount = 0;

export type ConnectedStation = {
  id: string;
  name: string;
  role: string;
  station: string | null;
  ipAddress: string;
  connectedAt: string;
  lastActivityAt: string;
};

const connectedStations = new Map<string, ConnectedStation>();

export function getConnectedSocketCount(): number {
  return connectedSocketCount;
}

export function resetConnectedSocketCount(): void {
  connectedSocketCount = 0;
  connectedStations.clear();
}

export function adjustConnectedSocketCount(delta: number): number {
  connectedSocketCount = Math.max(0, connectedSocketCount + Math.trunc(delta));
  return connectedSocketCount;
}

/** Registro en memoria de estaciones conectadas por socket (panel de red, F4-05). */
export function registerConnectedStation(input: ConnectedStation): void {
  connectedStations.set(input.id, { ...input });
}

export function touchConnectedStation(id: string, at: string = new Date().toISOString()): void {
  const current = connectedStations.get(id);
  if (current) connectedStations.set(id, { ...current, lastActivityAt: at });
}

export function unregisterConnectedStation(id: string): void {
  connectedStations.delete(id);
}

export function listConnectedStations(): ConnectedStation[] {
  return Array.from(connectedStations.values()).sort((left, right) =>
    left.connectedAt.localeCompare(right.connectedAt) || left.id.localeCompare(right.id),
  );
}

export function resetConnectedStations(): void {
  connectedStations.clear();
}

/* -------------------------------------------------------------------------- */
/* KDS idempotente: watermark por pantalla y replay (F3-02)                   */
/* -------------------------------------------------------------------------- */

export type TiempoRealErrorCode = "INVALID_INPUT" | "NOT_FOUND";

export class TiempoRealError extends Error {
  constructor(
    readonly code: TiempoRealErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "TiempoRealError";
  }
}

export type KdsAckInput = {
  screenId: string;
  lastSeq: number;
  updatedAt?: string;
};

export type KdsAck = {
  screenId: string;
  lastSeq: number;
  updatedAt: string;
};

export type KdsAckResult = KdsAck & {
  ackedSeq: number;
  changed: boolean;
};

export type RecordOutboxOptions = {
  commandId?: string | null;
  createdAt?: string;
};

export type ReplayEventsInput = {
  afterSeq?: number;
  screenId?: string;
  role: Role;
  employeeId?: string;
  station?: Station;
  limit?: number;
};

function requireScreenId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TiempoRealError("INVALID_INPUT", "screenId es obligatorio.");
  }
  const screenId = value.trim();
  if (screenId.length > 128) {
    throw new TiempoRealError("INVALID_INPUT", "screenId excede 128 caracteres.");
  }
  return screenId;
}

function requireSeq(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new TiempoRealError("INVALID_INPUT", `${field} debe ser un entero >= 0.`);
  }
  return value;
}

/** Watermark actual de una pantalla KDS; `null` si aún no confirma secuencia. */
export function getKdsAck(db: SqliteDb, screenId: string): KdsAck | null {
  if (typeof screenId !== "string" || !screenId.trim()) return null;
  const row = new TiempoRealRepo(db).getKdsAck(screenId.trim());
  if (!row) return null;
  return { screenId: row.screen_id, lastSeq: row.last_seq, updatedAt: row.updated_at };
}

/**
 * `kds:ack { screenId, lastSeq }`: persiste el watermark en `kds_acks`.
 * - Igual o menor al actual: no-op idempotente (no cambia DB ni `updated_at`).
 * - Mayor: avanza el watermark.
 */
export function ackKdsWatermark(db: SqliteDb, input: KdsAckInput): KdsAckResult {
  const screenId = requireScreenId(input.screenId);
  const lastSeq = requireSeq(input.lastSeq, "lastSeq");
  const repo = new TiempoRealRepo(db);
  const existing = repo.getKdsAck(screenId);
  if (existing && lastSeq <= existing.last_seq) {
    return {
      screenId,
      lastSeq: existing.last_seq,
      ackedSeq: existing.last_seq,
      updatedAt: existing.updated_at,
      changed: false,
    };
  }
  const updatedAt = input.updatedAt ?? new Date().toISOString();
  repo.upsertKdsAck(screenId, lastSeq, updatedAt);
  return { screenId, lastSeq, ackedSeq: lastSeq, updatedAt, changed: true };
}

/** Alias corto para adaptadores/servicios. */
export const ackKds = ackKdsWatermark;

/** Inicio efectivo de replay: nunca re-emite `seq <= watermark` de la pantalla. */
export function resolveReplayAfterSeq(
  db: SqliteDb,
  input: { lastSeq?: number; screenId?: string } = {},
): number {
  const requested = input.lastSeq === undefined ? 0 : requireSeq(input.lastSeq, "lastSeq");
  const ack = input.screenId ? getKdsAck(db, input.screenId) : null;
  return Math.max(requested, ack?.lastSeq ?? 0);
}

export function isSeqAckedForScreen(db: SqliteDb, screenId: string, seq: number): boolean {
  const ack = getKdsAck(db, screenId);
  return ack !== null && ack.lastSeq >= seq;
}

/**
 * Guarda el evento incremental en `event_outbox` para replay tras reconexión.
 * Idempotente por `event_id`/`seq` (`INSERT OR IGNORE`); sin secretos.
 */
export function recordOutboxEvent(
  db: SqliteDb,
  event: RealtimeEvent,
  options: RecordOutboxOptions = {},
): void {
  const payload = event.payload as Record<string, unknown>;
  const payloadEventId = typeof payload.eventId === "string" ? payload.eventId.trim() : "";
  const eventId = payloadEventId || `event:${event.seq}:${event.type}`;
  const commandId =
    options.commandId !== undefined
      ? options.commandId
      : typeof payload.commandId === "string" && payload.commandId.trim()
        ? payload.commandId.trim()
        : null;
  const createdAt =
    options.createdAt ??
    (typeof payload.timestamp === "string" && payload.timestamp
      ? payload.timestamp
      : new Date().toISOString());
  new TiempoRealRepo(db).insertOutboxEvent({
    id: eventId,
    event_id: eventId,
    seq: event.seq,
    event_type: event.type,
    payload_json: JSON.stringify(event.payload),
    command_id: commandId,
    created_at: createdAt,
    delivered_at: null,
    attempts: 0,
    last_error: null,
  });
}

/**
 * Eventos incrementales persistidos con `seq > afterSeq`, filtrados por rol,
 * estación KDS y asignación de repartidor, en orden ascendente de `seq`.
 * Si se pasa `screenId`, también respeta el watermark ya confirmado por esa
 * pantalla (nunca re-emite `seq <= ack`).
 */
export function replayEventsForSession(
  db: SqliteDb,
  input: ReplayEventsInput,
): RealtimeEvent[] {
  const afterSeq = resolveReplayAfterSeq(db, {
    lastSeq: input.afterSeq ?? 0,
    screenId: input.screenId,
  });
  const limit = Math.max(1, Math.min(Math.floor(input.limit ?? 500), 1_000));
  const rows = new TiempoRealRepo(db).listOutboxEventsAfter(afterSeq, limit);
  const events: RealtimeEvent[] = [];
  for (const row of rows) {
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      payload = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const event = buildRealtimeEvent(row.event_type, payload);
    if (!event) continue;
    if (
      !filterEventForSession(
        event,
        { role: input.role, employeeId: input.employeeId },
        { station: input.station },
      )
    ) {
      continue;
    }
    events.push(event);
  }
  return events;
}

/* -------------------------------------------------------------------------- */
/* Presencia KDS y fallback a papel (RN-KDS-08, F3-03)                        */
/* -------------------------------------------------------------------------- */

export const KDS_OFFLINE_THRESHOLD_SETTING_KEY = "kds.offline_threshold_seconds";
export const DEFAULT_KDS_OFFLINE_THRESHOLD_SECONDS = 90;
export const KDS_HEARTBEAT_STALE_AT = "1970-01-01T00:00:00.000Z";

export type KdsStationPresence = {
  station: Station;
  online: boolean;
  thresholdSeconds: number;
  lastSeenAt: string | null;
};

/** Clave de presencia de estación en `kds_acks` (separada del watermark por pantalla). */
export function kdsStationScreenId(station: Station): string {
  return `kds:station:${station}`;
}

export function normalizeKdsThresholdSeconds(value: unknown): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_KDS_OFFLINE_THRESHOLD_SECONDS;
  }
  return Math.min(3600, Math.floor(parsed));
}

/** Umbral configurable en `settings`; default seguro 90 s. */
export function getKdsOfflineThresholdSeconds(db: SqliteDb): number {
  try {
    const setting = getSetting(db, KDS_OFFLINE_THRESHOLD_SETTING_KEY);
    return setting ? normalizeKdsThresholdSeconds(setting.value) : DEFAULT_KDS_OFFLINE_THRESHOLD_SECONDS;
  } catch {
    return DEFAULT_KDS_OFFLINE_THRESHOLD_SECONDS;
  }
}

function stationTokens(station: Station): string[] {
  return station === "kitchen" ? ["kitchen", "cocina"] : ["bar", "barra"];
}

/**
 * Una fila de `kds_acks` identifica la estación si incluye su token
 * (`kitchen`/`cocina`, `bar`/`barra`). Una pantalla sin estación declarada
 * cubre ambas estaciones (rol kitchen sin filtro de estación).
 */
function screenMatchesStation(screenId: string, station: Station): boolean {
  const normalized = screenId.toLowerCase();
  const own = stationTokens(station);
  const other = stationTokens(station === "kitchen" ? "bar" : "kitchen");
  if (own.some(token => normalized.includes(token))) return true;
  if (other.some(token => normalized.includes(token))) return false;
  return true;
}

/**
 * Registra heartbeat de una pantalla y/o estaciones en `kds_acks.updated_at`.
 * No modifica `last_seq` (el watermark F3-02 permanece intacto).
 */
export function recordKdsHeartbeat(
  db: SqliteDb,
  input: { screenId?: string; stations?: readonly Station[]; station?: Station; at?: string } = {},
): { at: string; screenIds: string[] } {
  const at = input.at ?? new Date().toISOString();
  const repo = new TiempoRealRepo(db);
  const screenIds: string[] = [];
  const stations =
    input.stations ??
    (input.station ? [input.station] : ([] as readonly Station[]));
  if (typeof input.screenId === "string" && input.screenId.trim()) {
    const screenId = input.screenId.trim();
    repo.touchKdsHeartbeat(screenId, at);
    screenIds.push(screenId);
  }
  for (const station of stations) {
    const stationKey = kdsStationScreenId(station);
    repo.touchKdsHeartbeat(stationKey, at);
    screenIds.push(stationKey);
  }
  return { at, screenIds };
}

/** Refresca una o varias estaciones (conexión KDS, heartbeat, ack o snapshot). */
export function refreshKdsStations(
  db: SqliteDb,
  stations: readonly Station[],
  atIso: string = new Date().toISOString(),
): void {
  if (stations.length === 0) return;
  const repo = new TiempoRealRepo(db);
  for (const station of stations) {
    repo.touchKdsHeartbeat(kdsStationScreenId(station), atIso);
  }
}

/** Marca la estación sin heartbeat reciente al cerrarse el último socket KDS. */
export function markKdsStationsOffline(
  db: SqliteDb,
  stations: readonly Station[],
  staleAt: string = KDS_HEARTBEAT_STALE_AT,
): void {
  if (stations.length === 0) return;
  const repo = new TiempoRealRepo(db);
  const matching = new Set<string>();
  for (const station of stations) {
    matching.add(kdsStationScreenId(station));
  }
  for (const row of repo.listKdsAcks()) {
    if (stations.some(station => screenMatchesStation(row.screen_id, station))) {
      matching.add(row.screen_id);
    }
  }
  for (const screenId of Array.from(matching)) {
    repo.markKdsHeartbeatStale(screenId, staleAt);
  }
}

/**
 * Presencia por estación: online solo si existe una fila de `kds_acks`
 * (heartbeat/ack de pantalla o estación) con `updated_at` dentro del umbral.
 * Sin filas recientes (incluida la ausencia total) la estación está offline.
 */
export function getKdsStationPresence(
  db: SqliteDb,
  station: Station,
  options: { now?: string | Date; thresholdSeconds?: number } = {},
): KdsStationPresence {
  const nowMs =
    options.now instanceof Date
      ? options.now.getTime()
      : typeof options.now === "string"
        ? Date.parse(options.now)
        : Date.now();
  const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const thresholdSeconds =
    options.thresholdSeconds === undefined
      ? getKdsOfflineThresholdSeconds(db)
      : normalizeKdsThresholdSeconds(options.thresholdSeconds);
  const cutoff = effectiveNow - thresholdSeconds * 1000;
  let lastSeenAt: string | null = null;
  let lastSeenMs = Number.NEGATIVE_INFINITY;
  for (const row of new TiempoRealRepo(db).listKdsAcks()) {
    if (!screenMatchesStation(row.screen_id, station)) continue;
    const seenMs = Date.parse(row.updated_at);
    if (!Number.isFinite(seenMs)) continue;
    if (seenMs > lastSeenMs) {
      lastSeenMs = seenMs;
      lastSeenAt = row.updated_at;
    }
  }
  return {
    station,
    online: lastSeenAt !== null && lastSeenMs >= cutoff,
    thresholdSeconds,
    lastSeenAt,
  };
}

export function isKdsStationOnline(
  db: SqliteDb,
  station: Station,
  options: { now?: string | Date; thresholdSeconds?: number } = {},
): boolean {
  return getKdsStationPresence(db, station, options).online;
}
