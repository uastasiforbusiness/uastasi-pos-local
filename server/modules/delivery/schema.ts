/**
 * Esquema propiedad del módulo Delivery (RT-11).
 *
 * Tablas `delivery_zones` y `deliveries` según docs/reglas.md §4.2 y DDL
 * normativo de docs/esquema-v2.md §1.5. Fees y montos en centavos (RT-04).
 */

export const MODULE_TABLES = ["deliveries", "delivery_zones"] as const;

export const DELIVERY_ZONES_TABLE = "delivery_zones";

export const DELIVERY_ZONES_DDL = `
CREATE TABLE IF NOT EXISTS delivery_zones (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  fee_cents         INTEGER NOT NULL CHECK (fee_cents >= 0),
  promised_minutes  INTEGER NOT NULL DEFAULT 30 CHECK (promised_minutes > 0),
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
)`;

export const DELIVERIES_TABLE = "deliveries";

export const DELIVERIES_DDL = `
CREATE TABLE IF NOT EXISTS deliveries (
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
)`;

export const DELIVERIES_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries(status)`,
  `CREATE INDEX IF NOT EXISTS idx_deliveries_courier ON deliveries(courier_id)`,
] as const;

/** DDL del módulo en orden de dependencias (zonas → pedidos). */
export const DELIVERY_DDL = [
  DELIVERY_ZONES_DDL,
  DELIVERIES_DDL,
  ...DELIVERIES_INDEXES,
] as const;

/** Fila cruda de `delivery_zones` (docs/esquema-v2.md §1.5). */
export type DeliveryZoneRow = {
  id: string;
  name: string;
  fee_cents: number;
  promised_minutes: number;
  active: number;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `deliveries`. */
export type DeliveryRow = {
  id: string;
  code: string;
  type: string;
  customer_name: string;
  phone: string;
  address: string;
  zone_id: string | null;
  status: string;
  courier_id: string | null;
  fee_cents: number;
  promised_at: string | null;
  payment_status: string;
  payment_method: string | null;
  created_at: string;
  updated_at: string;
};
