/**
 * Contratos de eventos del módulo Impresión (`docs/reglas.md` §8).
 * No conoce Socket.io: recibe un listener que el gateway de Tiempo Real conecta.
 */

import type { JobStatus, PrinterStatusValue } from "./types";

export type PrintJobUpdatedEvent = {
  jobId: string;
  printerId: string;
  status: JobStatus;
  error?: string;
  commandId: string;
};

export type PrinterStatusChangedEvent = {
  printerId: string;
  status: PrinterStatusValue;
  error?: string;
};

export type PrintEvent =
  | { type: "print:jobUpdated"; payload: PrintJobUpdatedEvent }
  | { type: "printer:statusChanged"; payload: PrinterStatusChangedEvent };

export type PrintEventListener = (event: PrintEvent) => void;

export class PrintEvents {
  constructor(private readonly listener?: PrintEventListener) {}

  jobUpdated(payload: PrintJobUpdatedEvent): void {
    this.listener?.({ type: "print:jobUpdated", payload });
  }

  printerStatusChanged(payload: PrinterStatusChangedEvent): void {
    this.listener?.({ type: "printer:statusChanged", payload });
  }
}
