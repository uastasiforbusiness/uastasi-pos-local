import { afterEach, describe, expect, it } from "vitest";

import { toCents } from "../../../shared/money";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  createCategory,
  deactivateCategory,
  deactivateProduct,
  getProduct,
  getRecipe,
  listCategories,
  listIngredients,
  listSellableProducts,
  resolveProductStation,
  saveProduct,
  setRecipe,
  updateCategory,
  type CatalogoMutationContext,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CONTEXT: CatalogoMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Catálogo (F2-04)", () => {
  it("combina sellable+ingredient: aparece en el POS y como insumo, con precio 0 advertido", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Bebidas", station: "bar" }),
    );

    const result = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, {
        sku: "COMBO-1",
        name: "Café con leche",
        categoryId: category.id,
        sellable: true,
        ingredient: true,
        trackStock: false,
        priceCents: 0,
      }),
    );

    expect(result.warning).toBe("PRICE_ZERO");
    expect(result.product.sellable).toBe(true);
    expect(result.product.ingredient).toBe(true);
    expect(result.product.trackStock).toBe(false);
    expect(listSellableProducts(client.connection).map(product => product.sku)).toContain("COMBO-1");
    expect(listIngredients(client.connection).map(product => product.sku)).toContain("COMBO-1");
  });

  it("rechaza SKU duplicado sin importar mayúsculas con CONFLICT", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, { sku: "SKU-001", name: "Taco", categoryId: category.id }),
    );

    expect(() =>
      client.withTransaction(tx =>
        saveProduct(tx, CONTEXT, { sku: "sku-001", name: "Otro taco", categoryId: category.id }),
      ),
    ).toThrowError(/CONFLICT/);
  });

  it("solo acepta centavos enteros y convierte pesos con half-up en .005", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );

    expect(toCents(10.005)).toBe(1001);
    expect(toCents(0.005)).toBe(1);

    const product = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, {
        sku: "CENT-1",
        name: "Producto",
        categoryId: category.id,
        priceCents: toCents(10.005),
      }),
    ).product;
    expect(product.priceCents).toBe(1001);

    expect(() =>
      client.withTransaction(tx =>
        saveProduct(tx, CONTEXT, {
          sku: "CENT-2",
          name: "Producto inválido",
          categoryId: category.id,
          priceCents: 10.005,
        }),
      ),
    ).toThrowError(/INVALID_INPUT/);
  });

  it("guarda la receta agregando duplicados y exige insumos activos", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const burger = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, { sku: "BURGER", name: "Hamburguesa", categoryId: category.id }),
    ).product;
    const bun = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, {
        sku: "BUN",
        name: "Pan",
        categoryId: category.id,
        sellable: false,
        ingredient: true,
      }),
    ).product;

    const lines = client.withTransaction(tx =>
      setRecipe(tx, CONTEXT, {
        productId: burger.id,
        lines: [
          { ingredientId: bun.id, qty: 1 },
          { ingredientId: bun.id, qty: 2 },
        ],
      }),
    );
    expect(lines).toEqual([{ ingredientId: bun.id, qty: 3 }]);
    expect(getRecipe(client.connection, burger.id)).toEqual([{ ingredientId: bun.id, qty: 3 }]);

    expect(() =>
      client.withTransaction(tx =>
        setRecipe(tx, CONTEXT, {
          productId: burger.id,
          lines: [{ ingredientId: burger.id, qty: 1 }],
        }),
      ),
    ).toThrowError(/INVALID_INPUT/);
  });

  it("station_override gana a la estación de la categoría y persiste trackStock", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const product = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, {
        sku: "BAR-1",
        name: "Cóctel",
        categoryId: category.id,
        stationOverride: "bar",
        trackStock: false,
      }),
    ).product;

    expect(product.trackStock).toBe(false);
    expect(resolveProductStation(client.connection, product.id)).toBe("bar");
    expect(getProduct(client.connection, product.id)?.stationOverride).toBe("bar");
  });

  it("no desactiva una categoría con productos activos (CATEGORY_HAS_ACTIVE_PRODUCTS)", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const product = client.withTransaction(tx =>
      saveProduct(tx, CONTEXT, { sku: "P-1", name: "Platillo", categoryId: category.id }),
    ).product;

    expect(() =>
      client.withTransaction(tx => deactivateCategory(tx, CONTEXT, category.id)),
    ).toThrowError(/CATEGORY_HAS_ACTIVE_PRODUCTS/);

    const deactivated = client.withTransaction(tx => {
      deactivateProduct(tx, CONTEXT, product.id);
      return deactivateCategory(tx, CONTEXT, category.id);
    });
    expect(deactivated.active).toBe(false);
    expect(listCategories(client.connection, { activeOnly: true })).toEqual([]);
  });

  it("exige que el producto sea vendible, insumo o ambos", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CONTEXT, { name: "Cocina", station: "kitchen" }),
    );

    expect(() =>
      client.withTransaction(tx =>
        saveProduct(tx, CONTEXT, {
          sku: "NADA-1",
          name: "Sin flags",
          categoryId: category.id,
          sellable: false,
          ingredient: false,
        }),
      ),
    ).toThrowError(/INVALID_INPUT/);
  });
});
