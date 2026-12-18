/** Helpers de presentación sin reglas de negocio (RT-13). */

import { fromCents, toCents } from "@shared/money";
import type { DeliveryStatus, OrderStatus, PaymentMethod, Role } from "@shared/types";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrador",
  cashier: "Cajero",
  waiter: "Mesero",
  kitchen: "Cocina / Bar",
  courier: "Repartidor",
};

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  mixed: "Pago mixto",
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: "Pendiente",
  preparing: "En preparación",
  ready: "Listo",
  delivered: "Entregado",
  cancelled: "Anulada",
};

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  received: "Recibido",
  preparing: "Preparando",
  ready: "Listo",
  on_route: "En ruta",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("es-MX", {
  hour: "2-digit",
  minute: "2-digit",
  day: "2-digit",
  month: "short",
});

const HOURS_FORMATTER = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 1 });

export function formatDateTime(value: string): string {
  return DATE_TIME_FORMATTER.format(new Date(value));
}

export function minutesSince(value: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function formatHours(hours: number): string {
  return `${HOURS_FORMATTER.format(Number.isFinite(hours) ? hours : 0)} h`;
}

/** Captura de pesos en formularios → centavos enteros con half-up (shared/money). */
export function parsePesosToCents(value: string): number | null {
  const normalized = value.trim().replace(",", ".");
  if (!normalized) return null;
  const pesos = Number(normalized);
  if (!Number.isFinite(pesos) || pesos < 0) return null;
  try {
    return toCents(pesos);
  } catch {
    return null;
  }
}

/** Presentación en formularios de edición: centavos → cadena decimal en pesos. */
export function centsToPesosInput(cents: number): string {
  return String(fromCents(cents));
}
