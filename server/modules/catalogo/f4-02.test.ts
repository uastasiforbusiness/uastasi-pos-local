import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { formatMoney, toCents } from "../../../shared/money";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import * as comandasService from "../comandas/service";
import * as configuracionService from "../configuracion/service";
import * as inventarioService from "../inventario/service";
import { appRouter } from "../../routers";
import * as catalogoService from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const WAITER = { id: "emp-wait", name: "Mesero", role: "waiter" as const };

const clients: PosDbClient[] = [];
let orderCounter = 0;

function createClient(options: { noPrinterMode?: boolean } = {}): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  const insertEmployee = client.connection.prepare(
    `INSERT INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, ?, 'scrypt2:seed:hash', 1, 0, ?, ?)`,
  );
  for (const actor of [ADMIN, CASHIER, WAITER]) {
    insertEmployee.run(actor.id, actor.name, actor.role, TS, TS);
  }
  configuracionService.initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: TS,
  });
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify(TS));
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.no_printer_mode'")
    .run(JSON.stringify(options.noPrinterMode ?? true));
  clients.push(client);
  return client;
}

function callerFor(client: PosDbClient, actor: typeof ADMIN | typeof CASHIER | typeof WAITER) {
  return appRouter.createCaller({ db: client, actor });
}

function addPrinter(client: PosDbClient, station: "kitchen" | "bar"): string {
  const printer = client.withTransaction(tx =>
    configuracionService.createPrinter(tx, {
      actorId: ADMIN.id,
      actorName: ADMIN.name,
      updatedAt: TS,
      id: `printer-${station}`,
      name: `Impresora ${station}`,
      ipAddress: station === "kitchen" ? "192.168.1.50" : "192.168.1.51",
      station,
      codepage: "PC858",
    }),
  );
  client.withTransaction(tx =>
    configuracionService.setPrinterRoute(tx, {
      actorId: ADMIN.id,
      actorName: ADMIN.name,
      updatedAt: TS,
      station,
      categoryId: null,
      printerId: printer.id,
      priority: 0,
    }),
  );
  return printer.id;
}

function createOrder(
  client: PosDbClient,
  items: Array<{ productId: string; qty: number }>,
): comandasService.CreateOrderResult {
  orderCounter += 1;
  return client.withTransaction(tx =>
    comandasService.createOrder(
      tx,
      {
        actorId: ADMIN.id,
        actorName: ADMIN.name,
        // Posterior a los ajustes de stock del router para que v_product_stock tome el consumo.
        updatedAt: "2026-12-19T12:00:00.000Z",
        commandId: `cmd-f4-02-order-${orderCounter}`,
        deviceId: "device-f4-02",
      },
      { origin: "direct", items },
    ),
  );
}

async function seedCategory(client: PosDbClient, name = "Cocina", station: "kitchen" | "bar" = "kitchen") {
  const admin = callerFor(client, ADMIN);
  return admin.catalog.categories.create({
    commandId: `cmd-cat-${name}-${Math.random()}`,
    name,
    station,
    sortOrder: 0,
  });
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("F4-02 Catálogo UI y validaciones", () => {
  it("crea categoría con estación, orden y edición; el producto hereda la estación en POS", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await admin.catalog.categories.create({
      commandId: "f402-cat-1",
      name: "Bebidas",
      station: "bar",
      sortOrder: 2,
    });
    expect(category).toMatchObject({ name: "Bebidas", station: "bar", sortOrder: 2, active: true });

    const updated = await admin.catalog.categories.update({
      commandId: "f402-cat-2",
      id: category.id,
      name: "Barra fría",
      sortOrder: 1,
      active: true,
    });
    expect(updated).toMatchObject({ name: "Barra fría", station: "bar", sortOrder: 1 });

    const product = await admin.catalog.products.create({
      commandId: "f402-prod-cat",
      sku: "REF-1",
      name: "Refresco",
      categoryId: category.id,
      priceCents: toCents(25),
      costCents: toCents(10),
      sellable: true,
      ingredient: false,
      trackStock: false,
    });
    expect(catalogoService.listSellableProducts(client.connection).map(item => item.id)).toContain(
      product.id,
    );
    expect(catalogoService.resolveProductStation(client.connection, product.id)).toBe("bar");
    expect(await admin.catalog.categories.list({ activeOnly: true })).toEqual([
      expect.objectContaining({ id: category.id, station: "bar", active: true }),
    ]);
  });

  it("crea producto sellable que aparece en POS y no como insumo", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const product = await admin.catalog.products.create({
      commandId: "f402-sellable",
      sku: "TACO-1",
      name: "Taco de pastor",
      categoryId: category.id,
      sellable: true,
      ingredient: false,
      trackStock: false,
      priceCents: 2500,
      costCents: 900,
    });
    expect(catalogoService.listSellableProducts(client.connection).map(item => item.sku)).toContain(
      "TACO-1",
    );
    expect(catalogoService.listIngredients(client.connection).map(item => item.sku)).not.toContain(
      "TACO-1",
    );
    expect(product).toMatchObject({ sellable: true, ingredient: false });
  });

  it("crea producto ingredient que aparece como insumo y NO en POS", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    await admin.catalog.products.create({
      commandId: "f402-ingredient",
      sku: "ING-1",
      name: "Pan brioche",
      categoryId: category.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
      priceCents: 0,
      costCents: 450,
    });
    expect(catalogoService.listIngredients(client.connection).map(item => item.sku)).toContain(
      "ING-1",
    );
    expect(catalogoService.listSellableProducts(client.connection).map(item => item.sku)).not.toContain(
      "ING-1",
    );
  });

  it("producto combinado sellable+ingredient aparece en POS y descuenta insumos al venderse (P-22)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client, "Bebidas", "bar");
    const bread = await admin.catalog.products.create({
      commandId: "f402-combo-bread",
      sku: "BUN-1",
      name: "Pan",
      categoryId: category.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
      costCents: 450,
    });
    const combo = await admin.catalog.products.create({
      commandId: "f402-combo",
      sku: "COMBO-1",
      name: "Café con pan",
      categoryId: category.id,
      sellable: true,
      ingredient: true,
      trackStock: false,
      priceCents: 0,
      costCents: 0,
    });
    await admin.catalog.products.adjustStock({
      commandId: "f402-combo-stock",
      productId: bread.id,
      delta: 10,
      reason: "Entrada inicial",
    });
    await admin.catalog.recipes.set({
      commandId: "f402-combo-recipe",
      productId: combo.id,
      items: [{ ingredientId: bread.id, qty: 1.5 }],
    });

    expect(catalogoService.listSellableProducts(client.connection).map(item => item.sku)).toContain(
      "COMBO-1",
    );
    expect(catalogoService.listIngredients(client.connection).map(item => item.sku)).toContain(
      "COMBO-1",
    );
    const result = createOrder(client, [{ productId: combo.id, qty: 1 }]);
    expect(result.orderIds).toHaveLength(1);
    expect(inventarioService.getStock(client.connection, bread.id)).toBe(8.5);
  });

  it("trackStock=false no bloquea la orden aunque el stock derivado sea 0 (P-22)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const product = await admin.catalog.products.create({
      commandId: "f402-notrack",
      sku: "NO-TRACK",
      name: "Servicio libre",
      categoryId: category.id,
      sellable: true,
      trackStock: false,
      priceCents: 1000,
    });
    expect(inventarioService.getStock(client.connection, product.id)).toBe(0);
    const result = createOrder(client, [{ productId: product.id, qty: 2 }]);
    expect(result.orderIds).toHaveLength(1);
  });

  it("trackStock=true con stock 0 bloquea la orden con OUT_OF_STOCK claro", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const product = await admin.catalog.products.create({
      commandId: "f402-track",
      sku: "TRACK-0",
      name: "Producto sin stock",
      categoryId: category.id,
      sellable: true,
      trackStock: true,
      priceCents: 1500,
    });
    expect(() => createOrder(client, [{ productId: product.id, qty: 1 }])).toThrowError(
      /OUT_OF_STOCK/,
    );
    expect(comandasService.listOrders(client.connection)).toHaveLength(0);
  });

  it("precio 0 se permite con advertencia PRICE_ZERO y se puede vender", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const categoryService = catalogoService.getCategory(client.connection, category.id)!;
    const result = client.withTransaction(tx =>
      catalogoService.saveProduct(
        tx,
        { actorId: ADMIN.id, actorName: ADMIN.name, updatedAt: TS, commandId: "f402-free-service" },
        {
          sku: "FREE-1",
          name: "Cortesía",
          categoryId: categoryService.id,
          sellable: true,
          trackStock: false,
          priceCents: 0,
        },
      ),
    );
    expect(result.warning).toBe("PRICE_ZERO");
    expect(result.product.priceCents).toBe(0);
    expect(formatMoney(result.product.priceCents)).toBe("$0.00");
    const order = createOrder(client, [{ productId: result.product.id, qty: 1 }]);
    expect(order.orderIds).toHaveLength(1);
  });

  it("SKU duplicado devuelve CONFLICT con mensaje claro de servidor", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    await admin.catalog.products.create({
      commandId: "f402-sku-1",
      sku: "SKU-001",
      name: "Taco",
      categoryId: category.id,
      sellable: true,
      ingredient: true,
      trackStock: false,
      priceCents: 1000,
    });
    await expect(
      admin.catalog.products.create({
        commandId: "f402-sku-2",
        sku: "sku-001",
        name: "Otro taco",
        categoryId: category.id,
        sellable: true,
        ingredient: false,
        trackStock: false,
        priceCents: 1000,
      }),
    ).rejects.toMatchObject({
      cause: { code: "CONFLICT", message: expect.stringMatching(/SKU/i) },
    });
  });

  it("estación activa sin impresora bloquea guardar producto (P-23) y el bypass Solo KDS lo permite", async () => {
    const client = createClient({ noPrinterMode: false });
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    await expect(
      admin.catalog.products.create({
        commandId: "f402-p23-block",
        sku: "P23-1",
        name: "Producto cocina",
        categoryId: category.id,
        sellable: true,
        trackStock: false,
        priceCents: 1200,
      }),
    ).rejects.toMatchObject({ cause: { code: "MISSING_PRINTER" } });

    client.connection
      .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.no_printer_mode'")
      .run(JSON.stringify(true));
    const saved = await admin.catalog.products.create({
      commandId: "f402-p23-bypass",
      sku: "P23-2",
      name: "Producto cocina",
      categoryId: category.id,
      sellable: true,
      trackStock: false,
      priceCents: 1200,
    });
    expect(saved.sku).toBe("P23-2");
  });

  it("stationOverride se respeta en la comanda y en la impresora (print_jobs, F1)", async () => {
    const client = createClient({ noPrinterMode: false });
    addPrinter(client, "kitchen");
    const barPrinterId = addPrinter(client, "bar");
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client, "Cocina", "kitchen");
    const product = await admin.catalog.products.create({
      commandId: "f402-override",
      sku: "OVR-1",
      name: "Tiramisú",
      categoryId: category.id,
      sellable: true,
      ingredient: false,
      trackStock: false,
      stationOverride: "bar",
      priceCents: 4500,
    });
    const result = createOrder(client, [{ productId: product.id, qty: 1 }]);
    const order = comandasService.getOrder(client.connection, result.orderIds[0]!)!;
    expect(order.station).toBe("bar");
    const jobs = client.connection
      .prepare("SELECT printer_id, document_type FROM print_jobs WHERE document_id = ?")
      .all(order.id) as Array<{ printer_id: string; document_type: string }>;
    expect(jobs).toEqual([{ printer_id: barPrinterId, document_type: "order_delta" }]);
  });

  it("receta descuenta stock de insumos al vender y rechaza insumos inactivos", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const bun = await admin.catalog.products.create({
      commandId: "f402-rec-bun",
      sku: "BUN-2",
      name: "Pan artesanal",
      categoryId: category.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
      costCents: 500,
    });
    const burger = await admin.catalog.products.create({
      commandId: "f402-rec-burger",
      sku: "BURGER-2",
      name: "Hamburguesa",
      categoryId: category.id,
      sellable: true,
      ingredient: false,
      trackStock: false,
      priceCents: 8000,
    });
    await admin.catalog.products.adjustStock({
      commandId: "f402-rec-stock",
      productId: bun.id,
      delta: 10,
      reason: "Entrada",
    });
    await admin.catalog.recipes.set({
      commandId: "f402-rec-set",
      productId: burger.id,
      items: [{ ingredientId: bun.id, qty: 2 }],
    });
    expect(await admin.catalog.recipes.get({ productId: burger.id })).toEqual([
      { ingredientId: bun.id, qty: 2 },
    ]);
    createOrder(client, [{ productId: burger.id, qty: 1 }]);
    expect(inventarioService.getStock(client.connection, bun.id)).toBe(8);

    await admin.catalog.products.deactivate({
      commandId: "f402-rec-off",
      id: bun.id,
    });
    await expect(
      admin.catalog.recipes.set({
        commandId: "f402-rec-inactive",
        productId: burger.id,
        items: [{ ingredientId: bun.id, qty: 2 }],
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
  });

  it("stock de Catálogo es solo lectura desde v_product_stock y el ajuste vive en Inventario", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const ingredient = await admin.catalog.products.create({
      commandId: "f402-stock-product",
      sku: "STK-1",
      name: "Insumo stock",
      categoryId: category.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
      costCents: 100,
    });
    await admin.catalog.products.adjustStock({
      commandId: "f402-stock-adjust",
      productId: ingredient.id,
      delta: 12,
      reason: "Compra",
    });
    const stock = await admin.catalog.products.stockList();
    expect(stock).toEqual([{ productId: ingredient.id, stock: 12 }]);

    const catalogDir = fileURLToPath(new URL("../../../client/src/pages/Catalog/", import.meta.url));
    const files = ["index.tsx", "CategoriesPanel.tsx", "ProductsPanel.tsx", "RecipesPanel.tsx", "StockPanel.tsx"];
    const sources = files.map(file => readFileSync(`${catalogDir}${file}`, "utf8"));
    const allCatalogSource = sources.join("\n");
    expect(allCatalogSource).not.toContain("adjustStock");
    expect(allCatalogSource).toContain("onOpenInventory");
    expect(sources[4]).toContain("catalog.products.stockList");
    expect(sources[2]).toContain("Producto gratuito");
    expect(sources[2]).toContain("comandas abiertas");
    expect(sources[0]).toContain("RecipesPanel");
    expect(sources[0]).toContain("StockPanel");
  });

  it("rol cajero recibe FORBIDDEN al crear producto y solo puede leer catálogo", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const cashier = callerFor(client, CASHIER);
    await expect(cashier.catalog.categories.list({})).resolves.toEqual([
      expect.objectContaining({ id: category.id }),
    ]);
    await expect(
      cashier.catalog.products.create({
        commandId: "f402-cashier-forbidden",
        sku: "NO-PERM",
        name: "No permitido",
        categoryId: category.id,
        sellable: true,
        trackStock: false,
        priceCents: 1000,
      }),
    ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
    const adminCaller = admin;
    await expect(
      adminCaller.catalog.products.create({
        commandId: "f402-admin-allowed",
        sku: "YES-PERM",
        name: "Permitido",
        categoryId: category.id,
        sellable: true,
        trackStock: false,
        priceCents: 1000,
      }),
    ).resolves.toMatchObject({ sku: "YES-PERM" });
  });

  it("precio 27000 centavos se presenta $270.00 y costo 12000 como $120.00", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    const product = await admin.catalog.products.create({
      commandId: "f402-money",
      sku: "MONEY-1",
      name: "Platillo",
      categoryId: category.id,
      sellable: true,
      trackStock: false,
      priceCents: 27000,
      costCents: 12000,
    });
    expect(product.priceCents).toBe(27000);
    expect(product.costCents).toBe(12000);
    expect(formatMoney(product.priceCents)).toBe("$270.00");
    expect(formatMoney(product.costCents)).toBe("$120.00");
  });

  it("desactivar categoría con productos activos se protege también desde update (CATEGORY_HAS_ACTIVE_PRODUCTS)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const category = await seedCategory(client);
    await admin.catalog.products.create({
      commandId: "f402-cat-active-product",
      sku: "CAT-ACT",
      name: "Activo",
      categoryId: category.id,
      sellable: true,
      trackStock: false,
      priceCents: 1000,
    });
    await expect(
      admin.catalog.categories.update({
        commandId: "f402-cat-disable-blocked",
        id: category.id,
        active: false,
      }),
    ).rejects.toMatchObject({ cause: { code: "CATEGORY_HAS_ACTIVE_PRODUCTS" } });
  });
});
