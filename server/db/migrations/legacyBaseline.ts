/**
 * Siembra del esquema v2 desde el blob legacy en una instalación que acaba de
 * activarse (F2-11). Solo actúa sobre colecciones vacías y sólo cuando el blob
 * es la instalación sin activar (`setupCompleted: false`), para no poluir una
 * base v2 ya configurada con el demo legacy. Es idempotente y corre en la
 * misma transacción que la finalización del onboarding.
 */
import { randomUUID } from "node:crypto";
import { createAuditService } from "../../modules/auditoria/service";
import { getActiveProfile } from "../../modules/configuracion/service";
import type { SqliteDb } from "../sqlite";

export type SeedContext = {
  actorId: string;
  actorName: string;
  commandId?: string;
  updatedAt?: string;
};

export type SeedResult = {
  seeded: boolean;
  categories: number;
  products: number;
  zones: number;
  tables: number;
};

type LegacyProduct = {
  id: string;
  sku: string;
  name: string;
  type?: string;
  category: string;
  priceCents?: number;
  price?: number;
  costCents?: number;
  cost?: number;
  stock?: number;
  minStock?: number;
  station?: string;
  active?: boolean;
  emoji?: string;
  recipe?: Array<{ ingredientId: string; qty: number }>;
};

type LegacyTable = {
  id: string;
  name: string;
  zone: string;
  capacity?: number;
};

type LegacyBlob = {
  products: LegacyProduct[];
  tables: LegacyTable[];
  setupCompleted: boolean;
};

function readLegacyBlob(db: SqliteDb): LegacyBlob | null {
  const row = db.prepare("SELECT payload FROM pos_state WHERE id = 1").get() as
    | { payload?: string }
    | undefined;
  if (!row?.payload) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.payload);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const settings = (record.settings ?? {}) as Record<string, unknown>;
  return {
    products: Array.isArray(record.products) ? (record.products as LegacyProduct[]) : [],
    tables: Array.isArray(record.tables) ? (record.tables as LegacyTable[]) : [],
    setupCompleted: settings.setupCompleted === true,
  };
}

function count(db: SqliteDb, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

function toCents(value: number | undefined, fallback = 0): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : fallback;
}

function productPriceCents(product: LegacyProduct): number {
  if (typeof product.priceCents === "number") return toCents(product.priceCents);
  return toCents(Number(product.price ?? 0) * 100);
}

function productCostCents(product: LegacyProduct): number {
  if (typeof product.costCents === "number") return toCents(product.costCents);
  return toCents(Number(product.cost ?? 0) * 100);
}

function normalizeStation(value: string | undefined): "kitchen" | "bar" {
  return value === "bar" ? "bar" : "kitchen";
}

export function seedMissingLegacyBaseline(
  db: SqliteDb,
  context: SeedContext,
): SeedResult {
  const blob = readLegacyBlob(db);
  const now = context.updatedAt ?? new Date().toISOString();
  const actor = context.actorId;
  const empty: SeedResult = { seeded: false, categories: 0, products: 0, zones: 0, tables: 0 };
  if (!blob || blob.setupCompleted) return empty;

  const profile = getActiveProfile(db);
  const profileId = profile?.id ?? "restaurante";

  const categoryIdByName = new Map<string, string>();
  for (const row of db.prepare("SELECT id, name FROM categories").all() as Array<{ id: string; name: string }>) {
    categoryIdByName.set(String(row.name), String(row.id));
  }

  const stationById = new Map<string, "kitchen" | "bar">();
  for (const row of db.prepare("SELECT id, station FROM categories").all() as Array<{ id: string; station: string }>) {
    stationById.set(String(row.id), normalizeStation(row.station));
  }

  let categoriesCreated = 0;
  const ensureCategory = (name: string, station: "kitchen" | "bar"): string => {
    const existing = categoryIdByName.get(name);
    if (existing) return existing;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO categories (id, name, station, sort_order, active, updated_by, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    ).run(id, name, station, categoriesCreated, actor, now);
    categoryIdByName.set(name, id);
    stationById.set(id, station);
    categoriesCreated += 1;
    return id;
  };

  const categoriesEmpty = count(db, "categories") === 0;
  if (categoriesEmpty) {
    const seen = new Set<string>();
    for (const product of blob.products) {
      const name = String(product.category ?? "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      ensureCategory(name, normalizeStation(product.station));
    }
  }

  const productsEmpty = count(db, "products") === 0;
  let productsCreated = 0;
  if (productsEmpty) {
    const insertProduct = db.prepare(
      `INSERT INTO products
         (id, sku, name, category_id, sellable, ingredient, track_stock, station_override,
          price_cents, cost_cents, min_stock, emoji, active, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const product of blob.products) {
      const categoryName = String(product.category ?? "").trim();
      const categoryId = categoryName ? categoryIdByName.get(categoryName) : undefined;
      if (!categoryId) continue;
      const isIngredient = product.type === "ingredient";
      const isSellable = product.type === "sellable";
      const station = normalizeStation(product.station);
      const override = stationById.get(categoryId) === station ? null : station;
      insertProduct.run(
        product.id,
        product.sku,
        product.name,
        categoryId,
        isSellable ? 1 : 0,
        isIngredient ? 1 : 0,
        1,
        override,
        productPriceCents(product),
        productCostCents(product),
        Math.max(0, Math.round(Number(product.minStock ?? 0))),
        product.emoji || "🍽️",
        product.active === false ? 0 : 1,
        actor,
        now,
      );
      productsCreated += 1;
    }

    const insertRecipe = db.prepare(
      "INSERT INTO recipes (id, product_id, ingredient_id, qty) VALUES (?, ?, ?, ?)",
    );
    const insertedProductIds = new Set(
      Array.from(
        db.prepare("SELECT id FROM products").all() as Array<{ id: string }>,
      ).map(row => String(row.id)),
    );
    for (const product of blob.products) {
      if (product.type !== "sellable") continue;
      for (const line of product.recipe ?? []) {
        if (!line?.ingredientId || !insertedProductIds.has(line.ingredientId)) continue;
        insertRecipe.run(randomUUID(), product.id, line.ingredientId, Number(line.qty));
      }
    }

    const insertMovement = db.prepare(
      `INSERT INTO inventory_movements
         (id, product_id, product_name, type, qty, reason, resulting_stock, order_id, employee_id, created_at)
       VALUES (?, ?, ?, 'in', ?, 'Stock inicial', ?, NULL, ?, ?)`,
    );
    for (const product of blob.products) {
      if (!insertedProductIds.has(product.id)) continue;
      const stock = Math.max(0, Number(product.stock ?? 0));
      if (stock <= 0) continue;
      insertMovement.run(
        randomUUID(),
        product.id,
        product.name,
        stock,
        stock,
        actor,
        now,
      );
    }
  }

  const zoneIdByName = new Map<string, string>();
  for (const row of db.prepare("SELECT id, name FROM zones").all() as Array<{ id: string; name: string }>) {
    zoneIdByName.set(String(row.name), String(row.id));
  }
  const nextTableNumber = new Map<string, number>();
  for (const row of db.prepare("SELECT zone_id, number FROM tables").all() as Array<{ zone_id: string; number: number }>) {
    const key = String(row.zone_id);
    nextTableNumber.set(key, Math.max(nextTableNumber.get(key) ?? 0, Number(row.number)));
  }

  let zonesCreated = 0;
  const ensureZone = (name: string): string => {
    const existing = zoneIdByName.get(name);
    if (existing) return existing;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO zones (id, name, profile_id, layout_json, active, updated_by, updated_at)
       VALUES (?, ?, ?, NULL, 1, ?, ?)`,
    ).run(id, name, profileId, actor, now);
    zoneIdByName.set(name, id);
    zonesCreated += 1;
    return id;
  };

  const zonesEmpty = count(db, "zones") === 0;
  if (zonesEmpty) {
    const seen = new Set<string>();
    for (const table of blob.tables) {
      const name = String(table.zone ?? "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      ensureZone(name);
    }
  }

  let tablesCreated = 0;
  if (count(db, "tables") === 0) {
    const insertTable = db.prepare(
      `INSERT INTO tables
         (id, zone_id, number, name, capacity, position_x, position_y, active, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, ?)`,
    );
    for (const table of blob.tables) {
      const zoneName = String(table.zone ?? "").trim();
      const zoneId = zoneName ? zoneIdByName.get(zoneName) : undefined;
      if (!zoneId) continue;
      const number = nextTableNumber.get(zoneId) ?? 1;
      nextTableNumber.set(zoneId, number + 1);
      insertTable.run(
        table.id,
        zoneId,
        number,
        table.name,
        Math.max(1, Math.round(Number(table.capacity ?? 2))),
        actor,
        now,
      );
      tablesCreated += 1;
    }
  }

  const seeded = categoriesCreated + productsCreated + zonesCreated + tablesCreated > 0;
  if (seeded) {
    createAuditService(db, {
      actorId: context.actorId,
      actorName: context.actorName,
    }).record({
      module: "migration",
      entity: "pos_state",
      entityId: "1",
      action: "seed_legacy_baseline",
      detail: JSON.stringify({
        categories: categoriesCreated,
        products: productsCreated,
        zones: zonesCreated,
        tables: tablesCreated,
      }),
      commandId: context.commandId,
    });
  }

  return {
    seeded,
    categories: categoriesCreated,
    products: productsCreated,
    zones: zonesCreated,
    tables: tablesCreated,
  };
}