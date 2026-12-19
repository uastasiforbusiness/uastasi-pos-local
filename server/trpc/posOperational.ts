/**
 * Proyección operativa del POS (F2-11): catálogo, stock, settings y topología
 * se leen de las tablas v2, la misma fuente que descuenta las ventas y donde
 * escribe Catálogo/Inventario. El snapshot legacy (`pos_state`) ya no se usa
 * para operar: quedaría obsoleto tras cualquier escritura v2.
 */
import * as catalogoService from "../modules/catalogo/service";
import * as configuracionService from "../modules/configuracion/service";
import * as inventarioService from "../modules/inventario/service";
import { listDeliveryZones } from "../modules/delivery/service";
import type { SqliteDb } from "../db/sqlite";

export type PosOperationalProduct = {
  id: string;
  sku: string;
  name: string;
  category: string;
  categoryId: string;
  priceCents: number;
  costCents: number;
  stock: number;
  minStock: number;
  station: "kitchen" | "bar";
  active: boolean;
  sellable: boolean;
  ingredient: boolean;
  trackStock: boolean;
  emoji: string;
};

export type PosOperational = {
  profileId: string;
  features: {
    tables: boolean;
    delivery: boolean;
    pickup: boolean;
    kitchenStation: boolean;
    barStation: boolean;
  };
  taxRatePct: number;
  deliveryFeeCents: number;
  products: PosOperationalProduct[];
};

const DEFAULT_TAX_RATE_PCT = 16;

export function buildPosOperational(db: SqliteDb): PosOperational {
  const profile = configuracionService.getActiveProfile(db);
  const profileId = profile?.id ?? "restaurante";
  const flags = configuracionService.resolveProfileFeatureFlags(db, profileId);
  const taxRatePct = Number(configuracionService.getSetting(db, "tax.iva_rate")?.value);
  const deliveryZone = listDeliveryZones(db, { activeOnly: true }).find(
    zone => zone.id === "dz-general",
  );
  const categories = catalogoService.listCategories(db, { activeOnly: true });
  const categoryById = new Map(categories.map(category => [category.id, category]));
  const stockByProduct = new Map(
    inventarioService.listStock(db).map(row => [row.productId, row.stock]),
  );

  const products = catalogoService.listSellableProducts(db).map(product => {
    const category = categoryById.get(product.categoryId);
    return {
      id: product.id,
      sku: product.sku,
      name: product.name,
      category: category?.name ?? "",
      categoryId: product.categoryId,
      priceCents: product.priceCents,
      costCents: product.costCents,
      stock: product.trackStock ? (stockByProduct.get(product.id) ?? 0) : 0,
      minStock: product.minStock,
      station: product.stationOverride ?? category?.station ?? "kitchen",
      active: product.active,
      sellable: product.sellable,
      ingredient: product.ingredient,
      trackStock: product.trackStock,
      emoji: product.emoji,
    };
  });

  return {
    profileId,
    features: {
      tables: flags["tables.enabled"] ?? false,
      delivery: flags["delivery.enabled"] ?? false,
      pickup: flags["pickup.enabled"] ?? false,
      kitchenStation: flags["kitchen.enabled"] ?? false,
      barStation: flags["bar.enabled"] ?? false,
    },
    taxRatePct: Number.isFinite(taxRatePct) ? taxRatePct : DEFAULT_TAX_RATE_PCT,
    deliveryFeeCents: deliveryZone?.feeCents ?? 0,
    products,
  };
}