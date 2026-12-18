/**
 * Esquema propiedad del módulo Comandas (RT-11).
 *
 * Tablas `orders` y `order_items` según docs/reglas.md §4.2 y DDL normativo de
 * docs/esquema-v2.md §1.6. Precio, costo e IVA se congelan por línea al crear
 * la comanda (`RN-DAT-02`).
 */

export const MODULE_TABLES = ["orders", "order_items"] as const;

export const ORDERS_TABLE = "orders";

export const ORDERS_DDL = `
CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,
  group_id        TEXT NOT NULL,
  origin          TEXT NOT NULL CHECK (origin IN ('direct', 'table', 'delivery', 'pickup')),
  station         TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'preparing', 'ready', 'delivered', 'cancelled')),
  status_seq      INTEGER NOT NULL DEFAULT 0,
  table_id        TEXT REFERENCES tables(id),
  table_name      TEXT,
  delivery_id     TEXT REFERENCES deliveries(id),
  customer_name   TEXT NOT NULL DEFAULT 'Mostrador',
  note            TEXT NOT NULL DEFAULT '',
  cancel_reason   TEXT,
  payment_status  TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid')),
  payment_method  TEXT CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed') OR payment_method IS NULL),
  sale_id         TEXT REFERENCES sales(id),
  paid_at         TEXT,
  created_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL REFERENCES employees(id),
  updated_at      TEXT NOT NULL
)`;

export const ORDERS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id, payment_status, status)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_delivery ON orders(delivery_id)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_group ON orders(group_id)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_station_status ON orders(station, status)`,
] as const;

export const ORDER_ITEMS_TABLE = "order_items";

export const ORDER_ITEMS_DDL = `
CREATE TABLE IF NOT EXISTS order_items (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL REFERENCES orders(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  category_id       TEXT NOT NULL REFERENCES categories(id),
  name              TEXT NOT NULL,
  qty               INTEGER NOT NULL CHECK (qty > 0),
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  unit_cost_cents   INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  tax_rate_pct      INTEGER NOT NULL CHECK (tax_rate_pct BETWEEN 0 AND 100),
  station           TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  note              TEXT,
  created_at        TEXT NOT NULL
)`;

export const ORDER_ITEMS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id)`,
] as const;

/** DDL del módulo en orden de dependencias (orders → order_items). */
export const COMANDAS_DDL = [
  ORDERS_DDL,
  ...ORDERS_INDEXES,
  ORDER_ITEMS_DDL,
  ...ORDER_ITEMS_INDEXES,
] as const;

/** Fila cruda de `orders` (docs/esquema-v2.md §1.6). */
export type OrderRow = {
  id: string;
  code: string;
  group_id: string;
  origin: string;
  station: string;
  status: string;
  status_seq: number;
  table_id: string | null;
  table_name: string | null;
  delivery_id: string | null;
  customer_name: string;
  note: string;
  cancel_reason: string | null;
  payment_status: string;
  payment_method: string | null;
  sale_id: string | null;
  paid_at: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
};

/** Fila cruda de `order_items`. */
export type OrderItemRow = {
  id: string;
  order_id: string;
  product_id: string;
  category_id: string;
  name: string;
  qty: number;
  unit_price_cents: number;
  unit_cost_cents: number;
  tax_rate_pct: number;
  station: string;
  note: string | null;
  created_at: string;
};
