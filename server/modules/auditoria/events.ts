/**
 * Contratos de eventos del módulo Auditoría (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const AuditEvents = {
  EntryRecorded: "audit:entry-recorded",
  FraudAlert: "audit:fraudAlert",
} as const;

/** Evento interno: la entrada ya se persistió en `audit_log`. */
export type AuditEntryRecordedPayload = {
  id: string;
  module: string;
  entity: string;
  entityId: string | null;
  action: string;
  actorId: string;
  commandId: string | null;
  createdAt: string;
};

export type FraudAlertSeverity = "low" | "medium" | "high" | "critical";

export type AuditFraudAlertPayload = EventEnvelope & {
  alertId: string;
  type: string;
  severity: FraudAlertSeverity;
};

export type AuditEvent =
  | { type: typeof AuditEvents.EntryRecorded; payload: AuditEntryRecordedPayload }
  | { type: typeof AuditEvents.FraudAlert; payload: AuditFraudAlertPayload };

export type AuditEventListener = (event: AuditEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class AuditEventEmitter {
  constructor(private readonly listener?: AuditEventListener) {}

  entryRecorded(payload: AuditEntryRecordedPayload): void {
    this.listener?.({ type: AuditEvents.EntryRecorded, payload });
  }

  fraudAlert(payload: AuditFraudAlertPayload): void {
    this.listener?.({ type: AuditEvents.FraudAlert, payload });
  }
}
