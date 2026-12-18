/**
 * Esquema propiedad del módulo Catálogo (RT-11).
 *
 * Tablas escritas por este módulo según docs/reglas.md §4.2 y DDL normativo de
 * docs/esquema-v2.md §1.3: `categories`, `products` y `recipes`.
 */

export const MODULE_TABLES = ["categories", "products", "recipes"] as const;

export const CATEGORIES_TABLE = "categories";

export const CATEGORIES_DDL = `
CREATE TABLE IF NOT EXISTS categories (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  station     TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (name)
)`;

export const PRODUCTS_TABLE = "products";

export const PRODUCTS_DDL = `
CREATE TABLE IF NOT EXISTS products (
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
)`;

export const PRODUCTS_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_products_sku ON products(sku COLLATE NOCASE)`,
  `CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id)`,
] as const;

export const RECIPES_TABLE = "recipes";

export const RECIPES_DDL = `
CREATE TABLE IF NOT EXISTS recipes (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products(id),
  ingredient_id  TEXT NOT NULL REFERENCES products(id),
  qty            REAL NOT NULL CHECK (qty > 0),
  UNIQUE (product_id, ingredient_id)
)`;

/** DDL del módulo en orden de dependencias (categories → products → recipes). */
export const CATALOGO_DDL = [
  CATEGORIES_DDL,
  PRODUCTS_DDL,
  ...PRODUCTS_INDEXES,
  RECIPES_DDL,
] as const;

/** Fila cruda de `categories` (docs/esquema-v2.md §1.3). */
export type CategoryRow = {
  id: string;
  name: string;
  station: string;
  sort_order: number;
  active: number;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `products` (docs/esquema-v2.md §1.3). */
export type ProductRow = {
  id: string;
  sku: string;
  name: string;
  category_id: string;
  sellable: number;
  ingredient: number;
  track_stock: number;
  station_override: string | null;
  price_cents: number;
  cost_cents: number;
  min_stock: number;
  emoji: string;
  active: number;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `recipes` (docs/esquema-v2.md §1.3). */
export type RecipeRow = {
  id: string;
  product_id: string;
  ingredient_id: string;
  qty: number;
};
