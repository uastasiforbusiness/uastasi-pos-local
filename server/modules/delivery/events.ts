/**
 * Contratos de eventos del módulo Delivery (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { DeliveryStatus, EventEnvelope, PaymentStatus } from "../../../shared/types";

export const DeliveryEvents = {
  DeliveryUpdated: "delivery:updated",
} as const;

export type DeliveryUpdatedPayload = EventEnvelope & {
  deliveryId: string;
  status: DeliveryStatus;
  courierId: string | null;
  paymentStatus: PaymentStatus;
};

export type DeliveryEvent = {
  type: typeof DeliveryEvents.DeliveryUpdated;
  payload: DeliveryUpdatedPayload;
};

export type DeliveryEventListener = (event: DeliveryEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class DeliveryEventEmitter {
  constructor(private readonly listener?: DeliveryEventListener) {}

  deliveryUpdated(payload: DeliveryUpdatedPayload): void {
    this.listener?.({ type: DeliveryEvents.DeliveryUpdated, payload });
  }
}
