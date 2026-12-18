/**
 * DDL normativo del esquema v2 (`docs/esquema-v2.md` §1).
 *
 * Este archivo concentra el DDL de las tablas que todavía no tienen su
 * definición en el módulo dueño y la idempotencia de plataforma. El runner
 * `server/db/migrations/index.ts` lo compone con el DDL de Configuración,
 * Auditoría e Impresión. Todas las sentencias usan `IF NOT EXISTS` para ser
 * idempotentes y respetan el orden de dependencias de llaves foráneas.
 *
 * Dinero: `*_cents` INTEGER. Cantidades de inventario: REAL (peso/volumen).
 * Timestamps: TEXT ISO-8601 UTC. Booleanos: INTEGER 0/1 con CHECK.
 */

import type { SqliteDb } from "./sqlite";

/* -------------------------------------------------------------------------- */
/* Idempotencia de plataforma (`RT-05`, `RN-DAT-04`)                           */
/* -------------------------------------------------------------------------- */

export const PROCESSED_COMMANDS_TABLE = "processed_commands";

export const PROCESSED_COMMANDS_DDL = `
CREATE TABLE IF NOT EXISTS processed_commands (
  command_id   TEXT PRIMARY KEY,
  module       TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
)`;

export const PROCESSED_COMMANDS_COLUMNS = [
  "command_id",
  "module",
  "result_json",
  "created_at",
] as const;

/* -------------------------------------------------------------------------- */
/* Tablas v2 restantes                                                         */
/* -------------------------------------------------------------------------- */

export const V2_TABLE_DDL = [
  // Personal y acceso (`docs/esquema-v2.md` §1.2).
  `CREATE TABLE IF NOT EXISTS employees (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'waiter', 'kitchen', 'courier')),
    pin_hash              TEXT NOT NULL,
    active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    rate_cents_per_hour   INTEGER NOT NULL DEFAULT 0 CHECK (rate_cents_per_hour >= 0),
    hire_date             TEXT,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash      TEXT PRIMARY KEY,
    employee_id     TEXT NOT NULL REFERENCES employees(id),
    device_id       TEXT,
    idle_minutes    INTEGER NOT NULL CHECK (idle_minutes BETWEEN 5 AND 15),
    created_at      TEXT NOT NULL,
    last_seen_at    TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    revoked_at      TEXT,
    revoked_reason  TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS attendance (
    id             TEXT PRIMARY KEY,
    employee_id    TEXT NOT NULL REFERENCES employees(id),
    employee_name  TEXT NOT NULL,
    check_in       TEXT NOT NULL,
    check_out      TEXT,
    note           TEXT,
    closed_by      TEXT
  )`,

  // Catálogo e inventario (`docs/esquema-v2.md` §1.3).
  `CREATE TABLE IF NOT EXISTS categories (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    station     TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    UNIQUE (name)
  )`,

  `CREATE TABLE IF NOT EXISTS products (
    id                TEXT PRIMARY KEY,
    sku               TEXT NOT NULL,
    name              TEXT NOT NULL,
    category_id       TEXT NOT NULL REFERENCES categories(id),
    sellable          INTEGER NOT NULL DEFAULT 1 CHECK (sellable IN (0, 1)),
    ingredient        INTEGER NOT NULL DEFAULT 0 CHECK (ingredient IN (0, 1)),
    track_stock       INTEGER NOT NULL DEFAULT 1 CHECK (track_stock IN (0, 1)),
    station_override  TEXT CHECK (station_override IN ('kitchen', 'bar') OR station_override IS NULL),
    price_cents       INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
    cost_cents        INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
    min_stock         INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
    emoji             TEXT NOT NULL DEFAULT '🍽️',
    active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    CHECK (sellable = 1 OR ingredient = 1)
  )`,

  `CREATE TABLE IF NOT EXISTS recipes (
    id             TEXT PRIMARY KEY,
    product_id     TEXT NOT NULL REFERENCES products(id),
    ingredient_id  TEXT NOT NULL REFERENCES products(id),
    qty            REAL NOT NULL CHECK (qty > 0),
    UNIQUE (product_id, ingredient_id)
  )`,

  // Mesas (`docs/esquema-v2.md` §1.4).
  `CREATE TABLE IF NOT EXISTS zones (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    profile_id   TEXT NOT NULL REFERENCES business_profile(id),
    layout_json  TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS tables (
    id          TEXT PRIMARY KEY,
    zone_id     TEXT NOT NULL REFERENCES zones(id),
    number      TEXT NOT NULL,
    name        TEXT,
    capacity    INTEGER NOT NULL CHECK (capacity > 0),
    position_x  INTEGER NOT NULL DEFAULT 0,
    position_y  INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    UNIQUE (zone_id, number)
  )`,

  // Delivery y ventas (`docs/esquema-v2.md` §1.5).
  `CREATE TABLE IF NOT EXISTS delivery_zones (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    fee_cents         INTEGER NOT NULL CHECK (fee_cents >= 0),
    promised_minutes  INTEGER NOT NULL DEFAULT 30 CHECK (promised_minutes > 0),
    active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS payment_methods (
    id               TEXT PRIMARY KEY,
    code             TEXT NOT NULL UNIQUE CHECK (code IN ('cash', 'card', 'transfer', 'mixed')),
    name             TEXT NOT NULL,
    requires_change  INTEGER NOT NULL DEFAULT 0 CHECK (requires_change IN (0, 1)),
    opens_drawer     INTEGER NOT NULL DEFAULT 0 CHECK (opens_drawer IN (0, 1)),
    active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    updated_by       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS shifts (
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
  )`,

  `CREATE TABLE IF NOT EXISTS sales (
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
  )`,

  `CREATE TABLE IF NOT EXISTS sale_payments (
    id            TEXT PRIMARY KEY,
    sale_id       TEXT NOT NULL REFERENCES sales(id),
    method        TEXT NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
    amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
    label         TEXT,
    created_at    TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS deliveries (
    id              TEXT PRIMARY KEY,
    code            TEXT NOT NULL UNIQUE,
    type            TEXT NOT NULL CHECK (type IN ('delivery', 'pickup')),
    customer_name   TEXT NOT NULL,
    phone           TEXT NOT NULL DEFAULT 'Sin teléfono',
    address         TEXT NOT NULL DEFAULT 'Retiro en local',
    zone_id         TEXT REFERENCES delivery_zones(id),
    status          TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'preparing', 'ready', 'on_route', 'delivered', 'cancelled')),
    courier_id      TEXT REFERENCES employees(id),
    fee_cents       INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    promised_at     TEXT,
    payment_status  TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid')),
    payment_method  TEXT CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed') OR payment_method IS NULL),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  )`,

  // Comandas (`docs/esquema-v2.md` §1.6).
  `CREATE TABLE IF NOT EXISTS orders (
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
  )`,

  `CREATE TABLE IF NOT EXISTS order_items (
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
  )`,

  // Inventario y caja (`docs/esquema-v2.md` §1.3 y §1.7).
  `CREATE TABLE IF NOT EXISTS inventory_movements (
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
  )`,

  `CREATE TABLE IF NOT EXISTS cash_movements (
    id            TEXT PRIMARY KEY,
    shift_id      TEXT NOT NULL REFERENCES shifts(id),
    type          TEXT NOT NULL CHECK (type IN ('in', 'out')),
    amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
    reason        TEXT NOT NULL,
    employee_id   TEXT NOT NULL REFERENCES employees(id),
    created_at    TEXT NOT NULL
  )`,

  // Plataforma, outbox y KDS (`docs/esquema-v2.md` §1.8).
  `CREATE TABLE IF NOT EXISTS event_outbox (
    id            TEXT PRIMARY KEY,
    event_id      TEXT NOT NULL UNIQUE,
    seq           INTEGER NOT NULL UNIQUE,
    event_type    TEXT NOT NULL,
    payload_json  TEXT NOT NULL,
    command_id    TEXT,
    created_at    TEXT NOT NULL,
    delivered_at  TEXT,
    attempts      INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS kds_acks (
    screen_id   TEXT PRIMARY KEY,
    last_seq    INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS sequences (
    name   TEXT PRIMARY KEY CHECK (name IN ('order', 'delivery', 'sale', 'shift', 'event')),
    value  INTEGER NOT NULL DEFAULT 0
  )`,
] as const;

export const V2_INDEX_DDL = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_products_sku ON products(sku COLLATE NOCASE)`,
  `CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id)`,
  `CREATE INDEX IF NOT EXISTS idx_inventory_product ON inventory_movements(product_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_inventory_order ON inventory_movements(order_id)`,
  `CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries(status)`,
  `CREATE INDEX IF NOT EXISTS idx_deliveries_courier ON deliveries(courier_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_open ON shifts(status) WHERE status = 'open'`,
  `CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sale_payments_sale ON sale_payments(sale_id)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id, payment_status, status)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_delivery ON orders(delivery_id)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_group ON orders(group_id)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_station_status ON orders(station, status)`,
  `CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cash_movements_shift ON cash_movements(shift_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_employee ON sessions(employee_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_open ON attendance(employee_id) WHERE check_out IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_pending ON event_outbox(delivered_at, created_at)`,
] as const;

export const V2_VIEW_DDL = [
  // Stock actual derivado del ledger (`RN-DAT-03`).
  `CREATE VIEW IF NOT EXISTS v_product_stock AS
   SELECT p.id AS product_id,
          COALESCE((
            SELECT im.resulting_stock
            FROM inventory_movements im
            WHERE im.product_id = p.id
            ORDER BY im.created_at DESC, im.rowid DESC
            LIMIT 1
          ), 0) AS stock
   FROM products p`,

  // Estado de mesa derivado de comandas abiertas (`RN-MES-01`, `ESP-CFG-12`).
  `CREATE VIEW IF NOT EXISTS v_table_status AS
   SELECT t.id AS table_id,
          CASE WHEN EXISTS (
            SELECT 1 FROM orders o
            WHERE o.table_id = t.id
              AND o.payment_status = 'unpaid'
              AND o.status <> 'cancelled'
          ) THEN 'occupied' ELSE 'free' END AS status
   FROM tables t`,
] as const;

/** Agrega una columna a una tabla existente si aún no existe (migración aditiva idempotente). */
function ensureColumn(db: SqliteDb, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some(entry => entry.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** Aplica el DDL de tablas, índices y vistas v2 restantes (idempotente). */
export function applyV2Schema(db: SqliteDb): void {
  for (const statement of V2_TABLE_DDL) db.exec(statement);
  for (const statement of V2_INDEX_DDL) db.exec(statement);
  for (const statement of V2_VIEW_DDL) db.exec(statement);
  // F2-17: efectivo entregado vs asignado en ventas (columnas aditivas para bases existentes).
  ensureColumn(db, "sales", "cash_assigned_cents", "INTEGER CHECK (cash_assigned_cents IS NULL OR cash_assigned_cents >= 0)");
  ensureColumn(db, "sales", "cash_tendered_cents", "INTEGER CHECK (cash_tendered_cents IS NULL OR cash_tendered_cents >= 0)");
  // F3-01: motivo de revocación de sesión (idle/logout/backup_restore).
  ensureColumn(db, "sessions", "revoked_reason", "TEXT");
  // F4-01: orden de zonas en la vista de operación y configuración.
  ensureColumn(db, "zones", "sort_order", "INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0)");
}
