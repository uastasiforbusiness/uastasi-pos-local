import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  adjustInventory,
  getStock,
  type InventarioMutationContext,
} from "../inventario/service";
import {
  createCategory,
  saveProduct,
  setRecipe,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { createDeliveryZone } from "../delivery/service";
import { getDelivery } from "../delivery/service";
import { createTable, createZone, transferTable } from "../mesas/service";
import { closeShift, expectedCashCents, openShift } from "../caja/service";
import { registerSale } from "../ventas/service";
import {
  ComandasEventEmitter,
  subscribeComandasEvents,
  type ComandasEvent,
} from "./events";
import {
  createOrder,
  createTableOrdersPort,
  getOrder,
  updateOrderStatus,
  type ComandasMutationContext,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CONTEXT: ComandasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-comanda",
  deviceId: "device-1",
};
const CATALOG_CONTEXT: CatalogoMutationContext = { actorId: "emp-admin", actorName: "Admin", updatedAt: TS };
const INVENTORY_CONTEXT: InventarioMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-stock",
  deviceId: "device-1",
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  client.connection
    .prepare(
      `INSERT INTO business_profile (id, name, active, activated_at, updated_by, updated_at)
       VALUES ('restaurante', 'Restaurante', 1, ?, 'test', ?)`,
    )
    .run(TS, TS);
  clients.push(client);
  return client;
}

function setupCatalog(client: PosDbClient) {
  const kitchen = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
  );
  const bar = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Barra", station: "bar" }),
  );
  const burger = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BURGER",
      name: "Hamburguesa",
      categoryId: kitchen.id,
      trackStock: true,
      priceCents: 5_000,
      costCents: 1_500,
    }),
  ).product;
  const bun = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BUN",
      name: "Pan",
      categoryId: kitchen.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
    }),
  ).product;
  const beer = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BEER",
      name: "Cerveza",
      categoryId: bar.id,
      trackStock: false,
      priceCents: 2_000,
      costCents: 500,
    }),
  ).product;
  client.withTransaction(tx =>
    setRecipe(tx, CATALOG_CONTEXT, { productId: burger.id, lines: [{ ingredientId: bun.id, qty: 1 }] }),
  );
  for (const [productId, qty] of [
    [burger.id, 5],
    [bun.id, 10],
  ] as const) {
    client.withTransaction(tx =>
      adjustInventory(tx, INVENTORY_CONTEXT, { productId, qty, reason: "Entrada" }),
    );
  }
  return { kitchen, bar, burger, bun, beer };
}

function setupTable(client: PosDbClient) {
  const zone = client.withTransaction(tx =>
    createZone(tx, CONTEXT, { name: "Salón", profileId: "restaurante" }),
  );
  const tableA = client.withTransaction(tx =>
    createTable(tx, CONTEXT, { zoneId: zone.id, number: "1", capacity: 4 }),
  );
  const tableB = client.withTransaction(tx =>
    createTable(tx, CONTEXT, { zoneId: zone.id, number: "2", capacity: 4 }),
  );
  return { zone, tableA, tableB };
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Comandas (F2-05)", () => {
  it("divide una orden de mesa por estación con group_id común y congela precio/costo/IVA", () => {
    const client = createClient();
    const { burger, bun, beer } = setupCatalog(client);
    const { tableA } = setupTable(client);
    const events: ComandasEvent[] = [];

    const result = client.withTransaction(tx =>
      createOrder(
        tx,
        CONTEXT,
        {
          origin: "table",
          tableId: tableA.id,
          items: [
            { productId: burger.id, qty: 1 },
            { productId: beer.id, qty: 2 },
          ],
        },
        { events: new ComandasEventEmitter(event => events.push(event)) },
      ),
    );

    expect(result.orderIds).toHaveLength(2);
    const orders = result.orderIds.map(orderId => getOrder(client.connection, orderId)!);
    expect(new Set(orders.map(order => order.groupId)).size).toBe(1);
    expect(orders.map(order => order.station).sort()).toEqual(["bar", "kitchen"]);

    const kitchenOrder = orders.find(order => order.station === "kitchen")!;
    expect(kitchenOrder.items[0]).toMatchObject({
      name: "Hamburguesa",
      unitPriceCents: 5_000,
      unitCostCents: 1_500,
      taxRatePct: 16,
    });
    expect(getStock(client.connection, burger.id)).toBe(4);
    expect(getStock(client.connection, bun.id)).toBe(9);

    const createdEvents = events.filter(event => event.type === "order:created");
    expect(createdEvents).toHaveLength(2);
    expect(Object.keys(createdEvents[0]!.payload.items[0]!)).not.toContain("unitPriceCents");
    // KDS sin heartbeat y sin impresora: se avisa fallback (RN-KDS-08) sin bloquear la comanda.
    const fallbackEvents = events.filter(event => event.type === "kds:fallback_activated");
    expect(fallbackEvents).toHaveLength(2);
    expect(
      fallbackEvents.every(
        event =>
          event.type === "kds:fallback_activated" && event.payload.fallbackStatus === "missing_printer",
      ),
    ).toBe(true);
  });

  it("publica order:created/statusChanged a suscriptores globales sin emisor inyectado", () => {
    const client = createClient();
    const { burger } = setupCatalog(client);
    const events: ComandasEvent[] = [];
    const unsubscribe = subscribeComandasEvents(event => events.push(event));
    try {
      const { orderIds } = client.withTransaction(tx =>
        createOrder(tx, CONTEXT, { origin: "direct", items: [{ productId: burger.id, qty: 1 }] }),
      );
      client.withTransaction(tx =>
        updateOrderStatus(tx, CONTEXT, { orderId: orderIds[0]!, status: "preparing" }),
      );
    } finally {
      unsubscribe();
    }

    expect(events.filter(event => event.type === "order:created")).toHaveLength(1);
    expect(events.filter(event => event.type === "order:statusChanged")).toHaveLength(1);
  });

  it("incrementa status_seq en cada transición e impide transiciones inválidas", () => {
    const client = createClient();
    const { burger } = setupCatalog(client);
    const { orderIds } = client.withTransaction(tx =>
      createOrder(tx, CONTEXT, { origin: "direct", items: [{ productId: burger.id, qty: 1 }] }),
    );
    const orderId = orderIds[0]!;

    const preparing = client.withTransaction(tx =>
      updateOrderStatus(tx, CONTEXT, { orderId, status: "preparing" }),
    );
    expect(preparing.statusSeq).toBe(1);
    const ready = client.withTransaction(tx =>
      updateOrderStatus(tx, CONTEXT, { orderId, status: "ready" }),
    );
    expect(ready.statusSeq).toBe(2);
    expect(() =>
      client.withTransaction(tx => updateOrderStatus(tx, CONTEXT, { orderId, status: "preparing" })),
    ).toThrowError(/INVALID_ORDER_STATE/);
  });

  it("cancelar exige motivo, devuelve el stock exacto y no se repite", () => {
    const client = createClient();
    const { burger, bun } = setupCatalog(client);
    const { orderIds } = client.withTransaction(tx =>
      createOrder(tx, CONTEXT, { origin: "direct", items: [{ productId: burger.id, qty: 1 }] }),
    );
    const orderId = orderIds[0]!;
    expect(getStock(client.connection, burger.id)).toBe(4);
    expect(getStock(client.connection, bun.id)).toBe(9);

    expect(() =>
      client.withTransaction(tx => updateOrderStatus(tx, CONTEXT, { orderId, status: "cancelled" })),
    ).toThrowError(/INVALID_INPUT/);

    const cancelled = client.withTransaction(tx =>
      updateOrderStatus(tx, CONTEXT, { orderId, status: "cancelled", reason: "Cliente canceló" }),
    );
    expect(cancelled.order.status).toBe("cancelled");
    expect(cancelled.order.cancelReason).toBe("Cliente canceló");
    expect(getStock(client.connection, burger.id)).toBe(5);
    expect(getStock(client.connection, bun.id)).toBe(10);

    expect(() =>
      client.withTransaction(tx =>
        updateOrderStatus(tx, CONTEXT, { orderId, status: "cancelled", reason: "Otra vez" }),
      ),
    ).toThrowError(/INVALID_ORDER_STATE/);
  });

  it("sincroniza el estado del delivery desde sus comandas", () => {
    const client = createClient();
    const { beer } = setupCatalog(client);
    const zone = client.withTransaction(tx =>
      createDeliveryZone(tx, CONTEXT, { name: "Centro", feeCents: 1_500, promisedMinutes: 30 }),
    );
    const result = client.withTransaction(tx =>
      createOrder(tx, CONTEXT, {
        origin: "delivery",
        customerName: "Ana",
        zoneId: zone.id,
        items: [{ productId: beer.id, qty: 1 }],
      }),
    );
    expect(getDelivery(client.connection, result.deliveryId!)?.feeCents).toBe(1_500);

    const orderId = result.orderIds[0]!;
    client.withTransaction(tx => updateOrderStatus(tx, CONTEXT, { orderId, status: "preparing" }));
    expect(getDelivery(client.connection, result.deliveryId!)?.status).toBe("preparing");
    client.withTransaction(tx => updateOrderStatus(tx, CONTEXT, { orderId, status: "ready" }));
    expect(getDelivery(client.connection, result.deliveryId!)?.status).toBe("ready");
  });

  it("flujo mesa → estaciones → cobro mixto → corte en centavos", () => {
    const client = createClient();
    const { burger, beer } = setupCatalog(client);
    const { tableA } = setupTable(client);
    const shift = client.withTransaction(tx =>
      openShift(tx, { ...CONTEXT, updatedAt: "2026-12-17T10:00:00.000Z" }, { openingFloatCents: 1_000 }),
    );

    const { orderIds } = client.withTransaction(tx =>
      createOrder(tx, CONTEXT, {
        origin: "table",
        tableId: tableA.id,
        items: [
          { productId: burger.id, qty: 1 },
          { productId: beer.id, qty: 2 },
        ],
      }),
    );
    const sale = client.withTransaction(tx =>
      registerSale(tx, { ...CONTEXT, updatedAt: "2026-12-17T11:00:00.000Z" }, {
        orderIds,
        paymentMethod: "mixed",
        payments: [
          { method: "cash", amountCents: 5_000 },
          { method: "card", amountCents: 5_440 },
        ],
      }),
    );
    expect(sale.totalCents).toBe(10_440);
    expect(expectedCashCents(client.connection, shift.id)).toBe(6_000);

    const closed = client.withTransaction(tx =>
      closeShift(tx, { ...CONTEXT, updatedAt: "2026-12-17T12:00:00.000Z" }, { countedCashCents: 6_000 }),
    );
    expect(closed.differenceCents).toBe(0);
  });

  it("transfiere una comanda de mesa solo a una mesa libre por el puerto de Comandas", () => {
    const client = createClient();
    const { burger } = setupCatalog(client);
    const { tableA, tableB } = setupTable(client);
    const { orderIds } = client.withTransaction(tx =>
      createOrder(tx, CONTEXT, {
        origin: "table",
        tableId: tableA.id,
        items: [{ productId: burger.id, qty: 1 }],
      }),
    );

    const port = client.withTransaction(tx => {
      const ordersPort = createTableOrdersPort(tx, CONTEXT);
      return transferTable(
        tx,
        CONTEXT,
        { fromTableId: tableA.id, toTableId: tableB.id },
        ordersPort,
      );
    });

    expect(port.orderIds).toEqual(orderIds);
    expect(getOrder(client.connection, orderIds[0]!)?.tableId).toBe(tableB.id);
  });
});
