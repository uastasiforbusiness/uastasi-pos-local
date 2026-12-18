/**
 * Repositorio privado del módulo Catálogo (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Usa la conexión
 * SQLite síncrona del llamador para participar de su transacción atómica.
 */

import { randomUUID } from "node:crypto";
import type { SqliteDb } from "../../db/sqlite";
import {
  CATALOGO_DDL,
  type CategoryRow,
  type ProductRow,
  type RecipeRow,
} from "./schema";

const CATEGORY_COLUMNS = "id, name, station, sort_order, active, updated_by, updated_at";
const PRODUCT_COLUMNS =
  "id, sku, name, category_id, sellable, ingredient, track_stock, station_override, price_cents, cost_cents, min_stock, emoji, active, updated_by, updated_at";
const RECIPE_COLUMNS = "id, product_id, ingredient_id, qty";

export type ProductFilter = {
  activeOnly?: boolean;
  categoryId?: string;
  sellable?: boolean;
  ingredient?: boolean;
};

export type RecipeLineRow = { ingredientId: string; qty: number };

export class CatalogoRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of CATALOGO_DDL) this.db.exec(statement);
  }

  /* ------------------------------------------------------------------ */
  /* Categorías                                                          */
  /* ------------------------------------------------------------------ */

  insertCategory(row: CategoryRow): void {
    this.db
      .prepare(`INSERT INTO categories (${CATEGORY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.name,
        row.station,
        row.sort_order,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  updateCategory(row: CategoryRow): void {
    this.db
      .prepare(
        `UPDATE categories SET
           name = ?, station = ?, sort_order = ?, active = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(row.name, row.station, row.sort_order, row.active, row.updated_by, row.updated_at, row.id);
  }

  getCategory(id: string): CategoryRow | undefined {
    return this.db
      .prepare(`SELECT ${CATEGORY_COLUMNS} FROM categories WHERE id = ?`)
      .get(id) as CategoryRow | undefined;
  }

  getCategoryByName(name: string): CategoryRow | undefined {
    return this.db
      .prepare(`SELECT ${CATEGORY_COLUMNS} FROM categories WHERE name = ?`)
      .get(name) as CategoryRow | undefined;
  }

  listCategories(options: { activeOnly?: boolean } = {}): CategoryRow[] {
    const where = options.activeOnly ? " WHERE active = 1" : "";
    return this.db
      .prepare(`SELECT ${CATEGORY_COLUMNS} FROM categories${where} ORDER BY sort_order, name`)
      .all() as CategoryRow[];
  }

  countActiveProducts(categoryId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM products WHERE category_id = ? AND active = 1")
      .get(categoryId) as { count: number };
    return row.count;
  }

  /* ------------------------------------------------------------------ */
  /* Productos                                                           */
  /* ------------------------------------------------------------------ */

  insertProduct(row: ProductRow): void {
    this.db
      .prepare(
        `INSERT INTO products (${PRODUCT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.sku,
        row.name,
        row.category_id,
        row.sellable,
        row.ingredient,
        row.track_stock,
        row.station_override,
        row.price_cents,
        row.cost_cents,
        row.min_stock,
        row.emoji,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  updateProduct(row: ProductRow): void {
    this.db
      .prepare(
        `UPDATE products SET
           sku = ?, name = ?, category_id = ?, sellable = ?, ingredient = ?, track_stock = ?,
           station_override = ?, price_cents = ?, cost_cents = ?, min_stock = ?, emoji = ?,
           active = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.sku,
        row.name,
        row.category_id,
        row.sellable,
        row.ingredient,
        row.track_stock,
        row.station_override,
        row.price_cents,
        row.cost_cents,
        row.min_stock,
        row.emoji,
        row.active,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  getProduct(id: string): ProductRow | undefined {
    return this.db
      .prepare(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = ?`)
      .get(id) as ProductRow | undefined;
  }

  getProductBySku(sku: string): ProductRow | undefined {
    return this.db
      .prepare(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE sku = ? COLLATE NOCASE`)
      .get(sku) as ProductRow | undefined;
  }

  listProducts(filter: ProductFilter = {}): ProductRow[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (filter.activeOnly) conditions.push("active = 1");
    if (filter.categoryId) {
      conditions.push("category_id = ?");
      params.push(filter.categoryId);
    }
    if (filter.sellable !== undefined) {
      conditions.push("sellable = ?");
      params.push(filter.sellable ? 1 : 0);
    }
    if (filter.ingredient !== undefined) {
      conditions.push("ingredient = ?");
      params.push(filter.ingredient ? 1 : 0);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT ${PRODUCT_COLUMNS} FROM products${where} ORDER BY name`)
      .all(...params) as ProductRow[];
  }

  /* ------------------------------------------------------------------ */
  /* Recetas                                                             */
  /* ------------------------------------------------------------------ */

  listRecipe(productId: string): RecipeRow[] {
    return this.db
      .prepare(`SELECT ${RECIPE_COLUMNS} FROM recipes WHERE product_id = ? ORDER BY ingredient_id`)
      .all(productId) as RecipeRow[];
  }

  replaceRecipe(productId: string, lines: RecipeLineRow[]): void {
    this.db.prepare("DELETE FROM recipes WHERE product_id = ?").run(productId);
    const insert = this.db.prepare(
      "INSERT INTO recipes (id, product_id, ingredient_id, qty) VALUES (?, ?, ?, ?)",
    );
    for (const line of lines) {
      insert.run(randomUUID(), productId, line.ingredientId, line.qty);
    }
  }
}
