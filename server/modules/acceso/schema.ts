/**
 * Esquema propiedad del módulo Acceso y Sesiones (RT-11).
 *
 * Tabla `sessions` según docs/reglas.md §4.2 y DDL normativo de
 * docs/esquema-v2.md §1.2. El token en claro nunca se persiste: la PK es su
 * SHA-256 (`RN-SES-03`). `idle_minutes` y `expires_at` se guardan desde F2-06;
 * la expiración por inactividad y su job son de F3-01.
 */

export const MODULE_TABLES = ["sessions"] as const;

export const SESSIONS_TABLE = "sessions";

export const SESSIONS_DDL = `
CREATE TABLE IF NOT EXISTS sessions (
  token_hash      TEXT PRIMARY KEY,
  employee_id     TEXT NOT NULL REFERENCES employees(id),
  device_id       TEXT,
  idle_minutes    INTEGER NOT NULL CHECK (idle_minutes BETWEEN 5 AND 15),
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  revoked_at      TEXT,
  revoked_reason  TEXT
)`;

export const SESSIONS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_sessions_employee ON sessions(employee_id)`,
] as const;

export const ACCESO_DDL = [SESSIONS_DDL, ...SESSIONS_INDEXES] as const;

/** Fila cruda de `sessions` (docs/esquema-v2.md §1.2). */
export type SessionRow = {
  token_hash: string;
  employee_id: string;
  device_id: string | null;
  idle_minutes: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
};
