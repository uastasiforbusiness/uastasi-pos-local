/**
 * Esquema propiedad del módulo Personal (RT-11).
 *
 * Tablas `employees` y `attendance` según docs/reglas.md §4.2 y DDL normativo
 * de docs/esquema-v2.md §1.2. El índice único parcial `uq_attendance_open`
 * garantiza a nivel SQL un solo fichaje abierto por empleado (`RN-PER-02`).
 */

export const MODULE_TABLES = ["employees", "attendance"] as const;

export const EMPLOYEES_TABLE = "employees";

export const EMPLOYEES_DDL = `
CREATE TABLE IF NOT EXISTS employees (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  role                  TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'waiter', 'kitchen', 'courier')),
  pin_hash              TEXT NOT NULL,
  active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  rate_cents_per_hour   INTEGER NOT NULL DEFAULT 0 CHECK (rate_cents_per_hour >= 0),
  hire_date             TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
)`;

export const ATTENDANCE_TABLE = "attendance";

export const ATTENDANCE_DDL = `
CREATE TABLE IF NOT EXISTS attendance (
  id             TEXT PRIMARY KEY,
  employee_id    TEXT NOT NULL REFERENCES employees(id),
  employee_name  TEXT NOT NULL,
  check_in       TEXT NOT NULL,
  check_out      TEXT,
  note           TEXT,
  closed_by      TEXT
)`;

export const ATTENDANCE_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_open ON attendance(employee_id) WHERE check_out IS NULL`,
] as const;

/** DDL del módulo en orden de dependencias (employees → attendance). */
export const PERSONAL_DDL = [
  EMPLOYEES_DDL,
  ATTENDANCE_DDL,
  ...ATTENDANCE_INDEXES,
] as const;

/** Fila cruda de `employees` (docs/esquema-v2.md §1.2). */
export type EmployeeRow = {
  id: string;
  name: string;
  role: string;
  pin_hash: string;
  active: number;
  rate_cents_per_hour: number;
  hire_date: string | null;
  created_at: string;
  updated_at: string;
};

/** Fila cruda de `attendance`. */
export type AttendanceRow = {
  id: string;
  employee_id: string;
  employee_name: string;
  check_in: string;
  check_out: string | null;
  note: string | null;
  closed_by: string | null;
};
