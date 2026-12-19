import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  adjustInventory,
  type InventarioMutationContext,
} from "../inventario/service";
import {
  createCategory,
  saveProduct,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { closeOpenAttendance, checkIn, createEmployee, type PersonalMutationContext } from "../personal/service";
import { createOrder, type ComandasMutationContext } from "../comandas/service";
import { registerSale, type VentasMutationContext } from "../ventas/service";
import { closeShift, openShift, type CajaMutationContext } from "../caja/service";
import {
  getBusinessInfo,
  initializeConfiguration,
  type MutationContext as ConfigMutationContext,
} from "../configuracion/service";
import {
  APPROXIMATE_LABOR_DISCLAIMER,
  APPROXIMATE_PROFIT_DISCLAIMER,
  APPROXIMATE_PROFIT_LABEL,
  buildReports,
  type OperationalReport,
} from "./service";

const T0 = "2026-12-18T09:00:00.000Z";
const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const T3 = "2026-12-18T12:00:00.000Z";
const T4 = "2026-12-18T13:00:00.000Z";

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

function seedBase(client: PosDbClient) {
  initializeConfiguration(client, {
    actorId: "emp-admin",
    actorName: "Admin",
    updatedAt: T0,
  } satisfies ConfigMutationContext);
  const employee = client.withTransaction(tx =>
    createEmployee(
      tx,
      { actorId: "emp-admin", actorName: "Admin", updatedAt: T0 } satisfies PersonalMutationContext,
      { name: "Admin", role: "admin", pin: "1234", rateCentsPerHour: 5_000 },
    ),
  );
  const category = client.withTransaction(tx =>
    createCategory(
      tx,
      { actorId: employee.id, actorName: employee.name, updatedAt: T0 } satisfies CatalogoMutationContext,
      { name: "Cocina", station: "kitchen" },
    ),
  );
  const product = client.withTransaction(tx =>
    saveProduct(
      tx,
      { actorId: employee.id, actorName: employee.name, updatedAt: T0 } satisfies CatalogoMutationContext,
      {
        sku: "P-1",
        name: "Platillo",
        categoryId: category.id,
        trackStock: false,
        priceCents: 10_000,
        costCents: 3_000,
      },
    ),
  ).product;
  const ingredient = client.withTransaction(tx =>
    saveProduct(
      tx,
      { actorId: employee.id, actorName: employee.name, updatedAt: T0 } satisfies CatalogoMutationContext,
      {
        sku: "INS-1",
        name: "Insumo",
        categoryId: category.id,
        sellable: false,
        ingredient: true,
        trackStock: true,
        minStock: 5,
      },
    ),
  ).product;
  client.withTransaction(tx =>
    adjustInventory(
      tx,
      {
        actorId: employee.id,
        actorName: employee.name,
        updatedAt: T1,
      } satisfies InventarioMutationContext,
      { productId: ingredient.id, qty: 4, reason: "Entrada" },
    ),
  );
  return { employee, product, ingredient };
}

function seedSale(
  client: PosDbClient,
  employee: { id: string; name: string },
  productId: string,
  input: { at: string; qty?: number; paymentMethod?: "cash" | "card" } = { at: T2 },
) {
  const orderContext: ComandasMutationContext = {
    actorId: employee.id,
    actorName: employee.name,
    updatedAt: input.at,
    commandId: `cmd-order-${input.at}`,
  };
  const { orderIds } = client.withTransaction(tx =>
    createOrder(tx, orderContext, {
      origin: "direct",
      items: [{ productId, qty: input.qty ?? 2 }],
    }),
  );
  const saleContext: VentasMutationContext = {
    actorId: employee.id,
    actorName: employee.name,
    updatedAt: input.at,
    commandId: `cmd-sale-${input.at}`,
  };
  return client.withTransaction(tx =>
    registerSale(tx, saleContext, {
      orderIds,
      paymentMethod: input.paymentMethod ?? "card",
    }),
  );
}

function fullReport(client: PosDbClient): OperationalReport {
  return buildReports(client.connection, { from: T1, to: T3, now: T3 });
}

describe("módulo Reportes (F2-06)", () => {
  it("calcula ventas, ledger, costo laboral aproximado y utilidad etiquetada en centavos", () => {
    const client = createClient();
    const { employee, product, ingredient } = seedBase(client);
    client.withTransaction(tx =>
      checkIn(
        tx,
        { actorId: employee.id, actorName: employee.name, updatedAt: T1 } satisfies PersonalMutationContext,
        employee.id,
      ),
    );
    client.withTransaction(tx =>
      closeOpenAttendance(
        tx,
        { actorId: employee.id, actorName: employee.name, updatedAt: T3 } satisfies PersonalMutationContext,
        { employeeId: employee.id, at: T3 },
      ),
    );
    client.withTransaction(tx =>
      openShift(
        tx,
        { actorId: employee.id, actorName: employee.name, updatedAt: T0, commandId: "cmd-shift-1" },
        { openingFloatCents: 0 },
      ),
    );
    seedSale(client, employee, product.id);

    const report = fullReport(client);

    expect(report.window).toEqual({ from: T1, to: T3 });
    expect(report.salesCount).toBe(1);
    expect(report.revenueCents).toBe(23_200);
    expect(report.subtotalCents).toBe(20_000);
    expect(report.taxCents).toBe(3_200);
    expect(report.productCostCents).toBe(6_000);
    expect(report.averageTicketCents).toBe(23_200);
    expect(report.labor).toMatchObject({
      hours: 2,
      costCents: 10_000,
      approximate: true,
      disclaimer: APPROXIMATE_LABOR_DISCLAIMER,
    });
    expect(report.approximateProfitCents).toBe(7_200);
    expect(report.approximate).toBe(true);
    expect(report.approximateProfitLabel).toBe(APPROXIMATE_PROFIT_LABEL);
    expect(report.profitDisclaimer).toBe(APPROXIMATE_PROFIT_DISCLAIMER);
    expect(report.lowStock).toEqual([
      { productId: ingredient.id, name: "Insumo", stock: 4, minStock: 5 },
    ]);
  });

  it("es solo lectura: no modifica tablas, auditoría ni contadores", () => {
    const client = createClient();
    const { employee, product } = seedBase(client);
    client.withTransaction(tx =>
      openShift(
        tx,
        { actorId: employee.id, actorName: employee.name, updatedAt: T0, commandId: "cmd-shift-readonly" },
        { openingFloatCents: 0 },
      ),
    );
    seedSale(client, employee, product.id);

    const snapshot = () => ({
      changes: (
        client.connection.prepare("SELECT total_changes() AS changes").get() as {
          changes: number;
        }
      ).changes,
      audit: (
        client.connection.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
          count: number;
        }
      ).count,
      sales: (
        client.connection.prepare("SELECT COUNT(*) AS count FROM sales").get() as {
          count: number;
        }
      ).count,
      settings: (
        client.connection.prepare("SELECT COUNT(*) AS count FROM settings").get() as {
          count: number;
        }
      ).count,
    });

    const before = snapshot();
    const report = fullReport(client);
    const after = snapshot();

    expect(report.salesCount).toBe(1);
    expect(after).toEqual(before);
    expect(getBusinessInfo(client.connection).name).toBeTruthy();
  });

  it("usa la ventana del turno y excluye ventas fuera de ella", () => {
    const client = createClient();
    const { employee, product } = seedBase(client);
    const shiftContext: CajaMutationContext = {
      actorId: employee.id,
      actorName: employee.name,
      updatedAt: T0,
      commandId: "cmd-open-shift",
    };
    const shift = client.withTransaction(tx =>
      openShift(tx, shiftContext, { openingFloatCents: 0 }),
    );
    seedSale(client, employee, product.id, { at: T2, paymentMethod: "card" });
    client.withTransaction(tx =>
      closeShift(
        tx,
        { ...shiftContext, updatedAt: T3, commandId: "cmd-close-shift" },
        { countedCashCents: 0 },
      ),
    );
    client.withTransaction(tx =>
      openShift(
        tx,
        { ...shiftContext, updatedAt: T4, commandId: "cmd-open-shift-2" },
        { openingFloatCents: 0 },
      ),
    );
    seedSale(client, employee, product.id, { at: T4, paymentMethod: "card" });

    const report = buildReports(client.connection, {
      shiftId: shift.id,
      now: "2026-12-18T14:00:00.000Z",
    });
    expect(report.window).toEqual({ from: T0, to: T3 });
    expect(report.salesCount).toBe(1);
    expect(report.revenueCents).toBe(23_200);
  });

  it("rechaza ventanas inválidas y turnos inexistentes", () => {
    const client = createClient();
    seedBase(client);
    expect(() =>
      buildReports(client.connection, { from: T3, to: T1 }),
    ).toThrowError(/INVALID_INPUT/);
    expect(() =>
      buildReports(client.connection, { from: "no-es-fecha" }),
    ).toThrowError(/INVALID_INPUT/);
    expect(() =>
      buildReports(client.connection, { shiftId: "turno-inexistente" }),
    ).toThrowError(/NOT_FOUND/);
  });
});
