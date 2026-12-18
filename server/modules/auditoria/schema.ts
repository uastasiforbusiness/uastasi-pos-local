/**
 * Esquema propiedad del módulo Auditoría (RT-11).
 *
 * Tabla `audit_log` append-only según docs/esquema-v2.md §1.8 y
 * docs/modulo-configuracion.md §6.4.2. Nunca se actualiza ni se elimina
 * (`RN-AUD-05`, `RN-DAT-08`).
 */

export const MODULE_TABLES = ["audit_log"] as const;

export const AUDIT_LOG_TABLE = "audit_log";

export const AUDIT_LOG_DDL = `
CREATE TABLE IF NOT EXISTS audit_log (
  id              TEXT PRIMARY KEY,
  created_at      TEXT NOT NULL,
  actor_id        TEXT NOT NULL,
  actor_name      TEXT NOT NULL,
  module          TEXT NOT NULL,
  entity          TEXT NOT NULL,
  entity_id       TEXT,
  action          TEXT NOT NULL,
  detail          TEXT,
  previous_value  TEXT,
  new_value       TEXT,
  reason          TEXT,
  command_id      TEXT,
  device_id       TEXT,
  ip              TEXT
)`;

export const AUDIT_LOG_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_module ON audit_log(module, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor_id, created_at)`,
] as const;

export const AUDIT_LOG_COLUMNS = [
  "id",
  "created_at",
  "actor_id",
  "actor_name",
  "module",
  "entity",
  "entity_id",
  "action",
  "detail",
  "previous_value",
  "new_value",
  "reason",
  "command_id",
  "device_id",
  "ip",
] as const;

/** Fila de `audit_log` tal como vive en SQLite. */
export type AuditLogRow = {
  id: string;
  created_at: string;
  actor_id: string;
  actor_name: string;
  module: string;
  entity: string;
  entity_id: string | null;
  action: string;
  detail: string | null;
  previous_value: string | null;
  new_value: string | null;
  reason: string | null;
  command_id: string | null;
  device_id: string | null;
  ip: string | null;
};
