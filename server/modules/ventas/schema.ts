/**
 * Esquema propiedad del módulo Ventas y Pagos (RT-11).
 *
 * Tablas `sales`, `sale_payments` y `payment_methods` según docs/reglas.md
 * §4.2 y DDL normativo de docs/esquema-v2.md §1.5. Todo importe en centavos
 * enteros (RT-04); ventas y pagos son append-only.
 */

export const MODULE_TABLES = ["sales", "sale_payments", "payment_methods"] as const;

export const SALES_TABLE = "sales";

export const SALES_DDL = `
CREATE TABLE IF NOT EXISTS sales (
  id                TEXT PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  shift_id          TEXT REFERENCES shifts(id),
  subtotal_cents    INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents         INTEGER NOT NULL CHECK (tax_cents >= 0),
  total_cents       INTEGER NOT NULL CHECK (total_cents >= 0),
  cost_cents        INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  service_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_fee_cents >= 0),
  payment_method    TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed')),
  cash_assigned_cents INTEGER CHECK (cash_assigned_cents IS NULL OR cash_assigned_cents >= 0),
  cash_tendered_cents INTEGER CHECK (cash_tendered_cents IS NULL OR cash_tendered_cents >= 0),
  employee_id       TEXT NOT NULL REFERENCES employees(id),
  created_at        TEXT NOT NULL,
  CHECK (cash_assigned_cents IS NULL OR cash_tendered_cents IS NULL OR cash_tendered_cents >= cash_assigned_cents)
)`;

export const SALES_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id)`,
] as const;

export const SALE_PAYMENTS_TABLE = "sale_payments";

export const SALE_PAYMENTS_DDL = `
CREATE TABLE IF NOT EXISTS sale_payments (
  id            TEXT PRIMARY KEY,
  sale_id       TEXT NOT NULL REFERENCES sales(id),
  method        TEXT NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  label         TEXT,
  created_at    TEXT NOT NULL
)`;

export const SALE_PAYMENTS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_sale_payments_sale ON sale_payments(sale_id)`,
] as const;

export const PAYMENT_METHODS_TABLE = "payment_methods";

export const PAYMENT_METHODS_DDL = `
CREATE TABLE IF NOT EXISTS payment_methods (
  id               TEXT PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE CHECK (code IN ('cash', 'card', 'transfer', 'mixed')),
  name             TEXT NOT NULL,
  requires_change  INTEGER NOT NULL DEFAULT 0 CHECK (requires_change IN (0, 1)),
  opens_drawer     INTEGER NOT NULL DEFAULT 0 CHECK (opens_drawer IN (0, 1)),
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
)`;

/** DDL del módulo en orden de dependencias (turnos → ventas → pagos). */
export const VENTAS_DDL = [
  SALES_DDL,
  ...SALES_INDEXES,
  SALE_PAYMENTS_DDL,
  ...SALE_PAYMENTS_INDEXES,
  PAYMENT_METHODS_DDL,
] as const;

/** Fila cruda de `sales` (docs/esquema-v2.md §1.5). */
export type SaleRow = {
  id: string;
  code: string;
  shift_id: string | null;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  cost_cents: number;
  service_fee_cents: number;
  payment_method: string;
  cash_assigned_cents: number | null;
  cash_tendered_cents: number | null;
  employee_id: string;
  created_at: string;
};

/** Fila cruda de `sale_payments`. */
export type SalePaymentRow = {
  id: string;
  sale_id: string;
  method: string;
  amount_cents: number;
  label: string | null;
  created_at: string;
};

/** Fila cruda de `payment_methods`. */
export type PaymentMethodRow = {
  id: string;
  code: string;
  name: string;
  requires_change: number;
  opens_drawer: number;
  active: number;
  updated_by: string;
  updated_at: string;
};
