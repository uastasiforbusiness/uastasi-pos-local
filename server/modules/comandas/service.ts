/**
 * Módulo Comandas — API pública (RT-12).
 *
 * Dueño único de `orders` y `order_items` (RT-11). Ciclo de vida de la orden:
 * división por estación con `group_id` común, máquina de estados con
 * `status_seq`, congelamiento de precio/costo/IVA por línea y orquestación del
 * consumo de stock. No cobra: el cobro lo ejecuta Ventas por su servicio.
 *
 * TODO(F2-07): envolver los comandos en idempotencia cuando se aplique en el
 * módulo; hoy `commandId` viaja al evento y a la auditoría.
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import {
  ORDER_ORIGINS,
  type Delivery,
  type EventEnvelope,
  type Order,
  type OrderItem,
  type OrderOrigin,
  type OrderStatus,
  type PaymentMethod,
  type Station,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { getProduct, resolveProductStation } from "../catalogo/service";
import {
  ConfiguracionError,
  DEFAULT_ACTIVE_PROFILE,
  getActiveProfile,
  getSetting,
  resolvePrinterRoute,
  resolveProfileFeatureFlags,
} from "../configuracion/service";
import { createDelivery, syncDeliveryFromOrders } from "../delivery/service";
import {
  enqueueExpoTicket,
  enqueueOrderDelta,
  type ExpoTicketData,
  type OrderDeltaData,
} from "../impresion/service";
import { consumeOrderStock, restoreOrderStock } from "../inventario/service";
import { getKdsStationPresence } from "../tiempo-real/service";
import { getTable, type TableEntry } from "../mesas/service";
import type { VentasEventEmitter } from "../ventas/events";
import { registerSale } from "../ventas/service";
import { ComandasEventEmitter } from "./events";
import { ComandasRepo, type OrderFilter } from "./repo";
import type { OrderItemRow, OrderRow } from "./schema";

export type ComandasErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_ORDER_STATE";

export class ComandasError extends Error {
  constructor(
    readonly code: ComandasErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ComandasError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type ComandasMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type ComandasServiceOptions = {
  events?: ComandasEventEmitter;
  /** Emisor de Ventas cuando la comanda se cobra en el mismo comando. */
  ventasEvents?: VentasEventEmitter;
};

export type CreateOrderLine = { productId: string; qty: number; note?: string };

export type CreateOrderInput = {
  origin: OrderOrigin;
  tableId?: string | null;
  customerName?: string;
  phone?: string;
  address?: string;
  zoneId?: string | null;
  note?: string;
  items: CreateOrderLine[];
  /** Pago inmediato legacy: registra la venta en la misma transacción. */
  paymentMethod?: PaymentMethod;
};

export type CreateOrderResult = {
  orderIds: string[];
  groupId: string;
  deliveryId: string | null;
};

export type UpdateOrderStatusInput = {
  orderId: string;
  status: OrderStatus;
  reason?: string;
};

export type MarkOrdersPaidInput = {
  orderIds: string[];
  saleId: string;
  paymentMethod: PaymentMethod;
  paidAt: string;
};

export type UpdateOrderStatusResult = {
  order: Order;
  /** Marca de agua del KDS: incrementa en cada transición. */
  statusSeq: number;
};

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["delivered"],
  delivered: [],
  cancelled: [],
};

function nowOf(context: ComandasMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function codeFor(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(5, "0")}`;
}

/** IVA vigente para congelarlo en cada línea nueva (`RN-DAT-02`). */
function currentIvaRate(db: SqliteDb): number {
  const setting = getSetting(db, "tax.iva_rate");
  const value = setting?.value;
  return typeof value === "number" && Number.isInteger(value) ? value : 16;
}

export function toOrderItem(row: OrderItemRow): OrderItem {
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    categoryId: row.category_id,
    name: row.name,
    qty: row.qty,
    unitPriceCents: row.unit_price_cents,
    unitCostCents: row.unit_cost_cents,
    taxRatePct: row.tax_rate_pct,
    station: row.station as Station,
    note: row.note,
    createdAt: row.created_at,
  };
}

export function toOrder(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    code: row.code,
    groupId: row.group_id,
    origin: row.origin as OrderOrigin,
    station: row.station as Station,
    status: row.status as OrderStatus,
    statusSeq: row.status_seq,
    tableId: row.table_id,
    tableName: row.table_name,
    deliveryId: row.delivery_id,
    customerName: row.customer_name,
    note: row.note,
    cancelReason: row.cancel_reason,
    paymentStatus: row.payment_status === "paid" ? "paid" : "unpaid",
    paymentMethod: row.payment_method as PaymentMethod | null,
    saleId: row.sale_id,
    paidAt: row.paid_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    items,
  };
}

function envelope(context: ComandasMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: ComandasMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

function stationPrinterId(db: SqliteDb, station: Station | "expo"): string | null {
  try {
    return resolvePrinterRoute(db, {
      categoryId: null,
      categoryStation: station,
    }).printerId;
  } catch (error) {
    if (error instanceof ConfiguracionError && error.code === "MISSING_PRINTER") return null;
    throw error;
  }
}

function expoTicketDataFor(
  orders: Order[],
  context: ComandasMutationContext,
  delivery: Delivery | null,
): ExpoTicketData {
  const first = orders[0]!;
  const groups = (["kitchen", "bar"] as const)
    .map(station => ({
      station,
      items: orders
        .filter(order => order.station === station)
        .flatMap(order =>
          order.items.map(item => ({
            qty: item.qty,
            name: item.name,
            ...(item.note ? { note: item.note } : {}),
          })),
        ),
    }))
    .filter(group => group.items.length > 0);
  return {
    orderId: first.code,
    ...(first.tableName ? { tableLabel: first.tableName } : {}),
    createdAt: hhmmOf(first.createdAt),
    customerLabel: first.tableName ?? first.customerName,
    waiterName: context.actorName,
    groups,
    totalItems: orders.reduce(
      (total, order) => total + order.items.reduce((sum, item) => sum + item.qty, 0),
      0,
    ),
    sentAt: hhmmOf(first.createdAt),
    groupId: first.groupId.slice(0, 4),
    ...(delivery
      ? {
          channel: {
            customerName: delivery.customerName,
            channel: delivery.type,
            ...(delivery.type === "delivery" ? { address: delivery.address } : {}),
          },
        }
      : {}),
  };
}

function hhmmOf(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(11, 16) || "--:--";
  return `${String(parsed.getUTCHours()).padStart(2, "0")}:${String(parsed.getUTCMinutes()).padStart(2, "0")}`;
}

function orderDeltaDataFor(
  order: Order,
  context: ComandasMutationContext,
): OrderDeltaData {
  return {
    station: order.station,
    orderId: order.code,
    ...(order.tableName ? { tableLabel: order.tableName } : {}),
    waiterName: context.actorName,
    sentAt: hhmmOf(order.createdAt),
    sendNumber: 1,
    items: order.items.map(item => ({
      qty: item.qty,
      name: item.name,
      ...(item.note ? { note: item.note } : {}),
    })),
    ...(order.note ? { orderNote: order.note } : {}),
    ...((order.origin === "delivery" || order.origin === "pickup") && {
      channel: {
        id: order.deliveryId ?? order.id,
        customerName: order.customerName,
        channel: order.origin,
      },
    }),
  };
}

/* -------------------------------------------------------------------------- */
/* Consultas                                                                  */
/* -------------------------------------------------------------------------- */

export function getOrder(db: SqliteDb, orderId: string): Order | null {
  const repo = new ComandasRepo(db);
  const row = repo.getOrder(orderId);
  return row ? toOrder(row, repo.listOrderItems(orderId).map(toOrderItem)) : null;
}

export function listOrders(db: SqliteDb, filter: OrderFilter = {}): Order[] {
  const repo = new ComandasRepo(db);
  return repo
    .listOrders(filter)
    .map(row => toOrder(row, repo.listOrderItems(row.id).map(toOrderItem)));
}

export function listOrdersByTable(db: SqliteDb, tableId: string): Order[] {
  return listOrders(db, { tableId });
}

export function listOpenOrdersByTable(db: SqliteDb, tableId: string): Order[] {
  return listOrders(db, { tableId, openOnly: true });
}

export function listOrdersByDelivery(db: SqliteDb, deliveryId: string): Order[] {
  return listOrders(db, { deliveryId });
}

export function listOrderIdsBySale(db: SqliteDb, saleId: string): string[] {
  return new ComandasRepo(db).listOrderIdsBySale(saleId);
}

/** Comandas abiertas (impagas y no canceladas) de toda la operación. */
export function countOpenOrders(db: SqliteDb): number {
  return new ComandasRepo(db).countOpenOrders();
}

/** Órdenes a liquidar por Ventas: existen, están impagas y no canceladas. */
export function getOrdersForSale(db: SqliteDb, orderIds: string[]): Order[] {
  const uniqueIds = Array.from(new Set(orderIds));
  if (uniqueIds.length === 0) {
    throw new ComandasError("INVALID_INPUT", "La venta requiere al menos una comanda.");
  }
  const repo = new ComandasRepo(db);
  return uniqueIds.map(orderId => {
    const row = repo.getOrder(orderId);
    if (!row) throw new ComandasError("NOT_FOUND", `No existe la comanda ${orderId}.`);
    if (row.status === "cancelled") {
      throw new ComandasError("CONFLICT", `La comanda ${row.code} está cancelada.`);
    }
    if (row.payment_status === "paid") {
      throw new ComandasError("CONFLICT", `La comanda ${row.code} ya está pagada.`);
    }
    return toOrder(row, repo.listOrderItems(orderId).map(toOrderItem));
  });
}

/* -------------------------------------------------------------------------- */
/* Comandos                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Crea la comanda completa (`RN-KDS-01`): agrupa por estación con `group_id`
 * común, congela precio/costo/IVA por línea y descuenta stock por el servicio
 * de Inventario. Si algo falla, la transacción revierte todo.
 */
export function createOrder(
  tx: PosTransaction,
  context: ComandasMutationContext,
  input: CreateOrderInput,
  options: ComandasServiceOptions = {},
): CreateOrderResult {
  const db = tx.connection;
  if (!input.items?.length) {
    throw new ComandasError("INVALID_INPUT", "Agrega al menos un producto a la orden.");
  }
  if (!(ORDER_ORIGINS as readonly string[]).includes(input.origin)) {
    throw new ComandasError("INVALID_INPUT", `Origen desconocido: ${String(input.origin)}`);
  }

  const activeProfile = getActiveProfile(db)?.id ?? DEFAULT_ACTIVE_PROFILE;
  const featureFlags = resolveProfileFeatureFlags(db, activeProfile);
  if (input.origin === "table" && !featureFlags["tables.enabled"]) {
    throw new ComandasError("INVALID_INPUT", "El perfil activo no tiene mesas activas.");
  }
  if (input.origin === "delivery" && !featureFlags["delivery.enabled"]) {
    throw new ComandasError("INVALID_INPUT", "El perfil activo no tiene delivery activo.");
  }
  if (input.origin === "pickup" && !featureFlags["pickup.enabled"]) {
    throw new ComandasError("INVALID_INPUT", "El perfil activo no tiene retiro activo.");
  }

  let table: TableEntry | null = null;
  if (input.origin === "table") {
    if (!input.tableId) throw new ComandasError("INVALID_INPUT", "Selecciona una mesa.");
    table = getTable(db, input.tableId);
    if (!table || !table.active) {
      throw new ComandasError("NOT_FOUND", `No existe una mesa activa ${input.tableId}.`);
    }
  }
  if (
    (input.origin === "delivery" || input.origin === "pickup") &&
    !input.customerName?.trim()
  ) {
    throw new ComandasError("INVALID_INPUT", "Indica el nombre del cliente.");
  }

  const ivaRate = currentIvaRate(db);
  const normalized = input.items.map(line => {
    const product = getProduct(db, line.productId);
    if (!product || !product.active || !product.sellable) {
      throw new ComandasError(
        "NOT_FOUND",
        `El producto ${line.productId} ya no está disponible para venta.`,
      );
    }
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new ComandasError("INVALID_INPUT", "La cantidad solicitada no es válida.");
    }
    const productStation = resolveProductStation(db, product.id);
    // RN-CFG-03: una estación desactivada redirige su producción a la otra.
    const station: Station =
      productStation === "bar" && !featureFlags["bar.enabled"]
        ? "kitchen"
        : productStation === "kitchen" && !featureFlags["kitchen.enabled"]
          ? "bar"
          : productStation;
    return {
      product,
      qty,
      station,
      note: line.note?.trim() || null,
    };
  });

  let delivery: Delivery | null = null;
  if (input.origin === "delivery" || input.origin === "pickup") {
    delivery = createDelivery(tx, context, {
      type: input.origin === "delivery" ? "delivery" : "pickup",
      customerName: input.customerName!.trim(),
      phone: input.phone,
      address: input.address,
      zoneId: input.zoneId ?? null,
    });
  }

  const groupId = randomUUID();
  const repo = new ComandasRepo(db);
  const createdAt = nowOf(context);
  const groups = new Map<Station, typeof normalized>();
  for (const line of normalized) {
    const lines = groups.get(line.station) ?? [];
    lines.push(line);
    groups.set(line.station, lines);
  }

  const orderIds: string[] = [];
  const createdOrders: Order[] = [];
  for (const [station, lines] of Array.from(groups.entries())) {
    const orderRow: OrderRow = {
      id: randomUUID(),
      code: codeFor("ORD", repo.nextSequence("order")),
      group_id: groupId,
      origin: input.origin,
      station,
      status: "pending",
      status_seq: 0,
      table_id: table?.id ?? null,
      table_name: table ? table.name ?? table.number : null,
      delivery_id: delivery?.id ?? null,
      customer_name: input.customerName?.trim() || table?.name || table?.number || "Mostrador",
      note: input.note?.trim() || "",
      cancel_reason: null,
      payment_status: "unpaid",
      payment_method: null,
      sale_id: null,
      paid_at: null,
      created_at: createdAt,
      created_by: context.actorId,
      updated_at: createdAt,
    };
    repo.insertOrder(orderRow);

    const items: OrderItem[] = lines.map(line => {
      const itemRow: OrderItemRow = {
        id: randomUUID(),
        order_id: orderRow.id,
        product_id: line.product.id,
        category_id: line.product.categoryId,
        name: line.product.name,
        qty: line.qty,
        unit_price_cents: line.product.priceCents,
        unit_cost_cents: line.product.costCents,
        tax_rate_pct: ivaRate,
        station,
        note: line.note,
        created_at: createdAt,
      };
      repo.insertOrderItem(itemRow);
      return toOrderItem(itemRow);
    });

    orderIds.push(orderRow.id);
    createdOrders.push(toOrder(orderRow, items));
  }

  // Descuenta stock por comanda para que el ledger quede ligado a su order_id.
  for (const order of createdOrders) {
    consumeOrderStock(tx, context, {
      orderId: order.id,
      lines: order.items.map(item => ({ productId: item.productId, qty: item.qty })),
    });
  }

  auditFor(tx, context).record({
    module: "comandas",
    entity: "order_group",
    entityId: groupId,
    action: "create",
    newValue: {
      origin: input.origin,
      orderIds,
      deliveryId: delivery?.id ?? null,
      tableId: table?.id ?? null,
    },
    commandId: context.commandId,
  });

  const events = options.events ?? new ComandasEventEmitter();
  const timestamp = nowOf(context);
  const printCommandId = context.commandId?.trim() || `order-group:${groupId}`;
  const presenceByStation = new Map<Station, ReturnType<typeof getKdsStationPresence>>();
  for (const order of createdOrders) {
    events.orderCreated({
      ...envelope(context, repo.nextSequence("event")),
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
        station: item.station,
      })),
      note: order.note,
    });

    const printerId = stationPrinterId(db, order.station);
    const delta = orderDeltaDataFor(order, context);
    // Ticket normal de cocina/barra (F1-05): una sola impresión por comanda.
    if (printerId) {
      enqueueOrderDelta(
        db,
        { commandId: printCommandId, printerId, orderId: order.id, data: delta },
        { clock: () => new Date(timestamp) },
      );
    }

    let presence = presenceByStation.get(order.station);
    if (!presence) {
      presence = getKdsStationPresence(db, order.station, { now: timestamp });
      presenceByStation.set(order.station, presence);
    }
    if (presence.online) continue;

    // Fallback RN-KDS-08: reutiliza el job normal/idempotente y avisa a Caja.
    let fallbackStatus: "queued" | "missing_printer" = "queued";
    let fallbackJobId: string | undefined;
    let fallbackError: string | undefined;
    if (!printerId) {
      fallbackStatus = "missing_printer";
      fallbackError = `MISSING_PRINTER: No hay impresora activa para la estación ${order.station}.`;
    } else {
      try {
        const [jobId] = enqueueOrderDelta(
          db,
          {
            commandId: printCommandId,
            printerId,
            orderId: order.id,
            data: delta,
            meta: { kdsFallback: true, station: order.station, station_id: order.station },
          },
          { clock: () => new Date(timestamp) },
        );
        fallbackJobId = jobId;
      } catch (error) {
        if (error instanceof ConfiguracionError && error.code === "MISSING_PRINTER") {
          fallbackStatus = "missing_printer";
          fallbackError = error.message;
        } else {
          throw error;
        }
      }
    }

    auditFor(tx, context).record({
      module: "kds",
      entity: "kds_fallback",
      entityId: order.station,
      action: "kds:fallback_activated",
      detail: `kds:fallback_activated station_id=${order.station} order=${order.id} ${fallbackStatus}${
        fallbackError ? `: ${fallbackError}` : ""
      }`,
      newValue: {
        station: order.station,
        stationId: order.station,
        station_id: order.station,
        orderId: order.id,
        groupId: order.groupId,
        printerId: printerId ?? null,
        jobId: fallbackJobId ?? null,
        thresholdSeconds: presence.thresholdSeconds,
        lastSeenAt: presence.lastSeenAt,
        fallbackStatus,
        ...(fallbackError ? { error: fallbackError } : {}),
      },
      commandId: context.commandId ?? null,
    });

    events.kdsFallbackActivated({
      ...envelope(context, repo.nextSequence("event")),
      orderId: order.id,
      groupId: order.groupId,
      station: order.station,
      stationId: order.station,
      station_id: order.station,
      thresholdSeconds: presence.thresholdSeconds,
      fallbackStatus,
      ...(printerId ? { printerId } : {}),
      ...(fallbackJobId ? { jobId: fallbackJobId } : {}),
      ...(fallbackError ? { error: fallbackError } : {}),
    });
  }

  // Expo consolidado: solo con `expo.enabled=true` y `print.expo_always=true`.
  if (
    createdOrders.length > 0 &&
    featureFlags["expo.enabled"] &&
    getSetting(db, "print.expo_always")?.value === true
  ) {
    const expoPrinterId = stationPrinterId(db, "expo");
    if (expoPrinterId) {
      enqueueExpoTicket(
        db,
        {
          commandId: printCommandId,
          printerId: expoPrinterId,
          groupId,
          data: expoTicketDataFor(createdOrders, context, delivery),
        },
        { clock: () => new Date(timestamp) },
      );
    }
  }

  if (input.paymentMethod) {
    registerSale(
      tx,
      context,
      {
        orderIds,
        paymentMethod: input.paymentMethod,
        serviceFeeCents: delivery?.feeCents ?? 0,
      },
      { events: options.ventasEvents },
    );
  }

  return { orderIds, groupId, deliveryId: delivery?.id ?? null };
}

/**
 * Transición validada de la máquina de estados (`docs/reglas.md` §6.4).
 * Cancelar exige motivo y devuelve el stock exacto por Inventario.
 */
export function updateOrderStatus(
  tx: PosTransaction,
  context: ComandasMutationContext,
  input: UpdateOrderStatusInput,
  options: ComandasServiceOptions = {},
): UpdateOrderStatusResult {
  const repo = new ComandasRepo(tx.connection);
  const row = repo.getOrder(input.orderId);
  if (!row) throw new ComandasError("NOT_FOUND", `No existe la comanda ${input.orderId}.`);
  const currentStatus = row.status as OrderStatus;
  if (!ORDER_TRANSITIONS[currentStatus].includes(input.status)) {
    throw new ComandasError(
      "INVALID_ORDER_STATE",
      `No se puede pasar de ${currentStatus} a ${input.status}.`,
    );
  }

  const reason = input.reason?.trim() || null;
  if (input.status === "cancelled") {
    if (!reason) {
      throw new ComandasError("INVALID_INPUT", "El motivo de cancelación es obligatorio.");
    }
    restoreOrderStock(tx, context, { orderId: row.id });
  }

  const statusSeq = row.status_seq + 1;
  const updatedAt = nowOf(context);
  repo.updateStatus(row.id, input.status, statusSeq, input.status === "cancelled" ? reason : null, updatedAt);

  if (row.delivery_id) {
    const deliveryOrders = listOrders(tx.connection, { deliveryId: row.delivery_id });
    syncDeliveryFromOrders(
      tx,
      context,
      row.delivery_id,
      deliveryOrders.map(order => ({ status: order.status })),
    );
  }

  auditFor(tx, context).record({
    module: "comandas",
    entity: "order",
    entityId: row.id,
    action: "status",
    previousValue: { status: currentStatus },
    newValue: { status: input.status, status_seq: statusSeq },
    reason,
    commandId: context.commandId,
  });

  const updated = repo.getOrder(row.id) as OrderRow;
  const order = toOrder(updated, repo.listOrderItems(row.id).map(toOrderItem));
  (options.events ?? new ComandasEventEmitter()).orderStatusChanged({
    ...envelope(context, repo.nextSequence("event")),
    orderId: order.id,
    station: order.station,
    status: order.status,
    previousStatus: currentStatus,
  });

  return { order, statusSeq };
}

/** Marca las órdenes como pagadas al confirmar la venta (`sale_id` en órdenes). */
export function markOrdersPaid(
  tx: PosTransaction,
  context: ComandasMutationContext,
  input: MarkOrdersPaidInput,
): Order[] {
  const repo = new ComandasRepo(tx.connection);
  const paidAt = input.paidAt;
  const updated: Order[] = [];
  for (const orderId of input.orderIds) {
    const row = repo.getOrder(orderId);
    if (!row) throw new ComandasError("NOT_FOUND", `No existe la comanda ${orderId}.`);
    if (row.status === "cancelled") {
      throw new ComandasError("CONFLICT", `La comanda ${row.code} está cancelada.`);
    }
    if (row.payment_status === "paid") {
      if (row.sale_id !== input.saleId) {
        throw new ComandasError("CONFLICT", `La comanda ${row.code} ya está pagada por otra venta.`);
      }
      updated.push(toOrder(row, repo.listOrderItems(orderId).map(toOrderItem)));
      continue;
    }
    repo.markPaid(orderId, input.saleId, input.paymentMethod, paidAt, nowOf(context));
    const paid = repo.getOrder(orderId) as OrderRow;
    updated.push(toOrder(paid, repo.listOrderItems(orderId).map(toOrderItem)));
  }
  return updated;
}

/**
 * Puerto que Mesas usa para transferir comandas: Mesas valida y este módulo
 * mueve `orders` (Comandas es el dueño de la tabla).
 */
export function createTableOrdersPort(
  tx: PosTransaction,
  context: ComandasMutationContext,
): {
  listOpenOrderIds: (tableId: string) => string[];
  moveOpenOrders: (fromTableId: string, toTableId: string) => string[];
} {
  const db = tx.connection;
  return {
    listOpenOrderIds: tableId => listOpenOrdersByTable(db, tableId).map(order => order.id),
    moveOpenOrders: (fromTableId, toTableId) => {
      const destination = getTable(db, toTableId);
      if (!destination) {
        throw new ComandasError("NOT_FOUND", `No existe la mesa ${toTableId}.`);
      }
      const open = listOpenOrdersByTable(db, fromTableId);
      const repo = new ComandasRepo(db);
      const updatedAt = nowOf(context);
      for (const order of open) {
        repo.moveToTable(order.id, toTableId, destination.name ?? destination.number, updatedAt);
      }
      if (open.length > 0) {
        auditFor(tx, context).record({
          module: "comandas",
          entity: "order_group",
          entityId: open[0]!.groupId,
          action: "move_table",
          previousValue: { tableId: fromTableId },
          newValue: { tableId: toTableId, orderIds: open.map(order => order.id) },
          commandId: context.commandId,
        });
      }
      return open.map(order => order.id);
    },
  };
}
