import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  createCategory,
  saveProduct,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { createOrder, getOrder, type ComandasMutationContext } from "../comandas/service";
import { VentasEventEmitter, type VentasEvent } from "./events";
import { getSale, registerSale, type VentasMutationContext } from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CATALOG_CONTEXT: CatalogoMutationContext = { actorId: "emp-admin", actorName: "Admin", updatedAt: TS };
const ORDER_CONTEXT: ComandasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-order",
  deviceId: "device-1",
};
const SALE_CONTEXT: VentasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-sale",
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
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

let orderCounter = 0;

function setupOrder(client: PosDbClient, qty = 2) {
  orderCounter += 1;
  const suffix = String(orderCounter);
  const category = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: `Cocina ${suffix}`, station: "kitchen" }),
  );
  const product = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: `P-${suffix}`,
      name: "Producto",
      categoryId: category.id,
      trackStock: false,
      priceCents: 5_000,
      costCents: 1_000,
    }),
  ).product;
  const order = client.withTransaction(tx =>
    createOrder(tx, ORDER_CONTEXT, { origin: "direct", items: [{ productId: product.id, qty }] }),
  );
  return { ...order, product };
}

describe("módulo Ventas y Pagos (F2-05)", () => {
  it("registra la venta en centavos, marca las órdenes pagadas y emite sale:completed", () => {
    const client = createClient();
    const { orderIds } = setupOrder(client);
    const events: VentasEvent[] = [];

    const sale = client.withTransaction(tx =>
      registerSale(tx, SALE_CONTEXT, { orderIds, paymentMethod: "cash" }, {
        events: new VentasEventEmitter(event => events.push(event)),
      }),
    );

    expect(sale.subtotalCents).toBe(10_000);
    expect(sale.taxCents).toBe(1_600);
    expect(sale.totalCents).toBe(11_600);
    expect(sale.payments).toEqual([{ method: "cash", amountCents: 11_600 }]);
    expect(getOrder(client.connection, orderIds[0]!)?.paymentStatus).toBe("paid");
    expect(getOrder(client.connection, orderIds[0]!)?.saleId).toBe(sale.id);
    expect(getSale(client.connection, sale.id)?.payments).toEqual(sale.payments);

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("sale:completed");
    expect(events[0]?.payload).toMatchObject({
      saleId: sale.id,
      folio: sale.code,
      totalCents: 11_600,
      paymentMethod: "cash",
      orderIds,
      commandId: "cmd-sale",
    });
  });

  it("acepta pago mixto solo si las aportaciones suman exacto el total", () => {
    const client = createClient();
    const first = setupOrder(client);
    const sale = client.withTransaction(tx =>
      registerSale(tx, SALE_CONTEXT, {
        orderIds: first.orderIds,
        paymentMethod: "mixed",
        payments: [
          { method: "cash", amountCents: 6_000 },
          { method: "card", amountCents: 5_600 },
        ],
      }),
    );
    expect(sale.payments.map(payment => payment.amountCents)).toEqual([6_000, 5_600]);

    const second = setupOrder(client);
    expect(() =>
      client.withTransaction(tx =>
        registerSale(tx, SALE_CONTEXT, {
          orderIds: second.orderIds,
          paymentMethod: "mixed",
          payments: [{ method: "cash", amountCents: 6_000 }],
        }),
      ),
    ).toThrowError(/INVALID_PAYMENT_SPLIT/);
    expect(getOrder(client.connection, second.orderIds[0]!)?.paymentStatus).toBe("unpaid");
    expect(getSale(client.connection, sale.id)).not.toBeNull();
  });

  it("un cambio de IVA no altera la venta: usa tax_rate_pct congelado por línea", () => {
    const client = createClient();
    const { orderIds } = setupOrder(client);
    client.connection
      .prepare(
        `INSERT INTO settings (key, value, category, updated_by, updated_at)
         VALUES ('tax.iva_rate', '8', 'tax', 'test', ?)`,
      )
      .run(TS);

    const sale = client.withTransaction(tx =>
      registerSale(tx, SALE_CONTEXT, { orderIds, paymentMethod: "cash" }),
    );

    const frozen = client.connection
      .prepare("SELECT tax_rate_pct FROM order_items WHERE order_id = ? LIMIT 1")
      .get(orderIds[0]!) as { tax_rate_pct: number };
    expect(frozen.tax_rate_pct).toBe(16);
    expect(sale.taxCents).toBe(1_600);
    expect(sale.totalCents).toBe(11_600);
  });

  it("congela precio y costo de catálogo por línea aunque cambien antes de cobrar", () => {
    const client = createClient();
    const { orderIds, product } = setupOrder(client, 2);
    client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        id: product.id,
        sku: product.sku,
        name: product.name,
        categoryId: product.categoryId,
        trackStock: false,
        priceCents: 9_000,
        costCents: 4_000,
      }),
    );

    const sale = client.withTransaction(tx =>
      registerSale(tx, SALE_CONTEXT, { orderIds, paymentMethod: "cash" }),
    );
    expect(sale.subtotalCents).toBe(10_000);
    expect(sale.costCents).toBe(2_000);
    expect(sale.taxCents).toBe(1_600);
    const item = client.connection
      .prepare(
        "SELECT unit_price_cents, unit_cost_cents, tax_rate_pct FROM order_items WHERE order_id = ?",
      )
      .get(orderIds[0]!) as {
      unit_price_cents: number;
      unit_cost_cents: number;
      tax_rate_pct: number;
    };
    expect(item).toEqual({ unit_price_cents: 5_000, unit_cost_cents: 1_000, tax_rate_pct: 16 });
  });

  it("suma el fee de servicio en centavos al subtotal y a su IVA", () => {
    const client = createClient();
    const { orderIds } = setupOrder(client);

    const sale = client.withTransaction(tx =>
      registerSale(tx, SALE_CONTEXT, {
        orderIds,
        paymentMethod: "cash",
        serviceFeeCents: 2_500,
      }),
    );

    expect(sale.serviceFeeCents).toBe(2_500);
    expect(sale.subtotalCents).toBe(12_500);
    expect(sale.taxCents).toBe(2_000);
    expect(sale.totalCents).toBe(14_500);
  });
});
