/**
 * Contratos de eventos del módulo Caja (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const CajaEvents = {
  ShiftClosed: "shift:closed",
} as const;

export type ShiftClosedPayload = EventEnvelope & {
  shiftId: string;
  expectedCents: number;
  countedCents: number;
  differenceCents: number;
};

export type CajaEvent = {
  type: typeof CajaEvents.ShiftClosed;
  payload: ShiftClosedPayload;
};

export type CajaEventListener = (event: CajaEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class CajaEventEmitter {
  constructor(private readonly listener?: CajaEventListener) {}

  shiftClosed(payload: ShiftClosedPayload): void {
    this.listener?.({ type: CajaEvents.ShiftClosed, payload });
  }
}
