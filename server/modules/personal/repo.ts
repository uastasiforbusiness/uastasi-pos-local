/**
 * Repositorio privado del módulo Personal (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Usa la conexión
 * SQLite síncrona del llamador para participar de su transacción (`RN-DAT-07`).
 * `employees` es baja lógica (`RT-06`); `attendance` solo se cierra.
 */

import type { SqliteDb } from "../../db/sqlite";
import { PERSONAL_DDL, type AttendanceRow, type EmployeeRow } from "./schema";

const EMPLOYEE_COLUMNS =
  "id, name, role, pin_hash, active, rate_cents_per_hour, hire_date, created_at, updated_at";
const ATTENDANCE_COLUMNS =
  "id, employee_id, employee_name, check_in, check_out, note, closed_by";

export type AttendanceFilter = {
  employeeId?: string;
  openOnly?: boolean;
  from?: string;
  to?: string;
  limit?: number;
};

export class PersonalRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of PERSONAL_DDL) this.db.exec(statement);
  }

  /* ------------------------------------------------------------------ */
  /* Empleados                                                           */
  /* ------------------------------------------------------------------ */

  insertEmployee(row: EmployeeRow): void {
    this.db
      .prepare(`INSERT INTO employees (${EMPLOYEE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.name,
        row.role,
        row.pin_hash,
        row.active,
        row.rate_cents_per_hour,
        row.hire_date,
        row.created_at,
        row.updated_at,
      );
  }

  updateEmployee(row: EmployeeRow): void {
    this.db
      .prepare(
        `UPDATE employees SET name = ?, role = ?, active = ?, rate_cents_per_hour = ?,
           hire_date = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        row.name,
        row.role,
        row.active,
        row.rate_cents_per_hour,
        row.hire_date,
        row.updated_at,
        row.id,
      );
  }

  /** Espejo idempotente de empleado legado (store v1) hacia `employees` v2. */
  upsertEmployee(row: EmployeeRow): void {
    this.db
      .prepare(
        `INSERT INTO employees (${EMPLOYEE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           role = excluded.role,
           pin_hash = excluded.pin_hash,
           active = excluded.active,
           rate_cents_per_hour = excluded.rate_cents_per_hour,
           updated_at = excluded.updated_at`,
      )
      .run(
        row.id,
        row.name,
        row.role,
        row.pin_hash,
        row.active,
        row.rate_cents_per_hour,
        row.hire_date,
        row.created_at,
        row.updated_at,
      );
  }

  updateEmployeePin(id: string, pinHash: string, updatedAt: string): void {
    this.db
      .prepare("UPDATE employees SET pin_hash = ?, updated_at = ? WHERE id = ?")
      .run(pinHash, updatedAt, id);
  }

  getEmployee(id: string): EmployeeRow | undefined {
    return this.db
      .prepare(`SELECT ${EMPLOYEE_COLUMNS} FROM employees WHERE id = ?`)
      .get(id) as EmployeeRow | undefined;
  }

  listEmployees(options: { activeOnly?: boolean } = {}): EmployeeRow[] {
    const where = options.activeOnly ? " WHERE active = 1" : "";
    return this.db
      .prepare(`SELECT ${EMPLOYEE_COLUMNS} FROM employees${where} ORDER BY name, id`)
      .all() as EmployeeRow[];
  }

  /* ------------------------------------------------------------------ */
  /* Asistencia                                                          */
  /* ------------------------------------------------------------------ */

  insertAttendance(row: AttendanceRow): void {
    this.db
      .prepare(`INSERT INTO attendance (${ATTENDANCE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.employee_id,
        row.employee_name,
        row.check_in,
        row.check_out,
        row.note,
        row.closed_by,
      );
  }

  closeAttendance(id: string, checkOut: string, note: string | null, closedBy: string | null): void {
    this.db
      .prepare("UPDATE attendance SET check_out = ?, note = ?, closed_by = ? WHERE id = ?")
      .run(checkOut, note, closedBy, id);
  }

  updateAttendanceRow(row: AttendanceRow): void {
    this.db
      .prepare(
        "UPDATE attendance SET employee_name = ?, check_in = ?, check_out = ?, note = ?, closed_by = ? WHERE id = ?",
      )
      .run(
        row.employee_name,
        row.check_in,
        row.check_out,
        row.note,
        row.closed_by,
        row.id,
      );
  }

  getAttendance(id: string): AttendanceRow | undefined {
    return this.db
      .prepare(`SELECT ${ATTENDANCE_COLUMNS} FROM attendance WHERE id = ?`)
      .get(id) as AttendanceRow | undefined;
  }

  getOpenAttendance(employeeId: string): AttendanceRow | undefined {
    return this.db
      .prepare(
        `SELECT ${ATTENDANCE_COLUMNS} FROM attendance WHERE employee_id = ? AND check_out IS NULL`,
      )
      .get(employeeId) as AttendanceRow | undefined;
  }

  listOpenAttendance(): AttendanceRow[] {
    return this.db
      .prepare(
        `SELECT ${ATTENDANCE_COLUMNS} FROM attendance WHERE check_out IS NULL ORDER BY check_in, id`,
      )
      .all() as AttendanceRow[];
  }

  listAttendance(filter: AttendanceFilter = {}): AttendanceRow[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (filter.employeeId) {
      conditions.push("employee_id = ?");
      params.push(filter.employeeId);
    }
    if (filter.openOnly) conditions.push("check_out IS NULL");
    if (filter.from) {
      conditions.push("(check_out IS NULL OR check_out > ?)");
      params.push(filter.from);
    }
    if (filter.to) {
      conditions.push("check_in < ?");
      params.push(filter.to);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 500, 1000));
    params.push(limit);
    return this.db
      .prepare(
        `SELECT ${ATTENDANCE_COLUMNS} FROM attendance${where} ORDER BY check_in DESC, id DESC LIMIT ?`,
      )
      .all(...params) as AttendanceRow[];
  }

  /** Incrementa y devuelve una secuencia (`sequences.name`). */
  nextSequence(name: "event"): number {
    this.db
      .prepare("INSERT INTO sequences (name, value) VALUES (?, 0) ON CONFLICT(name) DO NOTHING")
      .run(name);
    this.db.prepare("UPDATE sequences SET value = value + 1 WHERE name = ?").run(name);
    const row = this.db.prepare("SELECT value FROM sequences WHERE name = ?").get(name) as {
      value: number;
    };
    return row.value;
  }
}
