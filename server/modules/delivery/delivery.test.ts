import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  createCategory,
  saveProduct,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { createOrder, type ComandasMutationContext } from "../comandas/service";
import { DeliveryEventEmitter, type DeliveryEvent } from "./events";
import {
  createDelivery,
  createDeliveryZone,
  deactivateDeliveryZone,
  getDeliveryTicketData,
  listDeliveryZones,
  updateDelivery,
  type DeliveryMutationContext,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CONTEXT: DeliveryMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-delivery",
  deviceId: "device-1",
};
const CATALOG_CONTEXT: CatalogoMutationContext = { actorId: "emp-admin", actorName: "Admin", updatedAt: TS };
const ORDER_CONTEXT: ComandasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-order",
  deviceId: "device-1",
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  const insert = client.connection.prepare(
    `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
     VALUES (?, ?, ?, 'scrypt2:x:y', ?, ?)`,
  );
  insert.run("emp-admin", "Admin", "admin", TS, TS);
  insert.run("emp-courier-a", "Repartidor A", "courier", TS, TS);
  insert.run("emp-courier-b", "Repartidor B", "courier", TS, TS);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Delivery (F2-05)", () => {
  it("usa el fee de la zona en centavos, calcula la hora prometida y oculta zonas inactivas", () => {
    const client = createClient();
    const zone = client.withTransaction(tx =>
      createDeliveryZone(tx, CONTEXT, { name: "Centro", feeCents: 2_500, promisedMinutes: 45 }),
    );

    const delivery = client.withTransaction(tx =>
      createDelivery(tx, CONTEXT, { type: "delivery", customerName: "Ana", zoneId: zone.id }),
    );
    expect(delivery.feeCents).toBe(2_500);
    expect(delivery.promisedAt).toBe(new Date(Date.parse(TS) + 45 * 60_000).toISOString());

    client.withTransaction(tx => deactivateDeliveryZone(tx, CONTEXT, zone.id));
    expect(listDeliveryZones(client.connection, { activeOnly: true })).toEqual([]);
    expect(() =>
      client.withTransaction(tx =>
        createDelivery(tx, CONTEXT, { type: "delivery", customerName: "Ana", zoneId: zone.id }),
      ),
    ).toThrowError(/NOT_FOUND/);
  });

  it("un repartidor solo actualiza pedidos asignados y no puede reasignar", () => {
    const client = createClient();
    const delivery = client.withTransaction(tx =>
      createDelivery(tx, CONTEXT, { type: "delivery", customerName: "Ana" }),
    );
    client.withTransaction(tx =>
      updateDelivery(tx, CONTEXT, { deliveryId: delivery.id, courierId: "emp-courier-a" }),
    );

    const courierA: DeliveryMutationContext = { ...CONTEXT, actorId: "emp-courier-a", actorRole: "courier" };
    const courierB: DeliveryMutationContext = { ...CONTEXT, actorId: "emp-courier-b", actorRole: "courier" };

    expect(() =>
      client.withTransaction(tx =>
        updateDelivery(tx, courierB, { deliveryId: delivery.id, status: "preparing" }),
      ),
    ).toThrowError(/PERMISSION_DENIED/);
    expect(() =>
      client.withTransaction(tx =>
        updateDelivery(tx, courierA, { deliveryId: delivery.id, courierId: "emp-courier-b" }),
      ),
    ).toThrowError(/PERMISSION_DENIED/);

    const updated = client.withTransaction(tx =>
      updateDelivery(tx, courierA, { deliveryId: delivery.id, status: "preparing" }),
    );
    expect(updated.status).toBe("preparing");
  });

  it("valida la máquina de estados del pedido y emite delivery:updated", () => {
    const client = createClient();
    const delivery = client.withTransaction(tx =>
      createDelivery(tx, CONTEXT, { type: "pickup", customerName: "Luis" }),
    );
    const events: DeliveryEvent[] = [];
    const emitter = new DeliveryEventEmitter(event => events.push(event));

    expect(() =>
      client.withTransaction(tx =>
        updateDelivery(tx, CONTEXT, { deliveryId: delivery.id, status: "ready" }),
      ),
    ).toThrowError(/INVALID_ORDER_STATE/);

    for (const status of ["preparing", "ready", "on_route", "delivered"] as const) {
      client.withTransaction(tx =>
        updateDelivery(tx, CONTEXT, { deliveryId: delivery.id, status }, { events: emitter }),
      );
    }
    expect(events.at(-1)?.payload).toMatchObject({
      deliveryId: delivery.id,
      status: "delivered",
      courierId: null,
      paymentStatus: "unpaid",
    });
  });

  it("el ticket de delivery lleva hora prometida y conteo de artículos", () => {
    const client = createClient();
    const zone = client.withTransaction(tx =>
      createDeliveryZone(tx, CONTEXT, { name: "Centro", feeCents: 1_500, promisedMinutes: 30 }),
    );
    const category = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const product = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "P-1",
        name: "Producto",
        categoryId: category.id,
        trackStock: false,
        priceCents: 1_000,
      }),
    ).product;

    const order = client.withTransaction(tx =>
      createOrder(tx, ORDER_CONTEXT, {
        origin: "delivery",
        customerName: "Ana",
        zoneId: zone.id,
        items: [{ productId: product.id, qty: 3 }],
      }),
    );
    const ticket = getDeliveryTicketData(client.connection, order.deliveryId!);
    expect(ticket.itemCount).toBe(3);
    expect(ticket.promisedAt).toBe(new Date(Date.parse(TS) + 30 * 60_000).toISOString());
    expect(ticket.type).toBe("delivery");
  });
});
