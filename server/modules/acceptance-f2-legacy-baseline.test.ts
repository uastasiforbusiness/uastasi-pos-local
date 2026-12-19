import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { LocalPosStore } from "../pos/store";
import { completeOnboardingWithLegacyBaseline } from "../trpc/routers/business";
import * as configuracion from "./configuracion/service";
import * as personal from "./personal/service";
import * as comandas from "./comandas/service";
import * as catalogo from "./catalogo/service";
import * as mesas from "./mesas/service";
import * as inventario from "./inventario/service";

const stores: LocalPosStore[] = [];

afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

describe("onboarding en instalación fresca", () => {
  it("siembra el catálogo/mesas del blob y permite la primera comanda en el mismo arranque", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-pos-fresh-onboarding-"));
    const store = new LocalPosStore(join(directory, "pos.db"));
    stores.push(store);
    store.initialize();
    const client = store.getDatabaseClient();
    const db = client.connection;

    const bootstrap = store.authenticate("1234");
    const bootstrapContext = {
      actorId: bootstrap.employee.id,
      actorName: bootstrap.employee.name,
      actorRole: "admin" as const,
      commandId: randomUUID(),
      deviceId: "test",
      ip: null,
      updatedAt: new Date().toISOString(),
    };

    // El onboarding v2 necesita un admin activo con PIN propio de la base v2.
    const admin = client.withTransaction(tx =>
      personal.createEmployee(tx, bootstrapContext, {
        name: "Admin v2",
        role: "admin",
        pin: "1234",
        hireDate: "2026-01-01",
      }),
    );
    const context = {
      actorId: admin.id,
      actorName: admin.name,
      actorRole: "admin" as const,
      commandId: randomUUID(),
      deviceId: "test",
      ip: null,
      updatedAt: new Date().toISOString(),
    };

    if (!configuracion.getBusinessInfo(db).name.trim()) {
      client.withTransaction(tx =>
        configuracion.setSetting(tx, {
          ...context,
          key: "business.name",
          category: "business",
          value: "Test fresca",
        }),
      );
    }

    // Sin impresoras el onboarding se cierra con el bypass auditado.
    client.withTransaction(tx =>
      configuracion.enableNoPrinterMode(tx, context, { reason: "Prueba de instalación fresca" }),
    );

    // El router de onboarding completa en la misma transacción que la siembra.
    const status = client.withTransaction(tx =>
      completeOnboardingWithLegacyBaseline(tx, context),
    );
    expect(status.completed).toBe(true);

    const product = catalogo.listSellableProducts(db)[0];
    const table = mesas.listTables(db, { activeOnly: true })[0];
    expect(product).toBeDefined();
    expect(table).toBeDefined();

    const stockBefore = new Map(
      inventario.listStock(db).map(row => [row.productId, row.stock]),
    );
    const order = client.withTransaction(tx =>
      comandas.createOrder(tx, context, {
        origin: "table",
        tableId: table!.id,
        items: [{ productId: product!.id, qty: 1 }],
      }),
    );
    expect(order.orderIds).toHaveLength(1);
    const saleMovement = db
      .prepare(
        "SELECT type, qty, resulting_stock FROM inventory_movements WHERE product_id = ? AND type = 'sale'",
      )
      .get(product!.id) as { type: string; qty: number; resulting_stock: number };
    expect(saleMovement.type).toBe("sale");
    expect(saleMovement.qty).toBe(-1);
    expect(saleMovement.resulting_stock).toBe((stockBefore.get(product!.id) ?? 0) - 1);
  });
});