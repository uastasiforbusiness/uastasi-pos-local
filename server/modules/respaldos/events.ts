/**
 * Contratos de eventos del módulo Respaldos (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const RespaldosEvents = {
  BackupCompleted: "backup:completed",
  RestoreCompleted: "restore:completed",
} as const;

export type BackupCompletedPayload = EventEnvelope & {
  /** Nombre del archivo `.db` del respaldo. */
  fileId: string;
  size: number;
  durationMs: number;
};

export type RestoreCompletedPayload = EventEnvelope & {
  /** Nombre del archivo `.db` restaurado. */
  fileId: string;
  /** Sesiones revocadas por la restauración (RN-BAK-03). */
  invalidatedSessions: number;
  /** Tamaño de la base restaurada en bytes. */
  size: number;
};

export type RespaldosEvent =
  | {
      type: typeof RespaldosEvents.BackupCompleted;
      payload: BackupCompletedPayload;
    }
  | {
      type: typeof RespaldosEvents.RestoreCompleted;
      payload: RestoreCompletedPayload;
    };

export type RespaldosEventListener = (event: RespaldosEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class RespaldosEventEmitter {
  constructor(private readonly listener?: RespaldosEventListener) {}

  backupCompleted(payload: BackupCompletedPayload): void {
    this.listener?.({ type: RespaldosEvents.BackupCompleted, payload });
  }

  restoreCompleted(payload: RestoreCompletedPayload): void {
    this.listener?.({ type: RespaldosEvents.RestoreCompleted, payload });
  }
}
