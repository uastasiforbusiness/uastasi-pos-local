/**
 * Esquema propiedad del módulo Mesas (RT-11).
 *
 * Tablas escritas por este módulo según docs/reglas.md §4.2 y DDL normativo de
 * docs/esquema-v2.md §1.4: `zones` y `tables`. El estado `free`/`occupied` no se
 * guarda: se deriva de Comandas (`v_table_status`, RN-MES-01).
 */

export const MODULE_TABLES = ["zones", "tables"] as const;

export const ZONES_TABLE = "zones";

export const ZONES_DDL = `
CREATE TABLE IF NOT EXISTS zones (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  profile_id   TEXT NOT NULL REFERENCES business_profile(id),
  layout_json  TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
)`;

export const TABLES_TABLE = "tables";

export const TABLES_DDL = `
CREATE TABLE IF NOT EXISTS tables (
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
)`;

/** DDL del módulo en orden de dependencias (zones → tables). */
export const MESAS_DDL = [ZONES_DDL, TABLES_DDL] as const;

/** Fila cruda de `zones` (docs/esquema-v2.md §1.4). */
export type ZoneRow = {
  id: string;
  name: string;
  profile_id: string;
  layout_json: string | null;
  sort_order: number;
  active: number;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `tables` (docs/esquema-v2.md §1.4). */
export type TableRow = {
  id: string;
  zone_id: string;
  number: string;
  name: string | null;
  capacity: number;
  position_x: number;
  position_y: number;
  active: number;
  updated_by: string;
  updated_at: string;
};
