/**
 * Repositorio privado del módulo Comandas (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  COMANDAS_DDL,
  type OrderItemRow,
  type OrderRow,
} from "./schema";

const ORDER_COLUMNS =
  "id, code, group_id, origin, station, status, status_seq, table_id, table_name, delivery_id, customer_name, note, cancel_reason, payment_status, payment_method, sale_id, paid_at, created_at, created_by, updated_at";
const ITEM_COLUMNS =
  "id, order_id, product_id, category_id, name, qty, unit_price_cents, unit_cost_cents, tax_rate_pct, station, note, created_at";

export type OrderFilter = {
  station?: string;
  status?: string;
  tableId?: string;
  deliveryId?: string;
  groupId?: string;
  paymentStatus?: string;
  openOnly?: boolean;
  limit?: number;
};

export class ComandasRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of COMANDAS_DDL) this.db.exec(statement);
  }

  insertOrder(row: OrderRow): void {
    this.db
      .prepare(
        `INSERT INTO orders (${ORDER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.code,
        row.group_id,
        row.origin,
        row.station,
        row.status,
        row.status_seq,
        row.table_id,
        row.table_name,
        row.delivery_id,
        row.customer_name,
        row.note,
        row.cancel_reason,
        row.payment_status,
        row.payment_method,
        row.sale_id,
        row.paid_at,
        row.created_at,
        row.created_by,
        row.updated_at,
      );
  }

  insertOrderItem(row: OrderItemRow): void {
    this.db
      .prepare(`INSERT INTO order_items (${ITEM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.order_id,
        row.product_id,
        row.category_id,
        row.name,
        row.qty,
        row.unit_price_cents,
        row.unit_cost_cents,
        row.tax_rate_pct,
        row.station,
        row.note,
        row.created_at,
      );
  }

  getOrder(id: string): OrderRow | undefined {
    return this.db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`).get(id) as
      | OrderRow
      | undefined;
  }

  listOrderItems(orderId: string): OrderItemRow[] {
    return this.db
      .prepare(`SELECT ${ITEM_COLUMNS} FROM order_items WHERE order_id = ? ORDER BY created_at, rowid`)
      .all(orderId) as OrderItemRow[];
  }

  listOrders(filter: OrderFilter = {}): OrderRow[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter.station) {
      conditions.push("station = ?");
      params.push(filter.station);
    }
    if (filter.status) {
      conditions.push("status = ?");
      params.push(filter.status);
    }
    if (filter.tableId) {
      conditions.push("table_id = ?");
      params.push(filter.tableId);
    }
    if (filter.deliveryId) {
      conditions.push("delivery_id = ?");
      params.push(filter.deliveryId);
    }
    if (filter.groupId) {
      conditions.push("group_id = ?");
      params.push(filter.groupId);
    }
    if (filter.paymentStatus) {
      conditions.push("payment_status = ?");
      params.push(filter.paymentStatus);
    }
    if (filter.openOnly) {
      conditions.push("payment_status = 'unpaid' AND status <> 'cancelled'");
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 200, 1000));
    params.push(String(limit));
    return this.db
      .prepare(`SELECT ${ORDER_COLUMNS} FROM orders${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as OrderRow[];
  }

  updateStatus(id: string, status: string, statusSeq: number, cancelReason: string | null, updatedAt: string): void {
    this.db
      .prepare(
        "UPDATE orders SET status = ?, status_seq = ?, cancel_reason = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, statusSeq, cancelReason, updatedAt, id);
  }

  markPaid(id: string, saleId: string, paymentMethod: string, paidAt: string, updatedAt: string): void {
    this.db
      .prepare(
        `UPDATE orders SET payment_status = 'paid', sale_id = ?, payment_method = ?, paid_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(saleId, paymentMethod, paidAt, updatedAt, id);
  }

  moveToTable(id: string, tableId: string, tableName: string | null, updatedAt: string): void {
    this.db
      .prepare("UPDATE orders SET table_id = ?, table_name = ?, updated_at = ? WHERE id = ?")
      .run(tableId, tableName, updatedAt, id);
  }

  countOpenOrders(): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM orders WHERE payment_status = 'unpaid' AND status <> 'cancelled'",
      )
      .get() as { count: number };
    return row.count;
  }

  listOrderIdsBySale(saleId: string): string[] {
    const rows = this.db
      .prepare("SELECT id FROM orders WHERE sale_id = ? ORDER BY created_at, rowid")
      .all(saleId) as Array<{ id: string }>;
    return rows.map(row => row.id);
  }

  /** Incrementa y devuelve una secuencia (`sequences.name`). */
  nextSequence(name: "order" | "event"): number {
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
