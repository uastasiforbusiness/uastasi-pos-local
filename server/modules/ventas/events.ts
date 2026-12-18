/**
 * Contratos de eventos del módulo Ventas y Pagos (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope, PaymentAllocation, PaymentMethod } from "../../../shared/types";

export const VentasEvents = {
  SaleCompleted: "sale:completed",
} as const;

export type SaleCompletedPayload = EventEnvelope & {
  saleId: string;
  /** Folio consecutivo VTA (`Sale.code`). */
  folio: string;
  totalCents: number;
  subtotalCents: number;
  taxCents: number;
  paymentMethod: PaymentMethod;
  payments: PaymentAllocation[];
  orderIds: string[];
};

export type VentasEvent = {
  type: typeof VentasEvents.SaleCompleted;
  payload: SaleCompletedPayload;
};

export type VentasEventListener = (event: VentasEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class VentasEventEmitter {
  constructor(private readonly listener?: VentasEventListener) {}

  saleCompleted(payload: SaleCompletedPayload): void {
    this.listener?.({ type: VentasEvents.SaleCompleted, payload });
  }
}
