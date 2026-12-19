/**
 * Repositorio privado del módulo Ventas y Pagos (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  VENTAS_DDL,
  type PaymentMethodRow,
  type SalePaymentRow,
  type SaleRow,
} from "./schema";

const SALE_COLUMNS =
  "id, code, shift_id, subtotal_cents, tax_cents, total_cents, cost_cents, service_fee_cents, payment_method, cash_assigned_cents, cash_tendered_cents, employee_id, created_at";
const PAYMENT_COLUMNS = "id, sale_id, method, amount_cents, label, created_at";
const METHOD_COLUMNS = "id, code, name, requires_change, opens_drawer, active, updated_by, updated_at";

export type SaleFilter = {
  from?: string;
  to?: string;
  shiftId?: string;
  limit?: number;
};

export class VentasRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of VENTAS_DDL) this.db.exec(statement);
  }

  insertSale(row: SaleRow): void {
    this.db
      .prepare(`INSERT INTO sales (${SALE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.code,
        row.shift_id,
        row.subtotal_cents,
        row.tax_cents,
        row.total_cents,
        row.cost_cents,
        row.service_fee_cents,
        row.payment_method,
        row.cash_assigned_cents,
        row.cash_tendered_cents,
        row.employee_id,
        row.created_at,
      );
  }

  getSale(id: string): SaleRow | undefined {
    return this.db.prepare(`SELECT ${SALE_COLUMNS} FROM sales WHERE id = ?`).get(id) as
      | SaleRow
      | undefined;
  }

  listSales(filter: SaleFilter = {}): SaleRow[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter.from) {
      conditions.push("created_at >= ?");
      params.push(filter.from);
    }
    if (filter.to) {
      conditions.push("created_at <= ?");
      params.push(filter.to);
    }
    if (filter.shiftId) {
      conditions.push("shift_id = ?");
      params.push(filter.shiftId);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    params.push(String(limit));
    return this.db
      .prepare(`SELECT ${SALE_COLUMNS} FROM sales${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as SaleRow[];
  }

  insertPayment(row: SalePaymentRow): void {
    this.db
      .prepare(`INSERT INTO sale_payments (${PAYMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.sale_id, row.method, row.amount_cents, row.label, row.created_at);
  }

  listPayments(saleId: string): SalePaymentRow[] {
    return this.db
      .prepare(`SELECT ${PAYMENT_COLUMNS} FROM sale_payments WHERE sale_id = ? ORDER BY created_at, rowid`)
      .all(saleId) as SalePaymentRow[];
  }

  /** Efectivo cobrado en el rango [from, to] sobre la hora de la venta (`RN-CAJ-03`). */
  cashBetween(fromIso: string, toIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(sp.amount_cents), 0) AS total_cents
         FROM sale_payments sp
         JOIN sales s ON s.id = sp.sale_id
         WHERE sp.method = 'cash' AND s.created_at >= ? AND s.created_at <= ?`,
      )
      .get(fromIso, toIso) as { total_cents: number };
    return row.total_cents;
  }

  listPaymentMethods(): PaymentMethodRow[] {
    return this.db
      .prepare(`SELECT ${METHOD_COLUMNS} FROM payment_methods ORDER BY code`)
      .all() as PaymentMethodRow[];
  }

  /** Siembra un método canónico solo si su código todavía no existe. */
  insertPaymentMethodIfMissing(row: PaymentMethodRow): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO payment_methods (${METHOD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.code,
        row.name,
        row.requires_change,
        row.opens_drawer,
        row.active,
        row.updated_by,
        row.updated_at,
      );
    return Number(result.changes) > 0;
  }

  upsertPaymentMethod(row: PaymentMethodRow): void {
    this.db
      .prepare(
        `INSERT INTO payment_methods (${METHOD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(code) DO UPDATE SET
           name = excluded.name,
           requires_change = excluded.requires_change,
           opens_drawer = excluded.opens_drawer,
           active = excluded.active,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        row.id,
        row.code,
        row.name,
        row.requires_change,
        row.opens_drawer,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  /** Incrementa y devuelve una secuencia (`sequences.name`). */
  nextSequence(name: "sale" | "event"): number {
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
