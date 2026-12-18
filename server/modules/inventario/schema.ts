/**
 * Esquema propiedad del módulo Inventario (RT-11).
 *
 * Tabla `inventory_movements` (ledger aditivo append-only) según
 * docs/reglas.md §4.2 y DDL normativo de docs/esquema-v2.md §1.3. El stock no
 * se guarda: se deriva de la última fila del ledger (`v_product_stock`, RN-DAT-03).
 */

export const MODULE_TABLES = ["inventory_movements"] as const;

export const INVENTORY_MOVEMENTS_TABLE = "inventory_movements";

export const INVENTORY_MOVEMENTS_DDL = `
CREATE TABLE IF NOT EXISTS inventory_movements (
  id               TEXT PRIMARY KEY,
  product_id       TEXT NOT NULL REFERENCES products(id),
  product_name     TEXT NOT NULL,
  type             TEXT NOT NULL CHECK (type IN ('in', 'out', 'sale', 'adjustment')),
  qty              REAL NOT NULL CHECK (qty <> 0),
  reason           TEXT NOT NULL,
  resulting_stock  REAL NOT NULL,
  order_id         TEXT REFERENCES orders(id),
  employee_id      TEXT NOT NULL,
  created_at       TEXT NOT NULL
)`;

export const INVENTORY_MOVEMENTS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_inventory_product ON inventory_movements(product_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_inventory_order ON inventory_movements(order_id)`,
] as const;

export const INVENTARIO_DDL = [INVENTORY_MOVEMENTS_DDL, ...INVENTORY_MOVEMENTS_INDEXES] as const;

export const INVENTORY_MOVEMENTS_COLUMNS = [
  "id",
  "product_id",
  "product_name",
  "type",
  "qty",
  "reason",
  "resulting_stock",
  "order_id",
  "employee_id",
  "created_at",
] as const;

/** Fila cruda de `inventory_movements` (docs/esquema-v2.md §1.3). */
export type InventoryMovementRow = {
  id: string;
  product_id: string;
  product_name: string;
  type: string;
  qty: number;
  reason: string;
  resulting_stock: number;
  order_id: string | null;
  employee_id: string;
  created_at: string;
};
