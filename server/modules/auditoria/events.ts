/**
 * Contratos de eventos del módulo Auditoría (API pública, RT-12).
 *
 * No conoce Socket.io: el gateway de Tiempo Real conecta los listeners.
 */

export const AuditEvents = {
  /** Se emite después de confirmar una entrada nueva de auditoría. */
  EntryRecorded: "audit:entry-recorded",
} as const;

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
