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
import type {
  RealtimeEvent,
  StateSnapshotPayload,
} from "./events";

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
  "backup:completed": ["admin"],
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

export function getConnectedSocketCount(): number {
  return connectedSocketCount;
}

export function resetConnectedSocketCount(): void {
  connectedSocketCount = 0;
}

export function adjustConnectedSocketCount(delta: number): number {
  connectedSocketCount = Math.max(0, connectedSocketCount + Math.trunc(delta));
  return connectedSocketCount;
}
