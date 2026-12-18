/**
 * Repositorio privado del módulo Tiempo Real (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Persiste:
 * - `kds_acks`: watermark por pantalla KDS (`RN-KDS-06`).
 * - `event_outbox`: eventos incrementales con `seq` global para replay en
 *   reconexión (no se re-emiten eventos con `seq <= ack`).
 */

import type { SqliteDb } from "../../db/sqlite";
import type { EventOutboxRow, KdsAckRow } from "./schema";

const OUTBOX_COLUMNS =
  "id, event_id, seq, event_type, payload_json, command_id, created_at, delivered_at, attempts, last_error";

export class TiempoRealRepo {
  constructor(private readonly db: SqliteDb) {}

  getKdsAck(screenId: string): KdsAckRow | undefined {
    return this.db
      .prepare("SELECT screen_id, last_seq, updated_at FROM kds_acks WHERE screen_id = ?")
      .get(screenId) as KdsAckRow | undefined;
  }

  /**
   * Avance monotónico del watermark: un `last_seq` igual o menor al actual no
   * toca la fila (ni `updated_at`), por lo que el ack repetido es no-op.
   */
  upsertKdsAck(screenId: string, lastSeq: number, updatedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO kds_acks (screen_id, last_seq, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(screen_id) DO UPDATE SET
           last_seq = excluded.last_seq,
           updated_at = excluded.updated_at
         WHERE excluded.last_seq > kds_acks.last_seq`,
      )
      .run(screenId, lastSeq, updatedAt);
  }

  /** Refresca `updated_at` de una pantalla/estación sin tocar su watermark. */
  touchKdsHeartbeat(screenId: string, updatedAt: string): void {
    this.db
      .prepare(
        `INSERT INTO kds_acks (screen_id, last_seq, updated_at)
         VALUES (?, 0, ?)
         ON CONFLICT(screen_id) DO UPDATE SET updated_at = excluded.updated_at`,
      )
      .run(screenId, updatedAt);
  }

  /** Marca ausencia de heartbeat sin borrar la fila (RT-06). */
  markKdsHeartbeatStale(screenId: string, staleAt: string): void {
    this.db
      .prepare("UPDATE kds_acks SET updated_at = ? WHERE screen_id = ?")
      .run(staleAt, screenId);
  }

  listKdsAcks(): KdsAckRow[] {
    return this.db
      .prepare("SELECT screen_id, last_seq, updated_at FROM kds_acks ORDER BY screen_id")
      .all() as KdsAckRow[];
  }

  insertOutboxEvent(row: EventOutboxRow): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO event_outbox (${OUTBOX_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.event_id,
        row.seq,
        row.event_type,
        row.payload_json,
        row.command_id,
        row.created_at,
        row.delivered_at,
        row.attempts,
        row.last_error,
      );
  }

  listOutboxEventsAfter(afterSeq: number, limit: number): EventOutboxRow[] {
    return this.db
      .prepare(
        `SELECT ${OUTBOX_COLUMNS} FROM event_outbox
         WHERE seq > ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(afterSeq, limit) as EventOutboxRow[];
  }
}
