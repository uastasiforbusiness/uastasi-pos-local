/**
 * Repositorio privado del módulo Inventario (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. El stock se lee de
 * la proyección `v_product_stock` (derivada del ledger, RN-DAT-03); el ledger
 * es append-only: este repo inserta y consulta, nunca actualiza ni borra.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  INVENTARIO_DDL,
  INVENTORY_MOVEMENTS_COLUMNS,
  type InventoryMovementRow,
} from "./schema";

export type MovementFilter = {
  productId?: string;
  orderId?: string;
  type?: string;
  limit?: number;
};

export type StockRow = { productId: string; stock: number };

export class InventarioRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of INVENTARIO_DDL) this.db.exec(statement);
  }

  /** Stock actual derivado del ledger (`v_product_stock`). */
  getStock(productId: string): number {
    const row = this.db
      .prepare("SELECT stock FROM v_product_stock WHERE product_id = ?")
      .get(productId) as { stock: number } | undefined;
    return row?.stock ?? 0;
  }

  listStock(): StockRow[] {
    return this.db
      .prepare("SELECT product_id AS productId, stock FROM v_product_stock ORDER BY product_id")
      .all() as StockRow[];
  }

  insertMovement(row: InventoryMovementRow): void {
    this.db
      .prepare(
        `INSERT INTO inventory_movements (${INVENTORY_MOVEMENTS_COLUMNS.join(", ")})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.product_id,
        row.product_name,
        row.type,
        row.qty,
        row.reason,
        row.resulting_stock,
        row.order_id,
        row.employee_id,
        row.created_at,
      );
  }

  listMovements(filter: MovementFilter = {}): InventoryMovementRow[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (filter.productId) {
      conditions.push("product_id = ?");
      params.push(filter.productId);
    }
    if (filter.orderId) {
      conditions.push("order_id = ?");
      params.push(filter.orderId);
    }
    if (filter.type) {
      conditions.push("type = ?");
      params.push(filter.type);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    params.push(limit);
    return this.db
      .prepare(
        `SELECT ${INVENTORY_MOVEMENTS_COLUMNS.join(", ")} FROM inventory_movements${where}
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as InventoryMovementRow[];
  }

  /** Movimientos del ledger de una orden, en orden de creación ascendente. */
  listOrderMovements(orderId: string, type?: string): InventoryMovementRow[] {
    const typeClause = type ? " AND type = ?" : "";
    const params: Array<string | number> = type ? [orderId, type] : [orderId];
    return this.db
      .prepare(
        `SELECT ${INVENTORY_MOVEMENTS_COLUMNS.join(", ")} FROM inventory_movements
         WHERE order_id = ?${typeClause} ORDER BY created_at, rowid`,
      )
      .all(...params) as InventoryMovementRow[];
  }

  /** Siguiente `seq` global del outbox (`sequences(name='event')`). */
  nextEventSeq(): number {
    this.db
      .prepare("INSERT INTO sequences (name, value) VALUES ('event', 0) ON CONFLICT(name) DO NOTHING")
      .run();
    this.db.prepare("UPDATE sequences SET value = value + 1 WHERE name = 'event'").run();
    const row = this.db.prepare("SELECT value FROM sequences WHERE name = 'event'").get() as {
      value: number;
    };
    return row.value;
  }
}
