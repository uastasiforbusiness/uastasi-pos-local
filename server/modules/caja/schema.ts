/**
 * Esquema propiedad del módulo Caja (RT-11).
 *
 * Tablas `shifts` y `cash_movements` según docs/reglas.md §4.2 y DDL normativo
 * de docs/esquema-v2.md §1.7. Importes siempre en centavos enteros (RT-04).
 */

export const MODULE_TABLES = ["shifts", "cash_movements"] as const;

export const SHIFTS_TABLE = "shifts";

export const SHIFTS_DDL = `
CREATE TABLE IF NOT EXISTS shifts (
  id                    TEXT PRIMARY KEY,
  code                  TEXT NOT NULL UNIQUE,
  opened_by             TEXT NOT NULL REFERENCES employees(id),
  opened_at             TEXT NOT NULL,
  opening_float_cents   INTEGER NOT NULL DEFAULT 0 CHECK (opening_float_cents >= 0),
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at             TEXT,
  counted_cash_cents    INTEGER,
  expected_cash_cents   INTEGER,
  difference_cents      INTEGER
)`;

export const SHIFTS_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_open ON shifts(status) WHERE status = 'open'`,
] as const;

export const CASH_MOVEMENTS_TABLE = "cash_movements";

export const CASH_MOVEMENTS_DDL = `
CREATE TABLE IF NOT EXISTS cash_movements (
  id            TEXT PRIMARY KEY,
  shift_id      TEXT NOT NULL REFERENCES shifts(id),
  type          TEXT NOT NULL CHECK (type IN ('in', 'out')),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  reason        TEXT NOT NULL,
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  created_at    TEXT NOT NULL
)`;

export const CASH_MOVEMENTS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_cash_movements_shift ON cash_movements(shift_id)`,
] as const;

/** DDL del módulo en orden de dependencias (shifts → cash_movements). */
export const CAJA_DDL = [
  SHIFTS_DDL,
  ...SHIFTS_INDEXES,
  CASH_MOVEMENTS_DDL,
  ...CASH_MOVEMENTS_INDEXES,
] as const;

/** Fila cruda de `shifts` (docs/esquema-v2.md §1.5). */
export type ShiftRow = {
  id: string;
  code: string;
  opened_by: string;
  opened_at: string;
  opening_float_cents: number;
  status: string;
  closed_at: string | null;
  counted_cash_cents: number | null;
  expected_cash_cents: number | null;
  difference_cents: number | null;
};

/** Fila cruda de `cash_movements`. */
export type CashMovementRow = {
  id: string;
  shift_id: string;
  type: string;
  amount_cents: number;
  reason: string;
  employee_id: string;
  created_at: string;
};
