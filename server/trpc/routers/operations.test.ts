import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { initializeConfiguration } from "../../modules/configuracion/service";
import * as personalService from "../../modules/personal/service";
import * as ventasService from "../../modules/ventas/service";
import { appRouter } from "../../routers";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const KITCHEN = { id: "emp-kitchen", name: "Cocina", role: "kitchen" as const };

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  const insertEmployee = client.connection.prepare(
    `INSERT INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, ?, 'scrypt2:seed:hash', 1, 0, ?, ?)`,
  );
  for (const actor of [ADMIN, CASHIER, KITCHEN]) {
    insertEmployee.run(
      actor.id,
      actor.name,
      actor.role,
      "2026-12-18T10:00:00.000Z",
      "2026-12-18T10:00:00.000Z",
    );
  }
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T10:00:00.000Z",
  });
  // Este archivo prueba los routers operativos; el onboarding se cubre en onboarding.test.ts.
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify("2026-12-18T10:00:00.000Z"));
  // Los routers operativos no prueban P-23; usan el bypass Solo KDS para no exigir impresoras.
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.no_printer_mode'")
    .run(JSON.stringify(true));
  clients.push(client);
  return client;
}

function callerFor(client: PosDbClient, actor: { id: string; name: string; role: "admin" | "cashier" | "kitchen" }) {
  return appRouter.createCaller({ db: client, actor });
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("routers tRPC de operación (F2-10)", () => {
  it("catalog crea categorías, productos, recetas y ajusta stock por Inventario", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);

    const category = await caller.catalog.categories.create({
      commandId: "cmd-cat-1",
      name: "Bebidas",
      station: "bar",
    });
    expect(await caller.catalog.categories.list()).toEqual([
      expect.objectContaining({ id: category.id, name: "Bebidas", station: "bar" }),
    ]);

    const ingredient = await caller.catalog.products.create({
      commandId: "cmd-ing-1",
      sku: "ING-1",
      name: "Hielo",
      categoryId: category.id,
      sellable: false,
      ingredient: true,
      trackStock: true,
      minStock: 1,
    });
    const product = await caller.catalog.products.create({
      commandId: "cmd-prod-1",
      sku: "P-1",
      name: "Refresco",
      categoryId: category.id,
      priceCents: 1_000,
      costCents: 300,
      trackStock: true,
    });
    expect(product).toMatchObject({ sku: "P-1", priceCents: 1_000 });
    expect((await caller.catalog.products.list({})).length).toBe(2);

    await caller.catalog.recipes.set({
      commandId: "cmd-recipe-1",
      productId: product.id,
      items: [{ ingredientId: ingredient.id, qty: 1.5 }],
    });
    expect(await caller.catalog.recipes.get({ productId: product.id })).toEqual([
      { ingredientId: ingredient.id, qty: 1.5 },
    ]);

    expect(
      await caller.catalog.products.adjustStock({
        commandId: "cmd-stock-1",
        productId: ingredient.id,
        delta: 10,
        reason: "Entrada de proveedor",
      }),
    ).toEqual({ resultingStock: 10 });
    expect(
      await caller.catalog.products.adjustStock({
        commandId: "cmd-stock-2",
        productId: ingredient.id,
        delta: -2,
        reason: "Merma",
      }),
    ).toEqual({ resultingStock: 8 });

    // La pantalla de Inventario lee stock y kardex de esta misma fuente v2:
    // el ajuste debe reflejarse en ambas consultas, no en el snapshot legacy.
    expect(await caller.catalog.products.stockList({})).toContainEqual({
      productId: ingredient.id,
      stock: 8,
    });
    const kardex = await caller.catalog.products.movements({ productId: ingredient.id });
    expect(kardex.map(movement => [movement.qty, movement.resultingStock, movement.reason])).toEqual([
      [-2, 8, "Merma"],
      [10, 10, "Entrada de proveedor"],
    ]);
    // El kardex trae motivos y empleado: solo admin.
    await expect(
      callerFor(client, CASHIER).catalog.products.movements({}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const updated = await caller.catalog.products.update({
      commandId: "cmd-prod-update",
      id: product.id,
      priceCents: 1_200,
    });
    expect(updated.priceCents).toBe(1_200);

    await expect(
      caller.catalog.categories.deactivate({
        commandId: "cmd-cat-blocked",
        id: category.id,
      }),
    ).rejects.toMatchObject({ cause: { code: "CATEGORY_HAS_ACTIVE_PRODUCTS" } });
    await caller.catalog.products.deactivate({
      commandId: "cmd-prod-off",
      id: product.id,
    });
    await caller.catalog.products.deactivate({
      commandId: "cmd-ing-off",
      id: ingredient.id,
    });
    await expect(
      caller.catalog.categories.deactivate({ commandId: "cmd-cat-off", id: category.id }),
    ).resolves.toEqual({ ok: true });
  });

  it("employees nunca expone PIN, resetea PIN sin auditarlo y corrige asistencia", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);

    const employee = await caller.employees.create({
      commandId: "cmd-emp-1",
      name: "Cajera",
      role: "cashier",
      pin: "2468",
      rateCentsPerHour: 5_000,
      hireDate: "2026-01-15",
    });
    expect(JSON.stringify(employee)).not.toContain("2468");
    expect(JSON.stringify(await caller.employees.list())).not.toContain("pin_hash");
    expect(JSON.stringify(await caller.employees.list())).not.toContain("2468");

    const attendance = client.withTransaction(tx =>
      personalService.checkIn(
        tx,
        { actorId: ADMIN.id, actorName: ADMIN.name, updatedAt: "2026-12-18T11:00:00.000Z" },
        employee.id,
      ),
    );
    expect(await caller.employees.attendance.list({ employeeId: employee.id })).toHaveLength(1);
    await caller.employees.attendance.correct({
      commandId: "cmd-att-correct",
      id: attendance.id,
      reason: "Olvidó checar salida",
      checkOut: "2026-12-18T18:00:00.000Z",
    });
    expect((await caller.employees.attendance.list({ employeeId: employee.id }))[0]).toMatchObject({
      checkOut: "2026-12-18T18:00:00.000Z",
      closedBy: ADMIN.id,
    });

    const reset = await caller.employees.pin.reset({
      commandId: "cmd-pin-reset",
      id: employee.id,
      newPin: "9087",
    });
    expect(reset).toEqual({ newPin: "9087" });
    const audit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log").all() as unknown[],
    );
    expect(audit).not.toContain("9087");
    expect(audit).not.toContain("2468");

    await caller.employees.update({
      commandId: "cmd-emp-update",
      id: employee.id,
      name: "Cajera Turno 1",
    });
    await expect(
      caller.employees.deactivate({ commandId: "cmd-emp-off", id: employee.id }),
    ).resolves.toEqual({ ok: true });
    expect((await caller.employees.list()).find(item => item.id === employee.id)?.active).toBe(false);
  });

  it("tables crea zonas/mesas, permite lectura a caja y mover mesa entre zonas", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const cashier = callerFor(client, CASHIER);

    const zone = await admin.tables.zones.create({
      commandId: "cmd-zone-1",
      name: "Salón",
      profileId: "restaurante",
    });
    const terrace = await admin.tables.zones.create({
      commandId: "cmd-zone-2",
      name: "Terraza",
      profileId: "restaurante",
    });
    const table = await admin.tables.tables.create({
      commandId: "cmd-table-1",
      zoneId: zone.id,
      number: "1",
      name: "Mesa 1",
      capacity: 4,
    });
    expect(table).toMatchObject({ zoneId: zone.id, number: "1", capacity: 4, status: "free" });

    expect(await cashier.tables.zones.list({ profileId: "restaurante" })).toHaveLength(2);
    expect(await cashier.tables.tables.list({ zoneId: zone.id })).toHaveLength(1);
    await expect(callerFor(client, KITCHEN).tables.tables.list()).rejects.toMatchObject({
      cause: { code: "PERMISSION_DENIED" },
    });

    await admin.tables.tables.update({
      commandId: "cmd-table-update",
      id: table.id,
      capacity: 6,
    });
    await admin.tables.tables.move({
      commandId: "cmd-table-move",
      tableId: table.id,
      toZoneId: terrace.id,
    });
    expect((await admin.tables.tables.list({ zoneId: terrace.id }))[0]).toMatchObject({
      id: table.id,
      zoneId: terrace.id,
      capacity: 6,
    });
    await admin.tables.tables.deactivate({
      commandId: "cmd-table-off",
      id: table.id,
    });
    await admin.tables.zones.deactivate({
      commandId: "cmd-zone-off",
      id: terrace.id,
    });
    expect((await admin.tables.zones.list()).find(item => item.id === terrace.id)?.active).toBe(false);
  });

  it("delivery y payments delegan en Delivery/Ventas con centavos y guard admin", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);

    const zone = await caller.delivery.deliveryZones.create({
      commandId: "cmd-dz-1",
      name: "Centro",
      feeCents: 2_500,
      promisedMinutes: 30,
    });
    expect(zone).toMatchObject({ feeCents: 2_500, promisedMinutes: 30, active: true });
    await caller.delivery.deliveryZones.update({
      commandId: "cmd-dz-2",
      id: zone.id,
      feeCents: 3_000,
    });
    expect((await caller.delivery.deliveryZones.list())[0]?.feeCents).toBe(3_000);
    await expect(
      caller.delivery.deliveryZones.create({
        commandId: "cmd-dz-bad",
        name: "Negativa",
        feeCents: -1,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.delivery.deliveryZones.deactivate({ commandId: "cmd-dz-3", id: zone.id }),
    ).resolves.toEqual({ ok: true });

    const method = client.withTransaction(tx =>
      ventasService.savePaymentMethod(
        tx,
        { actorId: ADMIN.id, actorName: ADMIN.name, commandId: "seed-payment" },
        { code: "cash", name: "Efectivo", opensDrawer: true, requiresChange: true },
      ),
    );
    expect(await caller.payments.paymentMethods.list()).toEqual([method]);
    const updated = await caller.payments.paymentMethods.update({
      commandId: "cmd-pay-1",
      id: method.id,
      opensDrawer: false,
    });
    expect(updated).toMatchObject({ id: method.id, code: "cash", opensDrawer: false });
    await expect(
      callerFor(client, CASHIER).payments.paymentMethods.list(),
    ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
  });

  it("flujo operativo orders → kds → sales → cash funciona sobre services", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const cashier = callerFor(client, CASHIER);

    const category = await admin.catalog.categories.create({
      commandId: "cmd-flow-cat",
      name: "Cocina",
      station: "kitchen",
    });
    const product = await admin.catalog.products.create({
      commandId: "cmd-flow-prod",
      sku: "FLOW-1",
      name: "Platillo",
      categoryId: category.id,
      trackStock: false,
      priceCents: 10_000,
      costCents: 2_000,
    });

    const shift = await cashier.cash.open({ commandId: "cmd-flow-open", openingFloatCents: 0 });
    expect(shift.status).toBe("open");

    const created = await cashier.orders.create({
      commandId: "cmd-flow-order",
      origin: "direct",
      items: [{ productId: product.id, qty: 1 }],
    });
    expect(created.orderIds).toHaveLength(1);
    const orderId = created.orderIds[0]!;

    const kdsList = await admin.kds.list({ status: "pending" });
    expect(kdsList.map(order => order.id)).toContain(orderId);
    await admin.kds.updateStatus({
      commandId: "cmd-flow-kds",
      orderId,
      status: "preparing",
    });
    expect((await admin.orders.get({ orderId })).status).toBe("preparing");

    const sale = await cashier.sales.register({
      commandId: "cmd-flow-sale",
      orderIds: [orderId],
      paymentMethod: "cash",
    });
    expect(sale).toMatchObject({
      totalCents: 11_600,
      subtotalCents: 10_000,
      taxCents: 1_600,
      paymentMethod: "cash",
    });
    expect((await cashier.sales.get({ saleId: sale.id })).orderIds).toEqual([orderId]);
    expect((await cashier.sales.list()).length).toBe(1);

    const closed = await cashier.cash.close({
      commandId: "cmd-flow-close",
      countedCashCents: 11_600,
    });
    expect(closed).toMatchObject({ expectedCents: 11_600, differenceCents: 0 });
    expect((await cashier.cash.shifts()).length).toBe(1);
    expect((await cashier.cash.movements({ shiftId: shift.id })).length).toBe(0);
    expect(await cashier.cash.expected({ shiftId: shift.id })).toEqual({
      expectedCents: 11_600,
    });
  });
});
