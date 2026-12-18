/**
 * Esquema propiedad del módulo Tiempo Real (RT-11).
 *
 * Tablas de plataforma de eventos/KDS según docs/reglas.md §4.2 y DDL
 * normativo de docs/esquema-v2.md §1.8. El DDL también se aplica desde
 * `server/db/schema.ts` en el arranque; aquí queda documentada la propiedad.
 */

export const MODULE_TABLES = ["kds_acks", "event_outbox"] as const;

export const KDS_ACKS_DDL = `
CREATE TABLE IF NOT EXISTS kds_acks (
  screen_id   TEXT PRIMARY KEY,
  last_seq    INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
)`;

export const EVENT_OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS event_outbox (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL UNIQUE,
  seq           INTEGER NOT NULL UNIQUE,
  event_type    TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  command_id    TEXT,
  created_at    TEXT NOT NULL,
  delivered_at  TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT
)`;

export type KdsAckRow = {
  screen_id: string;
  last_seq: number;
  updated_at: string;
};

export type EventOutboxRow = {
  id: string;
  event_id: string;
  seq: number;
  event_type: string;
  payload_json: string;
  command_id: string | null;
  created_at: string;
  delivered_at: string | null;
  attempts: number;
  last_error: string | null;
};
