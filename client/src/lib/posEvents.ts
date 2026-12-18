/**
 * Catálogo cliente de eventos incrementales server→client (F2-08).
 * Los nombres coinciden con `REALTIME_EVENT_POLICY` del servidor; un evento
 * sin política no se emite. El payload es el sobre `EventEnvelope` + campos.
 */

import {
  DELIVERY_STATUSES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type DeliveryStatus,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from "@shared/types";
import type { PosSnapshot } from "./posSnapshot";

export const POS_INCREMENTAL_EVENTS = [
  "order:created",
  "order:statusChanged",
  "kds:fallback_activated",
  "delivery:updated",
  "sale:completed",
  "shift:closed",
  "print:jobUpdated",
  "printer:statusChanged",
  "printers:updated",
  "inventory:lowStock",
  "settings:updated",
  "featureFlags:updated",
  "profile:changed",
  "tables:updated",
  "employees:updated",
  "onboarding:statusChanged",
  "onboarding:completed",
  "backup:completed",
  "restore:completed",
  "audit:fraudAlert",
] as const;

export type PosRealtimeEventType = (typeof POS_INCREMENTAL_EVENTS)[number];

export type PosRealtimeEvent = {
  type: PosRealtimeEventType;
  payload: Record<string, unknown>;
};

export function eventSeq(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null) return null;
  const seq = (payload as Record<string, unknown>).seq;
  return typeof seq === "number" && Number.isFinite(seq) ? seq : null;
}

/** Eventos que cambian datos del snapshot además de las queries tRPC. */
export function requiresSnapshotRefresh(event: PosRealtimeEvent): boolean {
  if (
    event.type === "settings:updated" ||
    event.type === "featureFlags:updated" ||
    event.type === "profile:changed" ||
    event.type === "employees:updated"
  ) {
    return true;
  }
  if (event.type === "order:created") {
    return event.payload.origin === "delivery" || event.payload.origin === "pickup";
  }
  return false;
}

function asOrderStatus(value: unknown): OrderStatus | null {
  return typeof value === "string" && (ORDER_STATUSES as readonly string[]).includes(value)
    ? (value as OrderStatus)
    : null;
}

function asDeliveryStatus(value: unknown): DeliveryStatus | null {
  return typeof value === "string" && (DELIVERY_STATUSES as readonly string[]).includes(value)
    ? (value as DeliveryStatus)
    : null;
}

function asPaymentStatus(value: unknown): PaymentStatus | null {
  return typeof value === "string" && (PAYMENT_STATUSES as readonly string[]).includes(value)
    ? (value as PaymentStatus)
    : null;
}

function asPaymentMethod(value: unknown): PaymentMethod | null {
  return typeof value === "string" && (PAYMENT_METHODS as readonly string[]).includes(value)
    ? (value as PaymentMethod)
    : null;
}

/** Aplica un evento incremental al snapshot en memoria sin pedir estado completo. */
export function applySnapshotEvent(
  snapshot: PosSnapshot | null,
  event: PosRealtimeEvent,
): PosSnapshot | null {
  if (!snapshot) return snapshot;
  const payload = event.payload;

  if (event.type === "order:statusChanged" && snapshot.orders) {
    const orderId = typeof payload.orderId === "string" ? payload.orderId : null;
    const status = asOrderStatus(payload.status);
    if (!orderId || !status) return snapshot;
    return {
      ...snapshot,
      orders: snapshot.orders.map(order => (order.id === orderId ? { ...order, status } : order)),
    };
  }

  if (event.type === "delivery:updated" && snapshot.deliveries) {
    const deliveryId = typeof payload.deliveryId === "string" ? payload.deliveryId : null;
    if (!deliveryId) return snapshot;
    const status = asDeliveryStatus(payload.status);
    const paymentStatus = asPaymentStatus(payload.paymentStatus);
    const paymentMethod = asPaymentMethod(payload.paymentMethod);
    const courierId =
      typeof payload.courierId === "string" || payload.courierId === null
        ? (payload.courierId as string | null)
        : undefined;
    return {
      ...snapshot,
      deliveries: snapshot.deliveries.map(delivery => {
        if (delivery.id !== deliveryId) return delivery;
        return {
          ...delivery,
          ...(status ? { status } : {}),
          ...(paymentStatus ? { paymentStatus } : {}),
          ...(paymentMethod ? { paymentMethod } : {}),
          ...(courierId !== undefined ? { courierId } : {}),
        };
      }),
    };
  }

  return snapshot;
}
