import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { LocalPosStore } from "../pos/store";
import { migrateV1ToV2 } from "../db/migrations/v2Migration";
import * as catalogo from "../modules/catalogo/service";
import * as inventario from "../modules/inventario/service";
import { buildPosOperational } from "./posOperational";

const stores: LocalPosStore[] = [];

function warmStore(): { client: ReturnType<LocalPosStore["getDatabaseClient"]> } {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-pos-operational-"));
  const store = new LocalPosStore(join(directory, "pos.db"));
  stores.push(store);
  store.initialize();
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "Operacional Test",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Caja", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  const client = store.getDatabaseClient();
  expect(migrateV1ToV2(client).status).toBe("migrated");
  return { client };
}

afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

describe("pos.operational lee catálogo y stock de v2", () => {
  it("incluye un producto creado en Catálogo con su stock del ledger", () => {
    const { client } = warmStore();
    const db = client.connection;
    const context = {
      actorId: "emp-admin",
      actorName: "Admin",
      commandId: randomUUID(),
    };

    const category = client.withTransaction(tx =>
      catalogo.createCategory(tx, context, { name: "Prueba operacional", station: "kitchen" }),
    );
    const { product } = client.withTransaction(tx =>
      catalogo.saveProduct(tx, context, {
        sku: "OPER-001",
        name: "Producto nuevo de Catálogo",
        categoryId: category.id,
        priceCents: 30000,
        costCents: 12000,
        trackStock: true,
      }),
    );
    client.withTransaction(tx =>
      inventario.adjustInventory(tx, context, { productId: product.id, qty: 5, reason: "Prueba de stock" }),
    );

    const operational = buildPosOperational(db);
    const created = operational.products.find(entry => entry.id === product.id);
    expect(created).toBeDefined();
    expect(created).toMatchObject({
      name: "Producto nuevo de Catálogo",
      category: "Prueba operacional",
      priceCents: 30000,
      stock: 5,
      trackStock: true,
    });

    // La prueba es solo válida si la fuente es v2: el blob legacy no conoce el producto.
    const row = db.prepare("SELECT payload FROM pos_state WHERE id = 1").get() as
      | { payload: string }
      | undefined;
    const blob = row ? (JSON.parse(row.payload) as { products: Array<{ id: string }> }) : { products: [] };
    expect(blob.products.some(entry => entry.id === product.id)).toBe(false);
    expect(operational.taxRatePct).toBe(16);
  });
});