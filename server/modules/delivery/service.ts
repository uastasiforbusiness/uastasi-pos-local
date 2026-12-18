/**
 * Módulo Delivery — API pública (RT-12).
 *
 * Dueño único de `deliveries` y `delivery_zones` (RT-11). Gestiona pedidos
 * off-premises, zonas con fee en centavos y asignación de repartidor
 * (`RN-DEL-01..06`, `RN-MES-02`). El estado de ruta se sincroniza desde
 * Comandas, que pasa el estado de sus órdenes como dato (sin acoplar el repo).
 *
 * TODO(F2-07): envolver los comandos en idempotencia cuando se aplique en el
 * módulo; hoy `commandId` viaja al evento y a la auditoría.
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import type {
  Delivery,
  DeliveryStatus,
  DeliveryType,
  EventEnvelope,
  OrderStatus,
  PaymentStatus,
  Role,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { listOrdersByDelivery } from "../comandas/service";
import { DeliveryEventEmitter } from "./events";
import { DeliveryRepo, type DeliveryFilter } from "./repo";
import type { DeliveryRow, DeliveryZoneRow } from "./schema";

export type DeliveryErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_ORDER_STATE"
  | "PERMISSION_DENIED";

export class DeliveryError extends Error {
  constructor(
    readonly code: DeliveryErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "DeliveryError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type DeliveryMutationContext = {
  actorId: string;
  actorName: string;
  /** Rol resuelto por el guard de Acceso; Delivery solo aplica RN-DEL-02. */
  actorRole?: Role;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type DeliveryServiceOptions = {
  events?: DeliveryEventEmitter;
};

export type DeliveryZone = {
  id: string;
  name: string;
  feeCents: number;
  promisedMinutes: number;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type SaveDeliveryZoneInput = {
  id?: string;
  name: string;
  feeCents: number;
  promisedMinutes?: number;
  active?: boolean;
};

export type CreateDeliveryInput = {
  type: DeliveryType;
  customerName: string;
  phone?: string;
  address?: string;
  zoneId?: string | null;
  promisedAt?: string | null;
};

export type UpdateDeliveryInput = {
  deliveryId: string;
  status?: DeliveryStatus;
  courierId?: string | null;
};

export type DeliveryTicketData = {
  deliveryId: string;
  code: string;
  type: DeliveryType;
  customerName: string;
  phone: string;
  address: string;
  promisedAt: string | null;
  itemCount: number;
  status: DeliveryStatus;
};

const DELIVERY_TRANSITIONS: Record<DeliveryStatus, readonly DeliveryStatus[]> = {
  received: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["on_route", "cancelled"],
  on_route: ["delivered"],
  delivered: [],
  cancelled: [],
};

const TERMINAL_STATUSES: readonly DeliveryStatus[] = ["on_route", "delivered", "cancelled"];

function nowOf(context: DeliveryMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function codeFor(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(5, "0")}`;
}

function requireText(value: string | undefined, field: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new DeliveryError("INVALID_INPUT", `${field} es obligatorio.`);
  return trimmed;
}

function requireCents(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DeliveryError("INVALID_INPUT", `${field} debe ser un entero de centavos mayor o igual a cero.`);
  }
  return value;
}

export function toDeliveryZone(row: DeliveryZoneRow): DeliveryZone {
  return {
    id: row.id,
    name: row.name,
    feeCents: row.fee_cents,
    promisedMinutes: row.promised_minutes,
    active: row.active === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function toDelivery(row: DeliveryRow): Delivery {
  return {
    id: row.id,
    code: row.code,
    type: row.type === "pickup" ? "pickup" : "delivery",
    customerName: row.customer_name,
    phone: row.phone,
    address: row.address,
    zoneId: row.zone_id,
    status: row.status as DeliveryStatus,
    courierId: row.courier_id,
    feeCents: row.fee_cents,
    promisedAt: row.promised_at,
    paymentStatus: row.payment_status as PaymentStatus,
    paymentMethod: row.payment_method as Delivery["paymentMethod"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function envelope(context: DeliveryMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: DeliveryMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

function emitUpdated(
  events: DeliveryEventEmitter,
  context: DeliveryMutationContext,
  repo: DeliveryRepo,
  row: DeliveryRow,
): void {
  events.deliveryUpdated({
    ...envelope(context, repo.nextSequence("event")),
    deliveryId: row.id,
    status: row.status as DeliveryStatus,
    courierId: row.courier_id,
    paymentStatus: row.payment_status as PaymentStatus,
  });
}

/* -------------------------------------------------------------------------- */
/* Zonas                                                                      */
/* -------------------------------------------------------------------------- */

export function createDeliveryZone(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  input: SaveDeliveryZoneInput,
): DeliveryZone {
  const repo = new DeliveryRepo(tx.connection);
  const row: DeliveryZoneRow = {
    id: randomUUID(),
    name: requireText(input.name, "El nombre de la zona"),
    fee_cents: requireCents(input.feeCents, "El fee"),
    promised_minutes: input.promisedMinutes ?? 30,
    active: input.active === false ? 0 : 1,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  if (!Number.isInteger(row.promised_minutes) || row.promised_minutes <= 0) {
    throw new DeliveryError("INVALID_INPUT", "Los minutos prometidos deben ser un entero mayor a cero.");
  }
  repo.insertZone(row);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery_zone",
    entityId: row.id,
    action: "create",
    newValue: { name: row.name, fee_cents: row.fee_cents, promised_minutes: row.promised_minutes },
    commandId: context.commandId,
  });
  return toDeliveryZone(row);
}

export function updateDeliveryZone(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  input: SaveDeliveryZoneInput & { id: string },
): DeliveryZone {
  const repo = new DeliveryRepo(tx.connection);
  const current = repo.getZone(input.id);
  if (!current) throw new DeliveryError("NOT_FOUND", `No existe la zona ${input.id}.`);
  const row: DeliveryZoneRow = {
    ...current,
    name: input.name === undefined ? current.name : requireText(input.name, "El nombre de la zona"),
    fee_cents: input.feeCents === undefined ? current.fee_cents : requireCents(input.feeCents, "El fee"),
    promised_minutes: input.promisedMinutes ?? current.promised_minutes,
    active: input.active === undefined ? current.active : input.active ? 1 : 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  if (!Number.isInteger(row.promised_minutes) || row.promised_minutes <= 0) {
    throw new DeliveryError("INVALID_INPUT", "Los minutos prometidos deben ser un entero mayor a cero.");
  }
  repo.updateZone(row);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery_zone",
    entityId: row.id,
    action: "update",
    previousValue: { name: current.name, fee_cents: current.fee_cents, active: current.active },
    newValue: { name: row.name, fee_cents: row.fee_cents, active: row.active },
    commandId: context.commandId,
  });
  return toDeliveryZone(row);
}

export function deactivateDeliveryZone(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  zoneId: string,
): DeliveryZone {
  const repo = new DeliveryRepo(tx.connection);
  const current = repo.getZone(zoneId);
  if (!current) throw new DeliveryError("NOT_FOUND", `No existe la zona ${zoneId}.`);
  if (current.active === 0) return toDeliveryZone(current);
  const row: DeliveryZoneRow = {
    ...current,
    active: 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateZone(row);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery_zone",
    entityId: row.id,
    action: "deactivate",
    previousValue: { active: true },
    newValue: { active: false },
    commandId: context.commandId,
  });
  return toDeliveryZone(row);
}

/** Zonas del reparto: una zona inactiva no aparece en la operación. */
export function listDeliveryZones(
  db: SqliteDb,
  options: { activeOnly?: boolean } = {},
): DeliveryZone[] {
  return new DeliveryRepo(db).listZones(options).map(toDeliveryZone);
}

export function getDeliveryZone(db: SqliteDb, zoneId: string): DeliveryZone | null {
  const row = new DeliveryRepo(db).getZone(zoneId);
  return row ? toDeliveryZone(row) : null;
}

/* -------------------------------------------------------------------------- */
/* Pedidos                                                                    */
/* -------------------------------------------------------------------------- */

/** Crea el pedido off-premises; el fee sale de la zona activa en centavos. */
export function createDelivery(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  input: CreateDeliveryInput,
  options: DeliveryServiceOptions = {},
): Delivery {
  const repo = new DeliveryRepo(tx.connection);
  const type: DeliveryType = input.type === "pickup" ? "pickup" : "delivery";
  const customerName = requireText(input.customerName, "El nombre del cliente");
  let feeCents = 0;
  let promisedAt = input.promisedAt?.trim() || null;
  if (input.zoneId) {
    const zone = repo.getZone(input.zoneId);
    if (!zone || zone.active !== 1) {
      throw new DeliveryError("NOT_FOUND", `No existe una zona activa ${input.zoneId}.`);
    }
    feeCents = zone.fee_cents;
    if (!promisedAt) {
      promisedAt = new Date(
        Date.parse(nowOf(context)) + zone.promised_minutes * 60_000,
      ).toISOString();
    }
  }

  const row: DeliveryRow = {
    id: randomUUID(),
    code: codeFor("DEL", repo.nextSequence("delivery")),
    type,
    customer_name: customerName,
    phone: input.phone?.trim() || "Sin teléfono",
    address: input.address?.trim() || "Retiro en local",
    zone_id: input.zoneId ?? null,
    status: "received",
    courier_id: null,
    fee_cents: feeCents,
    promised_at: promisedAt,
    payment_status: "unpaid",
    payment_method: null,
    created_at: nowOf(context),
    updated_at: nowOf(context),
  };
  repo.insertDelivery(row);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery",
    entityId: row.id,
    action: "create",
    newValue: { code: row.code, type: row.type, fee_cents: row.fee_cents, zone_id: row.zone_id },
    commandId: context.commandId,
  });
  emitUpdated(options.events ?? new DeliveryEventEmitter(), context, repo, row);
  return toDelivery(row);
}

/**
 * Actualiza estado/asignación (`RN-DEL-02`): un repartidor solo toca pedidos
 * asignados a él y no puede reasignar.
 */
export function updateDelivery(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  input: UpdateDeliveryInput,
  options: DeliveryServiceOptions = {},
): Delivery {
  const repo = new DeliveryRepo(tx.connection);
  const current = repo.getDelivery(input.deliveryId);
  if (!current) throw new DeliveryError("NOT_FOUND", `No existe el pedido ${input.deliveryId}.`);
  const isCourier = context.actorRole === "courier";

  if (input.courierId !== undefined) {
    if (isCourier) {
      throw new DeliveryError("PERMISSION_DENIED", "Un repartidor no puede reasignar pedidos.");
    }
    current.courier_id = input.courierId;
  }
  if (input.status !== undefined) {
    const currentStatus = current.status as DeliveryStatus;
    if (!DELIVERY_TRANSITIONS[currentStatus].includes(input.status)) {
      throw new DeliveryError(
        "INVALID_ORDER_STATE",
        `No se puede pasar de ${currentStatus} a ${input.status}.`,
      );
    }
    if (isCourier && current.courier_id !== context.actorId) {
      throw new DeliveryError("PERMISSION_DENIED", "Solo puedes actualizar pedidos asignados a ti.");
    }
    current.status = input.status;
  }
  current.updated_at = nowOf(context);
  repo.updateDelivery(current);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery",
    entityId: current.id,
    action: "update",
    newValue: { status: current.status, courier_id: current.courier_id },
    commandId: context.commandId,
  });
  emitUpdated(options.events ?? new DeliveryEventEmitter(), context, repo, current);
  return toDelivery(current);
}

/**
 * Sincroniza el estado de ruta desde Comandas (`RN-DEL-03`): todas ready →
 * ready; alguna preparing → preparing. No opera una cola separada.
 */
export function syncDeliveryFromOrders(
  tx: PosTransaction,
  context: DeliveryMutationContext,
  deliveryId: string,
  orders: Array<{ status: OrderStatus }>,
  options: DeliveryServiceOptions = {},
): Delivery | null {
  const repo = new DeliveryRepo(tx.connection);
  const current = repo.getDelivery(deliveryId);
  if (!current) throw new DeliveryError("NOT_FOUND", `No existe el pedido ${deliveryId}.`);
  if (TERMINAL_STATUSES.includes(current.status as DeliveryStatus)) return toDelivery(current);

  const activeOrders = orders.filter(order => order.status !== "cancelled");
  if (activeOrders.length === 0) return toDelivery(current);
  let nextStatus = current.status as DeliveryStatus;
  if (activeOrders.every(order => order.status === "ready" || order.status === "delivered")) {
    nextStatus = "ready";
  } else if (activeOrders.some(order => order.status === "preparing")) {
    nextStatus = "preparing";
  }
  if (nextStatus === current.status) return toDelivery(current);

  const previousStatus = current.status;
  current.status = nextStatus;
  current.updated_at = nowOf(context);
  repo.updateDelivery(current);
  auditFor(tx, context).record({
    module: "delivery",
    entity: "delivery",
    entityId: current.id,
    action: "sync_status",
    previousValue: { status: previousStatus },
    newValue: { status: nextStatus },
    commandId: context.commandId,
  });
  emitUpdated(options.events ?? new DeliveryEventEmitter(), context, repo, current);
  return toDelivery(current);
}

/** Datos del ticket off-premises: hora prometida y conteo de artículos (`RN-DEL-04`). */
export function getDeliveryTicketData(db: SqliteDb, deliveryId: string): DeliveryTicketData {
  const row = new DeliveryRepo(db).getDelivery(deliveryId);
  if (!row) throw new DeliveryError("NOT_FOUND", `No existe el pedido ${deliveryId}.`);
  const itemCount = listOrdersByDelivery(db, deliveryId).reduce(
    (total, order) => total + order.items.reduce((count, item) => count + item.qty, 0),
    0,
  );
  return {
    deliveryId: row.id,
    code: row.code,
    type: row.type === "pickup" ? "pickup" : "delivery",
    customerName: row.customer_name,
    phone: row.phone,
    address: row.address,
    promisedAt: row.promised_at,
    itemCount,
    status: row.status as DeliveryStatus,
  };
}

export function getDelivery(db: SqliteDb, deliveryId: string): Delivery | null {
  const row = new DeliveryRepo(db).getDelivery(deliveryId);
  return row ? toDelivery(row) : null;
}

export function listDeliveries(db: SqliteDb, filter: DeliveryFilter = {}): Delivery[] {
  return new DeliveryRepo(db).listDeliveries(filter).map(toDelivery);
}
