/**
 * Módulo Catálogo — API pública (RT-12).
 *
 * Dueño único de `categories`, `products` y `recipes` (RT-11). Define qué se
 * vende: flags combinables `sellable`/`ingredient`, `trackStock`,
 * `stationOverride`, precio/costo en centavos enteros y recetas. No escribe
 * stock: eso es Inventario (`docs/reglas.md` §4.2, RN-CAT-03).
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import { STATIONS, type Product, type Station } from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { CatalogoRepo, type ProductFilter } from "./repo";
import type { CategoryRow, ProductRow } from "./schema";

export type CatalogoErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CATEGORY_HAS_ACTIVE_PRODUCTS";

export class CatalogoError extends Error {
  constructor(
    readonly code: CatalogoErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "CatalogoError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type CatalogoMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type Category = {
  id: string;
  name: string;
  station: Station;
  sortOrder: number;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type SaveProductInput = {
  id?: string;
  sku: string;
  name: string;
  categoryId: string;
  sellable?: boolean;
  ingredient?: boolean;
  trackStock?: boolean;
  stationOverride?: Station | null;
  priceCents?: number;
  costCents?: number;
  minStock?: number;
  emoji?: string;
  active?: boolean;
};

export type SaveProductWarning = "PRICE_ZERO";

export type SaveProductResult = {
  product: Product;
  warning: SaveProductWarning | null;
};

export type SaveCategoryInput = {
  id?: string;
  name: string;
  station: Station;
  sortOrder?: number;
  active?: boolean;
};

export type SetRecipeInput = {
  productId: string;
  lines: Array<{ ingredientId: string; qty: number }>;
};

export type RecipeLine = { ingredientId: string; qty: number };

export type RecipeEntry = RecipeLine & { ingredient: Product };

function nowOf(context: CatalogoMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function parseStation(value: string): Station {
  if (!(STATIONS as readonly string[]).includes(value)) {
    throw new CatalogoError("INVALID_INPUT", `Estación desconocida: ${value}`);
  }
  return value as Station;
}

function requireText(value: string | undefined, field: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new CatalogoError("INVALID_INPUT", `${field} es obligatorio.`);
  return trimmed;
}

/**Importe en centavos: entero seguro y nunca negativo (RT-04). */
function requireCents(value: number | undefined, field: string, fallback: number): number {
  const cents = value ?? fallback;
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new CatalogoError(
      "INVALID_INPUT",
      `${field} debe ser un entero de centavos mayor o igual a cero.`,
    );
  }
  return cents;
}

function requireNonNegativeInteger(value: number | undefined, field: string, fallback: number): number {
  const integer = value ?? fallback;
  if (!Number.isInteger(integer) || integer < 0) {
    throw new CatalogoError("INVALID_INPUT", `${field} debe ser un entero mayor o igual a cero.`);
  }
  return integer;
}

export function toCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    station: parseStation(row.station),
    sortOrder: row.sort_order,
    active: row.active === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    categoryId: row.category_id,
    sellable: row.sellable === 1,
    ingredient: row.ingredient === 1,
    trackStock: row.track_stock === 1,
    stationOverride: row.station_override === null ? null : parseStation(row.station_override),
    priceCents: row.price_cents,
    costCents: row.cost_cents,
    minStock: row.min_stock,
    emoji: row.emoji,
    active: row.active === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function auditFor(tx: PosTransaction, context: CatalogoMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

/* -------------------------------------------------------------------------- */
/* Categorías                                                                 */
/* -------------------------------------------------------------------------- */

export function createCategory(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  input: SaveCategoryInput,
): Category {
  const repo = new CatalogoRepo(tx.connection);
  const name = requireText(input.name, "El nombre de la categoría");
  if (repo.getCategoryByName(name)) {
    throw new CatalogoError("CONFLICT", `Ya existe la categoría ${name}.`);
  }
  const row: CategoryRow = {
    id: randomUUID(),
    name,
    station: parseStation(input.station),
    sort_order: requireNonNegativeInteger(input.sortOrder, "El orden", 0),
    active: input.active === false ? 0 : 1,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.insertCategory(row);
  auditFor(tx, context).record({
    module: "catalogo",
    entity: "category",
    entityId: row.id,
    action: "create",
    newValue: { name: row.name, station: row.station, sort_order: row.sort_order },
    commandId: context.commandId,
  });
  return toCategory(row);
}

export function updateCategory(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  input: SaveCategoryInput & { id: string },
): Category {
  const repo = new CatalogoRepo(tx.connection);
  const current = repo.getCategory(input.id);
  if (!current) throw new CatalogoError("NOT_FOUND", `No existe la categoría ${input.id}.`);

  const name = input.name === undefined ? current.name : requireText(input.name, "El nombre de la categoría");
  const duplicate = repo.getCategoryByName(name);
  if (duplicate && duplicate.id !== current.id) {
    throw new CatalogoError("CONFLICT", `Ya existe la categoría ${name}.`);
  }
  const row: CategoryRow = {
    ...current,
    name,
    station: input.station === undefined ? current.station : parseStation(input.station),
    sort_order:
      input.sortOrder === undefined
        ? current.sort_order
        : requireNonNegativeInteger(input.sortOrder, "El orden", current.sort_order),
    active: input.active === undefined ? current.active : input.active ? 1 : 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateCategory(row);
  auditFor(tx, context).record({
    module: "catalogo",
    entity: "category",
    entityId: row.id,
    action: "update",
    previousValue: {
      name: current.name,
      station: current.station,
      sort_order: current.sort_order,
      active: current.active,
    },
    newValue: { name: row.name, station: row.station, sort_order: row.sort_order, active: row.active },
    commandId: context.commandId,
  });
  return toCategory(row);
}

export function deactivateCategory(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  categoryId: string,
): Category {
  const repo = new CatalogoRepo(tx.connection);
  const current = repo.getCategory(categoryId);
  if (!current) throw new CatalogoError("NOT_FOUND", `No existe la categoría ${categoryId}.`);
  if (current.active === 1 && repo.countActiveProducts(categoryId) > 0) {
    throw new CatalogoError(
      "CATEGORY_HAS_ACTIVE_PRODUCTS",
      `La categoría ${current.name} tiene productos activos.`,
    );
  }
  if (current.active === 0) return toCategory(current);
  const row: CategoryRow = {
    ...current,
    active: 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateCategory(row);
  auditFor(tx, context).record({
    module: "catalogo",
    entity: "category",
    entityId: row.id,
    action: "deactivate",
    previousValue: { active: true },
    newValue: { active: false },
    commandId: context.commandId,
  });
  return toCategory(row);
}

export function listCategories(db: SqliteDb, options: { activeOnly?: boolean } = {}): Category[] {
  return new CatalogoRepo(db).listCategories(options).map(toCategory);
}

export function getCategory(db: SqliteDb, categoryId: string): Category | null {
  const row = new CatalogoRepo(db).getCategory(categoryId);
  return row ? toCategory(row) : null;
}

/* -------------------------------------------------------------------------- */
/* Productos                                                                  */
/* -------------------------------------------------------------------------- */

export function saveProduct(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  input: SaveProductInput,
): SaveProductResult {
  const repo = new CatalogoRepo(tx.connection);
  const sku = requireText(input.sku, "El SKU");
  const name = requireText(input.name, "El nombre del producto");
  const category = repo.getCategory(requireText(input.categoryId, "La categoría"));
  if (!category) throw new CatalogoError("NOT_FOUND", `No existe la categoría ${input.categoryId}.`);

  const current = input.id ? repo.getProduct(input.id) : undefined;
  if (input.id && !current) throw new CatalogoError("NOT_FOUND", `No existe el producto ${input.id}.`);

  const sellable = input.sellable ?? (current ? current.sellable === 1 : true);
  const ingredient = input.ingredient ?? (current ? current.ingredient === 1 : false);
  if (!sellable && !ingredient) {
    throw new CatalogoError(
      "INVALID_INPUT",
      "El producto debe ser vendible, insumo o ambos (sellable/ingredient).",
    );
  }

  const duplicate = repo.getProductBySku(sku);
  if (duplicate && duplicate.id !== current?.id) {
    throw new CatalogoError("CONFLICT", `El SKU ${sku} ya está en uso.`);
  }

  const priceCents = requireCents(input.priceCents, "El precio", current?.price_cents ?? 0);
  const row: ProductRow = {
    id: current?.id ?? randomUUID(),
    sku,
    name,
    category_id: category.id,
    sellable: sellable ? 1 : 0,
    ingredient: ingredient ? 1 : 0,
    track_stock: (input.trackStock ?? (current ? current.track_stock === 1 : true)) ? 1 : 0,
    station_override:
      input.stationOverride === undefined
        ? (current?.station_override ?? null)
        : input.stationOverride === null
          ? null
          : parseStation(input.stationOverride),
    price_cents: priceCents,
    cost_cents: requireCents(input.costCents, "El costo", current?.cost_cents ?? 0),
    min_stock: requireNonNegativeInteger(input.minStock, "El stock mínimo", current?.min_stock ?? 0),
    emoji: input.emoji?.trim() || current?.emoji || "🍽️",
    active: (input.active ?? (current ? current.active === 1 : true)) ? 1 : 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };

  if (current) {
    repo.updateProduct(row);
  } else {
    repo.insertProduct(row);
  }

  auditFor(tx, context).record({
    module: "catalogo",
    entity: "product",
    entityId: row.id,
    action: current ? "update" : "create",
    previousValue: current
      ? {
          sku: current.sku,
          name: current.name,
          category_id: current.category_id,
          sellable: current.sellable,
          ingredient: current.ingredient,
          track_stock: current.track_stock,
          price_cents: current.price_cents,
          cost_cents: current.cost_cents,
          active: current.active,
        }
      : null,
    newValue: {
      sku: row.sku,
      name: row.name,
      category_id: row.category_id,
      sellable: row.sellable,
      ingredient: row.ingredient,
      track_stock: row.track_stock,
      price_cents: row.price_cents,
      cost_cents: row.cost_cents,
      active: row.active,
    },
    commandId: context.commandId,
  });

  return {
    product: toProduct(row),
    warning: priceCents === 0 ? "PRICE_ZERO" : null,
  };
}

export function listProducts(db: SqliteDb, filter: ProductFilter = {}): Product[] {
  return new CatalogoRepo(db).listProducts(filter).map(toProduct);
}

/** Catálogo del POS: solo productos activos y vendibles (`RN-CAT-01`). */
export function listSellableProducts(db: SqliteDb): Product[] {
  return listProducts(db, { activeOnly: true, sellable: true });
}

/** Insumos activos disponibles para recetas. */
export function listIngredients(db: SqliteDb): Product[] {
  return listProducts(db, { activeOnly: true, ingredient: true });
}

export function getProduct(db: SqliteDb, productId: string): Product | null {
  const row = new CatalogoRepo(db).getProduct(productId);
  return row ? toProduct(row) : null;
}

export function getProductBySku(db: SqliteDb, sku: string): Product | null {
  const row = new CatalogoRepo(db).getProductBySku(sku.trim());
  return row ? toProduct(row) : null;
}

export function deactivateProduct(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  productId: string,
): Product {
  const repo = new CatalogoRepo(tx.connection);
  const current = repo.getProduct(productId);
  if (!current) throw new CatalogoError("NOT_FOUND", `No existe el producto ${productId}.`);
  if (current.active === 0) return toProduct(current);
  const row: ProductRow = {
    ...current,
    active: 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateProduct(row);
  auditFor(tx, context).record({
    module: "catalogo",
    entity: "product",
    entityId: row.id,
    action: "deactivate",
    previousValue: { active: true },
    newValue: { active: false },
    commandId: context.commandId,
  });
  return toProduct(row);
}

/** Estación efectiva: `station_override` gana a la estación de la categoría (`RN-CAT-02`). */
export function resolveProductStation(db: SqliteDb, productId: string): Station {
  const repo = new CatalogoRepo(db);
  const product = repo.getProduct(productId);
  if (!product) throw new CatalogoError("NOT_FOUND", `No existe el producto ${productId}.`);
  if (product.station_override) return parseStation(product.station_override);
  const category = repo.getCategory(product.category_id);
  if (!category) {
    throw new CatalogoError("NOT_FOUND", `El producto ${productId} no tiene categoría válida.`);
  }
  return parseStation(category.station);
}

/* -------------------------------------------------------------------------- */
/* Recetas                                                                    */
/* -------------------------------------------------------------------------- */

export function setRecipe(
  tx: PosTransaction,
  context: CatalogoMutationContext,
  input: SetRecipeInput,
): RecipeLine[] {
  const repo = new CatalogoRepo(tx.connection);
  const product = repo.getProduct(input.productId);
  if (!product) throw new CatalogoError("NOT_FOUND", `No existe el producto ${input.productId}.`);
  if (product.sellable !== 1) {
    throw new CatalogoError("INVALID_INPUT", "Solo un producto vendible puede tener receta.");
  }

  const totals = new Map<string, number>();
  for (const line of input.lines) {
    if (!line.ingredientId) {
      throw new CatalogoError("INVALID_INPUT", "Cada línea de receta requiere un insumo.");
    }
    if (!Number.isFinite(line.qty) || line.qty <= 0) {
      throw new CatalogoError("INVALID_INPUT", "La cantidad de cada insumo debe ser mayor a cero.");
    }
    if (line.ingredientId === product.id) {
      throw new CatalogoError("INVALID_INPUT", "Un producto no puede ser insumo de su propia receta.");
    }
    totals.set(line.ingredientId, (totals.get(line.ingredientId) ?? 0) + line.qty);
  }

  for (const [ingredientId, qty] of Array.from(totals.entries())) {
    const ingredient = repo.getProduct(ingredientId);
    if (!ingredient || ingredient.active !== 1 || ingredient.ingredient !== 1) {
      throw new CatalogoError(
        "INVALID_INPUT",
        `La receta solo puede usar insumos activos: ${ingredientId}.`,
      );
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new CatalogoError("INVALID_INPUT", "La cantidad de cada insumo debe ser mayor a cero.");
    }
  }

  const previous = repo.listRecipe(product.id).map(row => ({
    ingredientId: row.ingredient_id,
    qty: row.qty,
  }));
  const lines: RecipeLine[] = Array.from(totals.entries()).map(([ingredientId, qty]) => ({
    ingredientId,
    qty,
  }));
  repo.replaceRecipe(product.id, lines);
  auditFor(tx, context).record({
    module: "catalogo",
    entity: "recipe",
    entityId: product.id,
    action: "update",
    previousValue: previous,
    newValue: lines,
    commandId: context.commandId,
  });
  return lines;
}

export function getRecipe(db: SqliteDb, productId: string): RecipeLine[] {
  return new CatalogoRepo(db)
    .listRecipe(productId)
    .map(row => ({ ingredientId: row.ingredient_id, qty: row.qty }));
}

/** Receta con los datos completos de cada insumo (impresión / UI). */
export function getRecipeEntries(db: SqliteDb, productId: string): RecipeEntry[] {
  const repo = new CatalogoRepo(db);
  const entries: RecipeEntry[] = [];
  for (const line of repo.listRecipe(productId)) {
    const ingredient = repo.getProduct(line.ingredient_id);
    if (ingredient) {
      entries.push({
        ingredientId: line.ingredient_id,
        qty: line.qty,
        ingredient: toProduct(ingredient),
      });
    }
  }
  return entries;
}
