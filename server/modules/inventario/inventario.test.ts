import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  createCategory,
  saveProduct,
  setRecipe,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { InventarioEventEmitter, type InventarioEvent } from "./events";
import {
  adjustInventory,
  consumeOrderStock,
  getStock,
  listMovements,
  restoreOrderStock,
  type InventarioMutationContext,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CATALOG_CONTEXT: CatalogoMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
};
const CONTEXT: InventarioMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-1",
  deviceId: "device-1",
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

function setupCategory(client: PosDbClient): string {
  return client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
  ).id;
}

function createProduct(
  client: PosDbClient,
  categoryId: string,
  input: {
    sku: string;
    name?: string;
    sellable?: boolean;
    ingredient?: boolean;
    trackStock?: boolean;
    minStock?: number;
    priceCents?: number;
  },
) {
  return client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      name: input.name ?? input.sku,
      categoryId,
      sellable: input.sellable ?? true,
      ingredient: input.ingredient ?? false,
      trackStock: input.trackStock ?? true,
      minStock: input.minStock ?? 0,
      priceCents: input.priceCents ?? 0,
      ...input,
    }),
  ).product;
}

function seedOrder(client: PosDbClient, id = "ord-1"): string {
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  client.connection
    .prepare(
      `INSERT INTO orders (id, code, group_id, origin, station, created_at, created_by, updated_at)
       VALUES (?, ?, ?, 'direct', 'kitchen', ?, 'emp-admin', ?)`,
    )
    .run(id, `ORD-${id}`, `grp-${id}`, TS, TS);
  return id;
}

describe("módulo Inventario (F2-04)", () => {
  it("ajustes positivo y negativo escriben el ledger con resulting_stock", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const bun = createProduct(client, categoryId, {
      sku: "BUN",
      sellable: false,
      ingredient: true,
    });

    client.withTransaction(tx =>
      adjustInventory(tx, CONTEXT, { productId: bun.id, qty: 10, reason: "Entrada inicial" }),
    );
    const result = client.withTransaction(tx =>
      adjustInventory(tx, CONTEXT, { productId: bun.id, qty: -3, reason: "Merma" }),
    );

    expect(result.stock).toBe(7);
    expect(result.movement.resultingStock).toBe(7);
    expect(result.movement.type).toBe("out");
    expect(getStock(client.connection, bun.id)).toBe(7);
    const movements = listMovements(client.connection, { productId: bun.id });
    expect(movements.map(movement => movement.qty)).toEqual([-3, 10]);
    expect(movements[0]?.resultingStock).toBe(7);
  });

  it("un ajuste que dejaría stock negativo falla con CONFLICT y no escribe", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const product = createProduct(client, categoryId, { sku: "P-1" });

    expect(() =>
      client.withTransaction(tx =>
        adjustInventory(tx, CONTEXT, { productId: product.id, qty: -1, reason: "Merma" }),
      ),
    ).toThrowError(/CONFLICT/);
    expect(listMovements(client.connection, { productId: product.id })).toHaveLength(0);
  });

  it("un producto combinado descuenta su propio stock y los insumos de su receta", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const combo = createProduct(client, categoryId, {
      sku: "COMBO",
      sellable: true,
      ingredient: true,
    });
    const bun = createProduct(client, categoryId, {
      sku: "BUN",
      sellable: false,
      ingredient: true,
    });
    const beef = createProduct(client, categoryId, {
      sku: "BEEF",
      sellable: false,
      ingredient: true,
    });
    client.withTransaction(tx =>
      setRecipe(tx, CATALOG_CONTEXT, {
        productId: combo.id,
        lines: [
          { ingredientId: bun.id, qty: 2 },
          { ingredientId: beef.id, qty: 0.5 },
        ],
      }),
    );
    for (const product of [combo, bun, beef]) {
      client.withTransaction(tx =>
        adjustInventory(tx, CONTEXT, { productId: product.id, qty: 10, reason: "Entrada" }),
      );
    }

    const { movements } = client.withTransaction(tx =>
      consumeOrderStock(tx, CONTEXT, { lines: [{ productId: combo.id, qty: 2 }] }),
    );

    expect(movements).toHaveLength(3);
    expect(getStock(client.connection, combo.id)).toBe(8);
    expect(getStock(client.connection, bun.id)).toBe(6);
    expect(getStock(client.connection, beef.id)).toBe(9);
    const recipeMovement = movements.find(movement => movement.productId === bun.id);
    expect(recipeMovement?.reason).toBe("Consumo por receta");
    expect(recipeMovement?.qty).toBe(-4);
  });

  it("track_stock=0 no bloquea la orden; con track_stock=1 el faltante bloquea toda la orden", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const untracked = createProduct(client, categoryId, {
      sku: "FREE",
      trackStock: false,
    });
    const tracked = createProduct(client, categoryId, { sku: "CTRL" });

    const untrackedResult = client.withTransaction(tx =>
      consumeOrderStock(tx, CONTEXT, { lines: [{ productId: untracked.id, qty: 1 }] }),
    );
    expect(untrackedResult.movements).toHaveLength(1);
    expect(getStock(client.connection, untracked.id)).toBe(-1);

    expect(() =>
      client.withTransaction(tx =>
        consumeOrderStock(tx, CONTEXT, {
          lines: [
            { productId: untracked.id, qty: 1 },
            { productId: tracked.id, qty: 1 },
          ],
        }),
      ),
    ).toThrowError(/OUT_OF_STOCK/);
    // Atomicidad: el producto sin control tampoco se descontó en el intento fallido.
    expect(getStock(client.connection, untracked.id)).toBe(-1);
    expect(listMovements(client.connection, { productId: tracked.id })).toHaveLength(0);
  });

  it("cancelar una orden devuelve exactamente el stock consumido", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const orderId = seedOrder(client);
    const burger = createProduct(client, categoryId, { sku: "BURGER" });
    const bun = createProduct(client, categoryId, {
      sku: "BUN",
      sellable: false,
      ingredient: true,
    });
    const beef = createProduct(client, categoryId, {
      sku: "BEEF",
      sellable: false,
      ingredient: true,
    });
    client.withTransaction(tx =>
      setRecipe(tx, CATALOG_CONTEXT, {
        productId: burger.id,
        lines: [
          { ingredientId: bun.id, qty: 1 },
          { ingredientId: beef.id, qty: 0.5 },
        ],
      }),
    );
    for (const [product, qty] of [
      [burger, 10],
      [bun, 10],
      [beef, 3],
    ] as const) {
      client.withTransaction(tx =>
        adjustInventory(tx, CONTEXT, { productId: product.id, qty, reason: "Entrada" }),
      );
    }

    client.withTransaction(tx =>
      consumeOrderStock(tx, CONTEXT, {
        orderId,
        lines: [{ productId: burger.id, qty: 2 }],
      }),
    );
    expect(getStock(client.connection, burger.id)).toBe(8);
    expect(getStock(client.connection, bun.id)).toBe(8);
    expect(getStock(client.connection, beef.id)).toBe(2);

    const restored = client.withTransaction(tx => restoreOrderStock(tx, CONTEXT, { orderId }));
    expect(restored.movements).toHaveLength(3);
    expect(getStock(client.connection, burger.id)).toBe(10);
    expect(getStock(client.connection, bun.id)).toBe(10);
    expect(getStock(client.connection, beef.id)).toBe(3);
  });

  it("emite inventory:lowStock con el stock resultante y respeta track_stock", () => {
    const client = createClient();
    const categoryId = setupCategory(client);
    const tracked = createProduct(client, categoryId, { sku: "LOW", minStock: 5 });
    const untracked = createProduct(client, categoryId, {
      sku: "NOTRACK",
      trackStock: false,
      minStock: 5,
    });
    const events: InventarioEvent[] = [];
    const emitter = new InventarioEventEmitter(event => events.push(event));

    client.withTransaction(tx =>
      adjustInventory(tx, CONTEXT, { productId: tracked.id, qty: 4, reason: "Entrada" }, { events: emitter }),
    );
    client.withTransaction(tx =>
      adjustInventory(tx, CONTEXT, { productId: untracked.id, qty: 1, reason: "Entrada" }, { events: emitter }),
    );

    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe("inventory:lowStock");
    expect(event.payload).toMatchObject({
      productId: tracked.id,
      stock: 4,
      minStock: 5,
      commandId: "cmd-1",
      deviceId: "device-1",
      actor: "emp-admin",
    });
    expect(event.payload.seq).toBeGreaterThan(0);
    expect(event.payload.eventId).toBeTruthy();
    expect(event.payload.timestamp).toBe(TS);
  });
});
