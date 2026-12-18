/**
 * Repositorio privado del módulo Caja (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Recibe la conexión
 * SQLite del llamador para participar de su transacción (`RN-DAT-07`).
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  CAJA_DDL,
  type CashMovementRow,
  type ShiftRow,
} from "./schema";

const SHIFT_COLUMNS =
  "id, code, opened_by, opened_at, opening_float_cents, status, closed_at, counted_cash_cents, expected_cash_cents, difference_cents";
const MOVEMENT_COLUMNS = "id, shift_id, type, amount_cents, reason, employee_id, created_at";

export class CajaRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of CAJA_DDL) this.db.exec(statement);
  }

  insertShift(row: ShiftRow): void {
    this.db
      .prepare(`INSERT INTO shifts (${SHIFT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.code,
        row.opened_by,
        row.opened_at,
        row.opening_float_cents,
        row.status,
        row.closed_at,
        row.counted_cash_cents,
        row.expected_cash_cents,
        row.difference_cents,
      );
  }

  closeShift(row: {
    id: string;
    closed_at: string;
    counted_cash_cents: number;
    expected_cash_cents: number;
    difference_cents: number;
  }): void {
    this.db
      .prepare(
        `UPDATE shifts SET status = 'closed', closed_at = ?, counted_cash_cents = ?,
           expected_cash_cents = ?, difference_cents = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(
        row.closed_at,
        row.counted_cash_cents,
        row.expected_cash_cents,
        row.difference_cents,
        row.id,
      );
  }

  getShift(id: string): ShiftRow | undefined {
    return this.db.prepare(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE id = ?`).get(id) as
      | ShiftRow
      | undefined;
  }

  getOpenShift(): ShiftRow | undefined {
    return this.db
      .prepare(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE status = 'open'`)
      .get() as ShiftRow | undefined;
  }

  listShifts(limit = 100): ShiftRow[] {
    return this.db
      .prepare(`SELECT ${SHIFT_COLUMNS} FROM shifts ORDER BY opened_at DESC LIMIT ?`)
      .all(Math.max(1, Math.min(limit, 1000))) as ShiftRow[];
  }

  insertCashMovement(row: CashMovementRow): void {
    this.db
      .prepare(`INSERT INTO cash_movements (${MOVEMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.shift_id,
        row.type,
        row.amount_cents,
        row.reason,
        row.employee_id,
        row.created_at,
      );
  }

  listCashMovements(shiftId: string): CashMovementRow[] {
    return this.db
      .prepare(
        `SELECT ${MOVEMENT_COLUMNS} FROM cash_movements WHERE shift_id = ? ORDER BY created_at, rowid`,
      )
      .all(shiftId) as CashMovementRow[];
  }

  /** Incrementa y devuelve una secuencia (`sequences.name`). */
  nextSequence(name: "shift" | "event"): number {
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
