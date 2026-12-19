/**
 * Contratos de eventos del módulo Comandas (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope, OrderOrigin, OrderStatus, Station } from "../../../shared/types";

export const ComandasEvents = {
  OrderCreated: "order:created",
  OrderStatusChanged: "order:statusChanged",
  KdsFallbackActivated: "kds:fallback_activated",
} as const;

/** Ítem mínimo para KDS/impresión: sin precios ni costos. */
export type OrderCreatedItem = {
  productId: string;
  name: string;
  qty: number;
  note?: string;
  station: Station;
};

export type OrderCreatedPayload = EventEnvelope & {
  orderId: string;
  groupId: string;
  station: Station;
  origin: OrderOrigin;
  tableId?: string;
  tableName?: string;
  deliveryId?: string;
  customerName: string;
  items: OrderCreatedItem[];
  note: string;
};

export type OrderStatusChangedPayload = EventEnvelope & {
  orderId: string;
  station: Station;
  status: OrderStatus;
  previousStatus: OrderStatus;
};

export type KdsFallbackActivatedPayload = EventEnvelope & {
  orderId: string;
  groupId: string;
  station: Station;
  stationId: Station;
  station_id: Station;
  thresholdSeconds: number;
  fallbackStatus: "queued" | "missing_printer";
  printerId?: string;
  jobId?: string;
  error?: string;
};

export type ComandasEvent =
  | { type: typeof ComandasEvents.OrderCreated; payload: OrderCreatedPayload }
  | { type: typeof ComandasEvents.OrderStatusChanged; payload: OrderStatusChangedPayload }
  | { type: typeof ComandasEvents.KdsFallbackActivated; payload: KdsFallbackActivatedPayload };

export type ComandasEventListener = (event: ComandasEvent) => void;

const globalListeners = new Set<ComandasEventListener>();

/**
 * Suscribe el adaptador de Tiempo Real (Socket.io) a los eventos del módulo.
 * El servicio sigue sin conocer Socket.io; el composition root conecta ambos.
 */
export function subscribeComandasEvents(listener: ComandasEventListener): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class ComandasEventEmitter {
  constructor(private readonly listener?: ComandasEventListener) {}

  private dispatch(event: ComandasEvent): void {
    this.listener?.(event);
    for (const listener of Array.from(globalListeners)) listener(event);
  }

  orderCreated(payload: OrderCreatedPayload): void {
    this.dispatch({ type: ComandasEvents.OrderCreated, payload });
  }

  orderStatusChanged(payload: OrderStatusChangedPayload): void {
    this.dispatch({ type: ComandasEvents.OrderStatusChanged, payload });
  }

  kdsFallbackActivated(payload: KdsFallbackActivatedPayload): void {
    this.dispatch({ type: ComandasEvents.KdsFallbackActivated, payload });
  }
}
