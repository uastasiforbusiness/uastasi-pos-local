import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { createAuditService } from "../modules/auditoria/service";
import { createCategory, saveProduct, type CatalogoMutationContext } from "../modules/catalogo/service";
import { closeShift, openShift, type CajaMutationContext } from "../modules/caja/service";
import { createOrder, type ComandasMutationContext } from "../modules/comandas/service";
import { initializeConfiguration } from "../modules/configuracion/service";
import { hashPin } from "../modules/personal/service";
import { registerSale, type VentasMutationContext } from "../modules/ventas/service";
import { appRouter } from "../routers";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER_1 = { id: "emp-cash-1", name: "Cajera Uno", role: "cashier" as const };
const CASHIER_2 = { id: "emp-cash-2", name: "Cajera Dos", role: "cashier" as const };

const T0 = "2026-12-18T09:00:00.000Z";
const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const T3 = "2026-12-18T12:00:00.000Z";
const T4 = "2026-12-18T13:00:00.000Z";
const T5 = "2026-12-18T14:00:00.000Z";
const T6 = "2026-12-18T15:00:00.000Z";
const T7 = "2026-12-18T16:00:00.000Z";
const T8 = "2026-12-18T17:00:00.000Z";

const clients: PosDbClient[] = [];
let sequence = 0;

function nextCommand(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  const insertEmployee = client.connection.prepare(
    `INSERT OR IGNORE INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
  );
  for (const [actor, pin] of [
    [ADMIN, "1234"],
    [CASHIER_1, "2222"],
    [CASHIER_2, "3333"],
  ] as const) {
    insertEmployee.run(actor.id, actor.name, actor.role, hashPin(pin), T0, T0);
  }
  initializeConfiguration(client, { actorId: ADMIN.id, actorName: ADMIN.name, updatedAt: T0 });
  clients.push(client);
  return client;
}

function callerFor(client: PosDbClient, actor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

function seedCatalog(client: PosDbClient) {
  const adminContext: CatalogoMutationContext = {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: T0,
  };
  const category = client.withTransaction(tx =>
    createCategory(tx, adminContext, {
      name: 'Café y "Postres", ñ',
      station: "bar",
    }),
  );
  const product = client.withTransaction(tx =>
    saveProduct(tx, adminContext, {
      sku: "P-Ñ-1",
      name: 'Café ñ, especial "Don José"',
      categoryId: category.id,
      trackStock: false,
      priceCents: 10_000,
      costCents: 3_000,
    }),
  ).product;
  return { category, product };
}

function open(client: PosDbClient, actor: typeof CASHIER_1 | typeof ADMIN, at: string, floatCents: number) {
  const context: CajaMutationContext = {
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    updatedAt: at,
    commandId: nextCommand("cmd-open"),
  };
  return client.withTransaction(tx => openShift(tx, context, { openingFloatCents: floatCents }));
}

function close(client: PosDbClient, actor: typeof CASHIER_1 | typeof CASHIER_2, at: string, countedCashCents: number) {
  const context: CajaMutationContext = {
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    updatedAt: at,
    commandId: nextCommand("cmd-close"),
  };
  return client.withTransaction(tx => closeShift(tx, context, { countedCashCents }));
}

function sell(
  client: PosDbClient,
  actor: typeof CASHIER_1 | typeof CASHIER_2,
  productId: string,
  input: { at: string; qty?: number; paymentMethod?: "cash" | "card" | "transfer" },
) {
  const orderContext: ComandasMutationContext = {
    actorId: actor.id,
    actorName: actor.name,
    updatedAt: input.at,
    commandId: nextCommand("cmd-order"),
  };
  const { orderIds } = client.withTransaction(tx =>
    createOrder(tx, orderContext, {
      origin: "direct",
      items: [{ productId, qty: input.qty ?? 1 }],
    }),
  );
  const saleContext: VentasMutationContext = {
    actorId: actor.id,
    actorName: actor.name,
    updatedAt: input.at,
    commandId: nextCommand("cmd-sale"),
  };
  return client.withTransaction(tx =>
    registerSale(tx, saleContext, {
      orderIds,
      paymentMethod: input.paymentMethod ?? "cash",
    }),
  );
}

function seedScenario() {
  const client = createClient();
  const { product } = seedCatalog(client);
  const shift1 = open(client, CASHIER_1, T0, 10_000);
  const sale1 = sell(client, CASHIER_1, product.id, { at: T1, qty: 2, paymentMethod: "cash" });
  close(client, CASHIER_1, T2, 33_200);
  const shift2 = open(client, CASHIER_2, T3, 5_000);
  const sale2 = sell(client, CASHIER_2, product.id, { at: T4, qty: 1, paymentMethod: "card" });
  close(client, CASHIER_2, T5, 5_000);
  const shift3 = open(client, CASHIER_1, T6, 2_000);
  const sale3 = sell(client, CASHIER_1, product.id, { at: T7, qty: 1, paymentMethod: "transfer" });
  return { client, product, shifts: { shift1, shift2, shift3 }, sales: { sale1, sale2, sale3 } };
}

function recordAudit(
  client: PosDbClient,
  input: Parameters<ReturnType<typeof createAuditService>["record"]>[0],
  actor: { id: string; name: string } = CASHIER_1,
) {
  return createAuditService(client.connection, {
    actorId: actor.id,
    actorName: actor.name,
    deviceId: "caja-1",
  }).record(input);
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
});

describe("F4-04 — reportes por turno, CSV y fraude", () => {
  it("cajera ve solo los reportes de su turno actual", async () => {
    const { client, sales } = seedScenario();
    const cashier = callerFor(client, CASHIER_1);

    const result = await cashier.reports.sales.list({ now: T8 });
    expect(result.shift?.id).toBeTruthy();
    expect(result.salesCount).toBe(1);
    expect(result.sales.map(sale => sale.id)).toEqual([sales.sale3.id]);
    expect(result.revenueCents).toBe(11_600);
    expect(result.byPaymentMethod).toEqual([
      expect.objectContaining({ method: "transfer", amountCents: 11_600, count: 1 }),
    ]);
    expect(result.byCategory).toEqual([
      expect.objectContaining({ qty: 1, revenueCents: 10_000 }),
    ]);
    expect(result.topProducts[0]).toMatchObject({ qty: 1, revenueCents: 10_000 });
    expect(result.averageTicketCents).toBe(11_600);
    expect(result.approximateProfitLabel).toBe("Utilidad aproximada");
  });

  it("cajera NO ve otro turno, otro cajero ni turnos cerrados propios", async () => {
    const { client, shifts } = seedScenario();
    const cashier = callerFor(client, CASHIER_1);

    for (const call of [
      () => cashier.reports.sales.list({ now: T8, shiftId: shifts.shift2.id }),
      () => cashier.reports.sales.list({ now: T8, shiftId: shifts.shift1.id }),
      () => cashier.reports.sales.list({ now: T8, cashierId: CASHIER_2.id }),
      () => cashier.reports.shift.summary({ now: T8, shiftId: shifts.shift2.id }),
      () => cashier.reports.sales.csv({ now: T8, shiftId: shifts.shift2.id }),
    ]) {
      await expect(call()).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
    }

    const options = await cashier.reports.shift.list();
    expect(options.shifts).toHaveLength(1);
    expect(options.cashiers.map(cashierOption => cashierOption.id)).toEqual([CASHIER_1.id]);
  });

  it("cajera NO ve umbrales, señales de fraude ni auditoría", async () => {
    const { client } = seedScenario();
    const cashier = callerFor(client, CASHIER_1);

    for (const call of [
      () => cashier.reports.admin.thresholds.get(),
      () => cashier.reports.admin.thresholds.set({
        commandId: nextCommand("cmd-denied"),
        laborTargetMin: 25,
        laborTargetMax: 35,
        lowStockDefault: 5,
        cashDifferencePercent: 5,
        cashDifferenceCents: 10_000,
        maxDiscountPercent: 20,
        maxDiscountCents: 5_000,
        fraudSignalsEnabled: true,
      }),
      () => cashier.reports.admin.fraudSignals.list(),
      () => cashier.reports.admin.fraudSignals.entries({ ids: ["entry-1"] }),
      () => cashier.reports.admin.audit.list(),
      () => cashier.reports.admin.audit.csv(),
      () => cashier.reports.admin.fraudSignals.csv(),
      () => cashier.reports.thresholds.get(),
      () => cashier.reports.audit.list(),
    ]) {
      await expect(call()).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
    }
  });

  it("admin ve todos los turnos, cajeros, filtros y umbrales", async () => {
    const { client, shifts } = seedScenario();
    const admin = callerFor(client);

    const all = await admin.reports.sales.list({ now: T8 });
    expect(all.salesCount).toBe(3);
    expect(all.revenueCents).toBe(46_400);
    expect(all.averageTicketCents).toBe(15_467);
    expect(all.byPaymentMethod.map(item => item.method)).toEqual(
      expect.arrayContaining(["cash", "card", "transfer"]),
    );
    expect(all.byPaymentMethod.find(item => item.method === "cash")?.amountCents).toBe(23_200);
    expect(all.byCategory[0]).toMatchObject({ qty: 4, revenueCents: 40_000, costCents: 12_000 });
    expect(all.productsSold[0]).toMatchObject({ qty: 4, revenueCents: 40_000 });
    expect(all.approximateProfitCents).toBe(34_400);

    const byCashier = await admin.reports.sales.list({ now: T8, cashierId: CASHIER_2.id });
    expect(byCashier.salesCount).toBe(1);
    expect(byCashier.sales[0]?.employeeId).toBe(CASHIER_2.id);

    const byShift = await admin.reports.sales.list({ now: T8, shiftId: shifts.shift2.id });
    expect(byShift.salesCount).toBe(1);
    expect(byShift.cashSummary).toMatchObject({
      shiftId: shifts.shift2.id,
      openingFloatCents: 5_000,
      expectedCashCents: 5_000,
      countedCashCents: 5_000,
      differenceCents: 0,
    });

    const byPayment = await admin.reports.sales.list({ now: T8, paymentMethod: "cash" });
    expect(byPayment.salesCount).toBe(1);
    expect(byPayment.revenueCents).toBe(23_200);

    const byDate = await admin.reports.sales.list({ from: T3, to: T5, now: T8 });
    expect(byDate.salesCount).toBe(1);
    expect(byDate.sales[0]?.id).toBeTruthy();

    const thresholds = await admin.reports.admin.thresholds.get();
    expect(thresholds).toMatchObject({
      laborTargetMin: 25,
      laborTargetMax: 35,
      lowStockDefault: 5,
      cashDifferencePercent: 5,
      cashDifferenceCents: 10_000,
      maxDiscountPercent: 20,
      maxDiscountCents: 5_000,
      fraudSignalsEnabled: true,
    });
  });

  it("filtros por rango de fechas usan el reloj inyectado", async () => {
    const { client } = seedScenario();
    const admin = callerFor(client);

    const morning = await admin.reports.sales.list({
      from: "2026-12-18T09:00:00.000Z",
      to: "2026-12-18T11:00:00.000Z",
      now: T8,
    });
    expect(morning.salesCount).toBe(1);
    expect(morning.revenueCents).toBe(23_200);

    const afternoon = await admin.reports.sales.list({
      from: "2026-12-18T12:00:00.000Z",
      to: "2026-12-18T15:00:00.000Z",
      now: T8,
    });
    expect(afternoon.salesCount).toBe(1);
    expect(afternoon.revenueCents).toBe(11_600);

    await expect(
      admin.reports.sales.list({ from: T5, to: T3, now: T8 }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
  });

  it("pagina el listado de ventas de 50 en 50 y respeta pageSize", async () => {
    const { client } = seedScenario();
    const admin = callerFor(client);

    const first = await admin.reports.sales.list({ now: T8, page: 1, pageSize: 2 });
    expect(first.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2, hasMore: true });
    expect(first.sales).toHaveLength(2);
    const second = await admin.reports.sales.list({ now: T8, page: 2, pageSize: 2 });
    expect(second.sales).toHaveLength(1);
    expect(second.pagination).toEqual({ page: 2, pageSize: 2, total: 3, totalPages: 2, hasMore: false });

    const defaults = await admin.reports.sales.list({ now: T8 });
    expect(defaults.pagination.pageSize).toBe(50);
  });

  it("ventas fuera del turno no suman al esperado del corte (F2-05)", async () => {
    const client = createClient();
    const { product } = seedCatalog(client);
    const shift = open(client, CASHIER_1, T0, 10_000);
    sell(client, CASHIER_1, product.id, { at: T1, qty: 2, paymentMethod: "cash" });
    close(client, CASHIER_1, T2, 33_200);
    // Venta posterior al cierre, en un turno nuevo: no pertenece al turno anterior.
    open(client, CASHIER_1, T3, 0);
    sell(client, CASHIER_1, product.id, { at: T3, qty: 1, paymentMethod: "cash" });

    const admin = callerFor(client);
    const report = await admin.reports.sales.list({ shiftId: shift.id, now: T4 });
    expect(report.salesCount).toBe(1);
    expect(report.revenueCents).toBe(23_200);
    expect(report.cashSummary).toMatchObject({
      expectedCashCents: 33_200,
      countedCashCents: 33_200,
      differenceCents: 0,
    });
    expect(report.sales.map(sale => sale.id)).toHaveLength(1);

    const csv = await admin.reports.sales.csv({ shiftId: shift.id, now: T4, dataset: "cash" });
    expect(csv.csv).toContain("33200");
    expect(csv.csv).not.toContain("11600");
  });

  it("CSV operativo incluye ventas, métodos, productos y corte con BOM y escaping RFC 4180", async () => {
    const { client } = seedScenario();
    const admin = callerFor(client);

    const salesCsv = await admin.reports.sales.csv({ now: T8, dataset: "sales" });
    expect(salesCsv.csv.charCodeAt(0)).toBe(0xfeff);
    expect(salesCsv.csv).toContain("\r\n");
    expect(salesCsv.csv.split("\r\n")[0]).toContain("folio,fecha,turno_id,cajero_id,metodo_pago");
    expect(salesCsv.csv).toContain("VTA-");
    expect(salesCsv.csv).toContain("utilidad_aproximada_centavos");
    expect(salesCsv.count).toBe(3);

    const paymentsCsv = await admin.reports.sales.csv({ now: T8, dataset: "payments" });
    expect(paymentsCsv.csv.charCodeAt(0)).toBe(0xfeff);
    expect(paymentsCsv.csv).toContain("Efectivo");
    expect(paymentsCsv.csv).toContain("Tarjeta");
    expect(paymentsCsv.csv).toContain("Transferencia");

    const productsCsv = await admin.reports.sales.csv({ now: T8, dataset: "products" });
    expect(productsCsv.csv.charCodeAt(0)).toBe(0xfeff);
    expect(productsCsv.csv).toContain('"Café ñ, especial ""Don José"""');
    expect(productsCsv.csv).toContain("Café y \"Postres\", ñ".replace(/"/g, '""'));
    expect(productsCsv.csv).toContain("utilidad_aproximada_centavos");
    expect(productsCsv.count).toBe(1);

    const cashCsv = await admin.reports.sales.csv({ now: T8, dataset: "cash" });
    expect(cashCsv.csv.charCodeAt(0)).toBe(0xfeff);
    expect(cashCsv.csv).toContain("efectivo_esperado_centavos");
    expect(cashCsv.csv).toContain("33200");
    expect(cashCsv.csv).toContain("diferencia_centavos");
  });

  it("CSV de auditoría es solo admin, conserva BOM/CRLF y redacta secretos", async () => {
    const client = createClient();
    recordAudit(client, {
      module: "personal",
      entity: "employee",
      entityId: "emp-9",
      action: "update",
      detail: 'Ajuste ñ, "comillas", coma',
      previousValue: { name: "Antes", pin: "9999", pin_hash: "secreto-hash" },
      newValue: { name: "José", token: "tok-secreto" },
      createdAt: T1,
    }, { id: "emp-otro", name: 'Ana "La Jefa", S.A.' });
    const admin = callerFor(client);
    const cashier = callerFor(client, CASHIER_1);

    await expect(cashier.reports.admin.audit.csv({})).rejects.toMatchObject({
      cause: { code: "PERMISSION_DENIED" },
    });

    const file = await admin.reports.admin.audit.csv({});
    expect(file.csv.charCodeAt(0)).toBe(0xfeff);
    expect(file.csv).toContain("\r\n");
    expect(file.csv).toContain('""La Jefa""');
    expect(file.csv).toContain("Ajuste ñ");
    expect(file.csv).toContain("comillas");
    expect(file.csv).toContain("coma");
    for (const secret of ["9999", "pin_hash", "secreto-hash", "tok-secreto"]) {
      expect(file.csv.toLowerCase()).not.toContain(secret.toLowerCase());
    }

    const exportAudit = client.connection
      .prepare("SELECT actor_id, action, entity_id FROM audit_log WHERE module = 'reportes' AND action = 'export'")
      .get() as { actor_id: string; action: string; entity_id: string } | undefined;
    expect(exportAudit).toMatchObject({ actor_id: ADMIN.id, action: "export", entity_id: "admin_audit" });
  });

  it("la etiqueta utilidad aproximada y su explicación están en respuesta y UI", async () => {
    const { client } = seedScenario();
    const report = await callerFor(client).reports.sales.list({ now: T8 });
    expect(report.approximate).toBe(true);
    expect(report.approximateProfitLabel).toBe("Utilidad aproximada");
    expect(report.profitDisclaimer).toContain("aproximado");
    expect(report.profitDisclaimer).toContain("mermas");
    expect(report.profitDisclaimer).toContain("gastos fijos");

    const uiSource = readFileSync(join(process.cwd(), "client/src/pages/Reports/index.tsx"), "utf8");
    expect(uiSource).toContain("report.approximateProfitLabel");
    expect(uiSource).toContain("report.profitDisclaimer");
    const settingsSource = readFileSync(join(process.cwd(), "client/src/pages/Settings/sections/ReportsSection.tsx"), "utf8");
    expect(settingsSource).toContain("Señales de fraude");
    expect(settingsSource).toContain("Diferencia de caja tolerable");
  });

  it("umbrales configurables validan, advierten y persisten", async () => {
    const client = createClient();
    const admin = callerFor(client);

    await expect(
      admin.reports.admin.thresholds.set({
        commandId: nextCommand("cmd-bad-min"),
        laborTargetMin: 40,
        laborTargetMax: 30,
        lowStockDefault: 5,
        cashDifferencePercent: 5,
        cashDifferenceCents: 10_000,
        maxDiscountPercent: 20,
        maxDiscountCents: 5_000,
        fraudSignalsEnabled: true,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      admin.reports.admin.thresholds.set({
        commandId: nextCommand("cmd-bad-pct"),
        laborTargetMin: 25,
        laborTargetMax: 35,
        lowStockDefault: 5,
        cashDifferencePercent: 101,
        cashDifferenceCents: 10_000,
        maxDiscountPercent: 20,
        maxDiscountCents: 5_000,
        fraudSignalsEnabled: true,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      admin.reports.admin.thresholds.set({
        commandId: nextCommand("cmd-bad-cents"),
        laborTargetMin: 25,
        laborTargetMax: 35,
        lowStockDefault: 5,
        cashDifferencePercent: 5,
        cashDifferenceCents: 10_000,
        maxDiscountPercent: 20,
        maxDiscountCents: -1,
        fraudSignalsEnabled: true,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });

    await admin.reports.admin.thresholds.set({
      commandId: nextCommand("cmd-warn"),
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
      cashDifferencePercent: 8,
      cashDifferenceCents: 12_000,
      maxDiscountPercent: 15,
      maxDiscountCents: 4_000,
      fraudSignalsEnabled: false,
    });
    const saved = await admin.reports.admin.thresholds.get();
    expect(saved).toMatchObject({
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
      cashDifferencePercent: 8,
      cashDifferenceCents: 12_000,
      maxDiscountPercent: 15,
      maxDiscountCents: 4_000,
      fraudSignalsEnabled: false,
    });
    expect(saved.warnings.length).toBeGreaterThan(0);
  });

  it("cambiar umbrales o desactivar señales afecta las señales de fraude de F3-06", async () => {
    const client = createClient();
    const cashRow = recordAudit(client, {
      module: "caja",
      entity: "shift",
      entityId: "shift-1",
      action: "close",
      newValue: { status: "closed", counted_cash_cents: 115_000, expected_cash_cents: 100_000, difference_cents: 15_000 },
      createdAt: T1,
    });
    recordAudit(client, {
      module: "ventas",
      entity: "sale",
      entityId: "sale-1",
      action: "discount",
      newValue: { discount_cents: 6_000, total_cents: 20_000 },
      createdAt: T2,
    });
    const admin = callerFor(client);

    const initial = await admin.reports.admin.fraudSignals.list({ from: "2026-12-18", to: "2026-12-18" });
    expect(initial.enabled).toBe(true);
    expect(initial.signals.map(signal => signal.type)).toEqual(
      expect.arrayContaining(["cash_difference", "discount_anomalous"]),
    );
    const cashSignal = initial.signals.find(signal => signal.type === "cash_difference");
    expect(cashSignal?.entryIds).toEqual([cashRow.id]);
    const entries = await admin.reports.admin.fraudSignals.entries({ ids: [cashRow.id] });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: cashRow.id, module: "caja", action: "close" });

    await admin.reports.admin.thresholds.set({
      commandId: nextCommand("cmd-threshold-high"),
      laborTargetMin: 25,
      laborTargetMax: 35,
      lowStockDefault: 5,
      cashDifferencePercent: 50,
      cashDifferenceCents: 500_000,
      maxDiscountPercent: 50,
      maxDiscountCents: 100_000,
      fraudSignalsEnabled: true,
    });
    const relaxed = await admin.reports.admin.fraudSignals.list({ from: "2026-12-18", to: "2026-12-18" });
    expect(relaxed.signals.map(signal => signal.type)).not.toContain("cash_difference");
    expect(relaxed.signals.map(signal => signal.type)).not.toContain("discount_anomalous");

    await admin.reports.admin.thresholds.set({
      commandId: nextCommand("cmd-threshold-off"),
      laborTargetMin: 25,
      laborTargetMax: 35,
      lowStockDefault: 5,
      cashDifferencePercent: 5,
      cashDifferenceCents: 10_000,
      maxDiscountPercent: 20,
      maxDiscountCents: 5_000,
      fraudSignalsEnabled: false,
    });
    const disabled = await admin.reports.admin.fraudSignals.list({ from: "2026-12-18", to: "2026-12-18" });
    expect(disabled).toMatchObject({ enabled: false, total: 0, signals: [] });
  });

  it("exportaciones operativas quedan auditadas sin secretos", async () => {
    const { client } = seedScenario();
    const admin = callerFor(client);

    await admin.reports.sales.csv({ now: T8, dataset: "sales" });
    await admin.reports.sales.csv({ now: T8, dataset: "products" });
    const rows = client.connection
      .prepare("SELECT actor_id, entity_id FROM audit_log WHERE module = 'reportes' AND action = 'export' ORDER BY rowid")
      .all() as Array<{ actor_id: string; entity_id: string }>;
    expect(rows).toEqual([
      { actor_id: ADMIN.id, entity_id: "operational_sales" },
      { actor_id: ADMIN.id, entity_id: "operational_products" },
    ]);
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toMatch(/pin|token/i);
  });

  it("admin puede exportar y paginar la auditoría, incluso con caracteres especiales", async () => {
    const { client } = seedScenario();
    const admin = callerFor(client);

    for (let index = 0; index < 52; index += 1) {
      recordAudit(client, {
        module: "ventas",
        entity: "sale",
        entityId: `sale-${index}`,
        action: "create",
        detail: `Venta de prueba ${index}`,
        createdAt: T1,
      });
    }
    // Hay entradas previas de la siembra; la página debe respetar pageSize 50.
    const page = await admin.reports.admin.audit.list({ page: 1, pageSize: 50 });
    expect(page.pageSize).toBe(50);
    expect(page.entries).toHaveLength(50);
    expect(page.total).toBeGreaterThan(50);
    expect(page.totalPages).toBe(Math.ceil(page.total / 50));
    const second = await admin.reports.admin.audit.list({ page: 2, pageSize: 50 });
    expect(second.entries.length).toBeGreaterThan(0);
    expect(second.entries[0]?.id).not.toBe(page.entries[0]?.id);
  });
});
