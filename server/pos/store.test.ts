import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPin, LocalPosStore } from "./store";
import { percentOfCents, sumCents } from "../../shared/money";
import type { PosTransaction } from "../db/client";
import { createPrinter, setPrinterRoute, setSetting } from "../modules/configuracion/service";
import { PrintJobsRepo } from "../modules/impresion/repo";
import { hashSessionToken } from "../modules/acceso/service";
import { getOpenAttendance } from "../modules/personal/service";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec: (sql: string) => void; prepare: (sql: string) => { get: () => unknown; run: (...params: unknown[]) => unknown }; close: () => void };
};

function legacyHashPinForTest(pin: string) {
  return createHash("sha256").update(`uastasi-local-pos:${pin}`).digest("hex");
}

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const PRINT_CONTEXT = { actorId: "emp-admin", actorName: "Administrador", updatedAt: "2026-12-18T20:00:00.000Z" };
const DRAWER_PULSE = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

type StoreInternals = {
  client: {
    connection: {
      prepare: (sql: string) => { all: (...params: unknown[]) => unknown[]; get: (...params: unknown[]) => unknown; run: (...params: unknown[]) => unknown };
    };
    withTransaction: <T>(fn: (tx: PosTransaction) => T) => T;
  };
};

type PrintJobRow = {
  printer_id: string;
  document_type: string;
  document_id: string;
  command_id: string;
  payload_json: string;
  status: string;
};

function storeClient(store: LocalPosStore) {
  return (store as unknown as StoreInternals).client;
}

function configurePrinters(store: LocalPosStore, stations: Array<"kitchen" | "bar" | "cashier" | "expo">) {
  const client = storeClient(store);
  // `printer_routes.category_id` referencia `categories` (dueño: Catálogo) aunque la ruta sea base (NULL).
  client.connection.prepare("CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY)").run();
  client.withTransaction(tx => {
    for (const station of stations) {
      const printerId = `imp-${station}`;
      createPrinter(tx, { ...PRINT_CONTEXT, id: printerId, name: `Impresora ${station}`, ipAddress: "192.168.1.50", station, codepage: "PC858" });
      setPrinterRoute(tx, { ...PRINT_CONTEXT, station, printerId, priority: 0, categoryId: null });
    }
  });
}

function printJobs(store: LocalPosStore, commandId?: string): PrintJobRow[] {
  const db = storeClient(store).connection;
  const sql = "SELECT printer_id, document_type, document_id, command_id, payload_json, status FROM print_jobs";
  const rows = commandId
    ? db.prepare(`${sql} WHERE command_id = ?`).all(commandId)
    : db.prepare(sql).all();
  return rows as PrintJobRow[];
}

function jobPayload(job: PrintJobRow) {
  return JSON.parse(job.payload_json) as { bytesBase64: string; textPreview: string };
}

const tempDirectories: string[] = [];
const openedStores: LocalPosStore[] = [];

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-pos-"));
  tempDirectories.push(directory);
  const store = new LocalPosStore(join(directory, "pos.json"));
  openedStores.push(store);
  store.initialize();
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, { businessName: "Restaurante de prueba", profile: "restaurant", taxRate: 0.16, deliveryFee: 0, adminPin: "1234", staff: [{ name: "María Caja", role: "cashier", pin: "2222", hourlyRate: 5.5 }, { name: "Luca Cocina", role: "kitchen", pin: "4444", hourlyRate: 5.2 }] });
  store.saveEmployee(admin.employee.id, { name: "Pedro Mesero", role: "waiter", hourlyRate: 4.5, pin: "3333" });
  store.saveEmployee(admin.employee.id, { name: "Rita Reparto", role: "courier", hourlyRate: 4.8, pin: "5555" });
  return store;
}

afterEach(async () => {
  // En Windows los archivos WAL de SQLite quedan bloqueados mientras la base está abierta;
  // se cierran los stores antes de limpiar y se tolera el residual de temporales.
  for (const store of openedStores.splice(0)) store.close();
  const { rm } = await import("node:fs/promises");
  await Promise.all(tempDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined)));
});

function createPayableTable(price: number, taxRate: number) {
  const store = createStore();
  const { id: adminId } = store.authenticate("1234").employee;
  const { id: cashierId } = store.authenticate("2222").employee;
  const { settings, products, tables } = store.publicState();
  store.configureBusiness(adminId, {
    businessName: settings.businessName,
    profile: settings.profile,
    taxRate,
    deliveryFee: 0,
  });
  const product = products.find(item => item.type === "sellable")!;
  store.saveProduct(adminId, { ...product, price });
  const tableId = tables[0]!.id;
  store.createOrder(cashierId, { origin: "table", tableId, items: [{ productId: product.id, qty: 1 }] });
  return { store, cashierId, tableId };
}

function persistedPayload(store: LocalPosStore) {
  return store.getDatabaseClient().connection
    .prepare("SELECT payload FROM pos_state WHERE id = 1").get()?.payload;
}

function inventoryFixture() {
  const store = createStore();
  const { id: adminId } = store.authenticate("1234").employee;
  const product = store.publicState().products.find(item => item.type === "sellable")!;
  return { store, adminId, product };
}

describe("Cobros de mesa", () => {
  it("registra solo el importe exacto en efectivo y lo suma al corte", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    store.openShift(cashierId, 5);
    const sale = store.checkoutTable(cashierId, tableId, "cash");

    expect(sale.payments).toEqual([{ method: "cash", amountCents: 1000 }]);
    expect(store.closeShift(cashierId, 15)).toMatchObject({
      expectedCents: 1500,
      shift: { differenceCents: 0 },
    });
  });

  for (const { label, amount } of [
    { label: "subpago de un centavo", amount: 9.99 },
    { label: "sobrepago de un centavo en efectivo", amount: 10.01 },
  ]) {
    it(`rechaza ${label} en el desglose mixto y no persiste el cobro`, () => {
      const { store, cashierId, tableId } = createPayableTable(10, 0);
      const before = persistedPayload(store);

      expect(() => store.checkoutTable(cashierId, tableId, "mixed", [{ method: "cash", amount }]))
        .toThrow("El desglose de pago no coincide con el total de la venta.");
      expect(store.publicState().sales).toHaveLength(0);
      expect(persistedPayload(store)).toBe(before);
    });
  }

  it("redondea medio centavo de IVA a un centavo en la venta", () => {
    const { store, cashierId, tableId } = createPayableTable(0.1, 0.05);
    const sale = store.checkoutTable(cashierId, tableId, "cash");

    expect(sale).toMatchObject({ subtotalCents: 10, taxCents: 1, totalCents: 11 });
    expect(sale.payments).toEqual([{ method: "cash", amountCents: 11 }]);
  });

  it("rechaza aportaciones negativas o inválidas y conserva la orden sin mutar", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    const before = persistedPayload(store);

    expect(() => store.checkoutTable(cashierId, tableId, "mixed", [
      { method: "cash", amount: 0 },
      { method: "card", amount: Number.NaN },
      { method: "transfer", amount: -1 },
      { method: "card", amount: 10, label: "  Persona 1  " },
    ])).toThrow(/INVALID_PAYMENT_SPLIT/);

    expect(store.publicState().sales).toHaveLength(0);
    expect(store.publicState().orders[0]?.paymentStatus).toBe("unpaid");
    expect(store.publicState().tables.find(table => table.id === tableId)?.status).toBe("occupied");
    expect(persistedPayload(store)).toBe(before);
  });

  it("pago exacto en efectivo: entregado = asignado y vuelto cero (F2-17)", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    const sale = store.checkoutTable(cashierId, tableId, "cash");

    expect(sale).toMatchObject({
      totalCents: 1000,
      cashAssignedCents: 1000,
      cashTenderedCents: 1000,
    });
    expect(store.publicState().sales[0]).toMatchObject({
      cashAssignedCents: 1000,
      cashTenderedCents: 1000,
    });
  });

  it("sobrepago en efectivo: guarda entregado y calcula el vuelto en centavos (F2-17)", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    const sale = store.checkoutTable(cashierId, tableId, "cash", undefined, undefined, 2000);

    expect(sale.cashAssignedCents).toBe(1000);
    expect(sale.cashTenderedCents).toBe(2000);
    expect(sale.cashTenderedCents - sale.cashAssignedCents).toBe(1000);
    expect(store.publicState().sales[0]).toMatchObject({
      cashAssignedCents: 1000,
      cashTenderedCents: 2000,
    });
  });

  it("subpago en efectivo: rechaza sin cambiar orden, mesa, venta ni blob y permite reintentar (F2-17)", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    const before = persistedPayload(store);

    expect(() =>
      store.checkoutTable(cashierId, tableId, "cash", undefined, undefined, 999),
    ).toThrow(/INSUFFICIENT_CASH_TENDERED/);
    expect(store.publicState().sales).toHaveLength(0);
    expect(store.publicState().orders[0]?.paymentStatus).toBe("unpaid");
    expect(store.publicState().tables.find(table => table.id === tableId)?.status).toBe("occupied");
    expect(persistedPayload(store)).toBe(before);

    const sale = store.checkoutTable(cashierId, tableId, "cash", undefined, undefined, 1500);
    expect(sale.totalCents).toBe(1000);
    expect(sale.cashTenderedCents).toBe(1500);
    expect(store.publicState().sales).toHaveLength(1);
    expect(store.publicState().orders[0]?.paymentStatus).toBe("paid");
  });

  it("un desglose inválido deja la orden sin cambios y el reintento válido cobra una sola vez (F2-17)", () => {
    const { store, cashierId, tableId } = createPayableTable(10, 0);
    const before = persistedPayload(store);

    expect(() =>
      store.checkoutTable(cashierId, tableId, "mixed", [{ method: "cash", amount: 6 }]),
    ).toThrow("El desglose de pago no coincide con el total de la venta.");
    expect(store.publicState().sales).toHaveLength(0);
    expect(store.publicState().orders[0]?.paymentStatus).toBe("unpaid");
    expect(persistedPayload(store)).toBe(before);

    const sale = store.checkoutTable(cashierId, tableId, "mixed", [
      { method: "cash", amount: 6, label: "  Persona 1  " },
      { method: "card", amount: 4, label: "Persona 2" },
    ]);
    expect(sale.payments).toEqual([
      { method: "cash", amountCents: 600, label: "Persona 1" },
      { method: "card", amountCents: 400, label: "Persona 2" },
    ]);
    expect(sale.cashAssignedCents).toBe(600);
    expect(sale.cashTenderedCents).toBe(600);
    expect(store.publicState().sales).toHaveLength(1);
    expect(store.publicState().orders[0]?.paymentStatus).toBe("paid");
  });

  it("subpago en delivery no marca el pedido como pagado (F2-17)", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    const created = store.createOrder(cashier.employee.id, {
      origin: "delivery",
      customerName: "Cliente subpago",
      phone: "5550000000",
      address: "Calle 1",
      items: [{ productId: product.id, qty: 1 }],
    });
    const before = persistedPayload(store);

    expect(() =>
      store.checkoutDelivery(cashier.employee.id, created.deliveryId!, "cash", undefined, undefined, 1),
    ).toThrow(/INSUFFICIENT_CASH_TENDERED/);
    expect(store.publicState().sales).toHaveLength(0);
    expect(store.publicState().deliveries[0]?.paymentStatus).toBe("unpaid");
    expect(store.publicState().orders.every(order => order.paymentStatus === "unpaid")).toBe(true);
    expect(persistedPayload(store)).toBe(before);
  });
});

describe("Titularidad del turno (F2-18)", () => {
  it("el cajero titular cierra su propio turno", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    store.openShift(cashier.employee.id, 10);
    const close = store.closeShift(cashier.employee.id, 10);

    expect(close.shift.status).toBe("closed");
    expect(store.publicState().audit.some(entry => entry.detail.includes("Excepción de Admin"))).toBe(false);
  });

  it("un cajero no puede cerrar el turno abierto por otro cajero", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    store.saveEmployee(admin.employee.id, { name: "Segunda Caja", role: "cashier", hourlyRate: 0, pin: "6666" });
    const otherCashier = store.authenticate("6666");
    store.openShift(cashier.employee.id, 10);

    expect(() => store.closeShift(otherCashier.employee.id, 10)).toThrow(/SHIFT_NOT_OWNER/);
    expect(store.publicState().openShift?.status).toBe("open");
    expect(store.publicState().shifts.find(shift => shift.status === "open")?.closedAt).toBeNull();
  });

  it("Admin cierra el turno de un cajero y deja auditoría de la excepción", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    store.openShift(cashier.employee.id, 10);

    const close = store.closeShift(admin.employee.id, 10);
    expect(close.shift.status).toBe("closed");
    expect(
      store.publicState().audit.some(entry => entry.detail.includes("Excepción de Admin")),
    ).toBe(true);
  });

  it("turno legacy sin titular: cajero rechazado, Admin permitido y auditado", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    store.openShift(cashier.employee.id, 10);
    const rawStore = store as unknown as { data: { shifts: Array<{ openedBy: string }> } };
    rawStore.data.shifts[0]!.openedBy = "";

    expect(() => store.closeShift(cashier.employee.id, 10)).toThrow(/SHIFT_NOT_OWNER/);
    expect(store.publicState().openShift?.status).toBe("open");
    const close = store.closeShift(admin.employee.id, 10);
    expect(close.shift.status).toBe("closed");
    expect(
      store.publicState().audit.some(entry => entry.detail.includes("Excepción de Admin")),
    ).toBe(true);
  });
});

describe("Movimientos de inventario", () => {
  it("registra una entrada con actor, motivo y saldo", () => {
    const { store, adminId, product } = inventoryFixture();
    const resultingStock = product.stock + 3;
    store.adjustInventory(adminId, product.id, { qty: 3, reason: "  Recepción  " });

    expect(product.stock).toBe(resultingStock);
    expect(store.publicState().inventoryMovements[0]).toMatchObject({
      productId: product.id, type: "in", qty: 3, reason: "Recepción", resultingStock, employeeId: adminId,
    });
  });

  it("permite una salida que deja el stock en cero", () => {
    const { store, adminId, product } = inventoryFixture();
    const qty = -product.stock;
    store.adjustInventory(adminId, product.id, { qty, reason: "Salida" });

    expect(product.stock).toBe(0);
    expect(store.publicState().inventoryMovements[0]).toMatchObject({
      productId: product.id, type: "out", qty, resultingStock: 0,
    });
  });

  it("rechaza una salida que dejaría stock negativo sin agregar movimiento", () => {
    const { store, adminId, product } = inventoryFixture();
    const stock = product.stock;
    const before = store.publicState().inventoryMovements;

    expect(() => store.adjustInventory(adminId, product.id, { qty: -stock - 1, reason: "Salida" }))
      .toThrow("El ajuste dejaría stock negativo.");
    expect(product.stock).toBe(stock);
    expect(store.publicState().inventoryMovements).toEqual(before);
  });

  it("registra el ajuste por conteo pero no duplica el movimiento al guardar el mismo stock", () => {
    const { store, adminId, product } = inventoryFixture();
    const resultingStock = product.stock - 2;
    store.saveProduct(adminId, { ...product, stock: resultingStock });
    const after = store.publicState().inventoryMovements;

    expect(after[0]).toMatchObject({ productId: product.id, type: "adjustment", qty: -2, resultingStock });
    store.saveProduct(adminId, { ...product, stock: resultingStock });
    expect(store.publicState().inventoryMovements).toEqual(after);
  });

  it("rechaza una salida sin motivo sin modificar el stock", () => {
    const { store, adminId, product } = inventoryFixture();
    const stock = product.stock;
    const before = persistedPayload(store);

    expect(() => store.adjustInventory(adminId, product.id, { qty: -1, reason: " " }))
      .toThrow("Indica un ajuste y un motivo válidos.");
    expect(product.stock).toBe(stock);
    expect(persistedPayload(store)).toBe(before);
  });
});

describe("LocalPosStore", () => {
  it("bloquea estaciones hasta completar la instalación y reemplazar el PIN inicial", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-first-run-"));
    tempDirectories.push(directory);
    const store = new LocalPosStore(join(directory, "pos.json"));
    openedStores.push(store);
    store.initialize();
    const admin = store.authenticate("1234");

    expect(store.publicState().settings.setupCompleted).toBe(false);
    expect(() => store.authenticate("3333")).toThrow("PIN inválido");
    expect(() => store.createOrder(admin.employee.id, { origin: "direct", items: [{ productId: store.publicState().products[0]!.id, qty: 1 }] })).toThrow("Completa la activación inicial");
    store.completeInitialSetup(admin.employee.id, { businessName: "Nuevo local", profile: "cafe", taxRate: 0.16, deliveryFee: 0, adminPin: "9876", staff: [{ name: "Caja inicial", role: "cashier", pin: "4321" }, { name: "Cocina inicial", role: "kitchen", pin: "6789" }] });

    expect(() => store.authenticate("1234")).toThrow("PIN inválido");
    expect(store.authenticate("9876").employee.role).toBe("admin");
  });

  it("autentica empleados por PIN y registra asistencia al iniciar sesión", () => {
    const store = createStore();
    const session = store.authenticate("3333");
    const state = store.publicState();

    expect(session.employee.role).toBe("waiter");
    expect(state.attendance.some(entry => entry.employeeId === session.employee.id && !entry.checkOut)).toBe(true);
  });

  it("usa sal aleatoria por empleado y migra hashes legacy al iniciar sesión", () => {
    const store = createStore();
    // Un PIN legado sha256 (sin sal) debe seguir entrando y quedar migrado a scrypt2.
    const employees = store.publicState().employees;
    const waiterId = employees.find(employee => employee.role === "waiter")!.id;
    const rawStore = store as unknown as { data: { employees: Array<{ id: string; pinHash: string }> } };
    rawStore.data.employees.find(employee => employee.id === waiterId)!.pinHash = legacyHashPinForTest("3333");
    expect(store.publicState().server.legacyPins).toBeGreaterThan(0);

    const migrated = store.authenticate("3333");
    const after = store.publicState();
    expect(migrated.employee.id).toBe(waiterId);
    expect(after.server.legacyPins).toBe(0);
    expect(rawStore.data.employees.find(employee => employee.id === waiterId)!.pinHash.startsWith("scrypt2:")).toBe(true);
    expect(hashPin("1234")).not.toBe(hashPin("1234"));
  });

  it("excluye del corte las ventas cobradas fuera de la ventana del turno", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const state = store.publicState();
    const product = state.products.find(item => item.type === "sellable")!;
    const table = state.tables[1]!;
    // Venta cobrada ANTES de abrir el turno: no debe sumarse al efectivo esperado.
    store.createOrder(cashier.employee.id, { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    store.checkoutTable(cashier.employee.id, table.id, "cash");
    const rawStore = store as unknown as { data: { sales: Array<{ createdAt: string }> } };
    rawStore.data.sales[0]!.createdAt = new Date(Date.now() - 60_000).toISOString();
    store.openShift(cashier.employee.id, 100);
    const close = store.closeShift(cashier.employee.id, 100);
    expect(close.expectedCents).toBe(10000);
  });

  it("divide una comanda de mesa entre cocina y bar, descuenta inventario y permite cobrarla", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const before = store.publicState();
    const kitchenProduct = before.products.find(product => product.station === "kitchen")!;
    const barProduct = before.products.find(product => product.station === "bar")!;
    const kitchenStock = kitchenProduct.stock;
    const barStock = barProduct.stock;

    store.createOrder(cashier.employee.id, {
      origin: "table", tableId: before.tables[0]!.id,
      items: [{ productId: kitchenProduct.id, qty: 1 }, { productId: barProduct.id, qty: 2 }],
    });
    const afterOrder = store.publicState();

    expect(afterOrder.orders.filter(order => order.tableId === before.tables[0]!.id)).toHaveLength(2);
    expect(afterOrder.tables[0]?.status).toBe("occupied");
    expect(afterOrder.products.find(product => product.id === kitchenProduct.id)?.stock).toBe(kitchenStock - 1);
    expect(afterOrder.products.find(product => product.id === barProduct.id)?.stock).toBe(barStock - 2);

    store.checkoutTable(cashier.employee.id, before.tables[0]!.id, "cash");
    const afterPayment = store.publicState();
    expect(afterPayment.sales).toHaveLength(1);
    expect(afterPayment.tables[0]?.status).toBe("free");
  });

  it("impide que un rol de cocina emita órdenes de venta", () => {
    const store = createStore();
    const kitchen = store.authenticate("4444");
    const product = store.publicState().products[0]!;

    expect(() => store.createOrder(kitchen.employee.id, { origin: "direct", items: [{ productId: product.id, qty: 1 }] })).toThrow("No tienes permiso");
  });

  it("registra el cambio de stock al editar y permite dar de baja un producto", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const product = store.publicState().products[0]!;

    store.saveProduct(admin.employee.id, { ...product, stock: product.stock + 3 });
    const afterEdit = store.publicState();
    expect(afterEdit.inventoryMovements[0]).toMatchObject({ productId: product.id, qty: 3, type: "adjustment" });

    store.saveProduct(admin.employee.id, { ...afterEdit.products.find(item => item.id === product.id)!, active: false });
    expect(store.publicState().products.find(item => item.id === product.id)?.active).toBe(false);
  });

  it("permite al administrador crear personal con un PIN local y rol asignado", () => {
    const store = createStore();
    const admin = store.authenticate("1234");

    store.saveEmployee(admin.employee.id, { name: "Ana Servicio", role: "waiter", hourlyRate: 6.25, pin: "6789" });
    const employeeSession = store.authenticate("6789");

    expect(employeeSession.employee).toMatchObject({ name: "Ana Servicio", role: "waiter", hourlyRateCents: 625 });
  });

  it("aplica un perfil de taquería y bloquea mesas desactivadas", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const product = store.publicState().products.find(item => item.type === "sellable")!;

    store.configureBusiness(admin.employee.id, { businessName: "Tacos El Comal", profile: "taqueria", taxRate: 0.16, deliveryFee: 25 });
    const state = store.publicState();

    expect(state.settings).toMatchObject({ businessName: "Tacos El Comal", profile: "taqueria", setupCompleted: true });
    expect(state.settings.features).toMatchObject({ tables: false, delivery: true, pickup: true, barStation: false });
    expect(state.tables).toHaveLength(0);
    expect(() => store.createOrder(admin.employee.id, { origin: "table", tableId: "mesa-no-disponible", items: [{ productId: product.id, qty: 1 }] })).toThrow("no tiene mesas activas");
  });

  it("redirige los productos a bar cuando el perfil de bar no tiene estación de cocina", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const kitchenProduct = store.publicState().products.find(item => item.type === "sellable" && item.station === "kitchen")!;

    store.configureBusiness(admin.employee.id, { businessName: "Bar Horizonte", profile: "bar", taxRate: 0.16, deliveryFee: 0, lanAddress: "192.168.1.50" });
    store.createOrder(admin.employee.id, { origin: "direct", paymentMethod: "cash", items: [{ productId: kitchenProduct.id, qty: 1 }] });
    const state = store.publicState();

    expect(state.settings.features).toMatchObject({ kitchenStation: false, barStation: true, delivery: false });
    expect(state.orders[0]).toMatchObject({ station: "bar", paymentStatus: "paid" });
    expect(state.settings.lanAddress).toBe("192.168.1.50");
  });

  it("transfiere todas las comandas pendientes hacia una mesa libre y deja auditoría", () => {
    const store = createStore();
    const waiter = store.authenticate("3333");
    const state = store.publicState();
    const product = state.products.find(item => item.type === "sellable")!;
    const source = state.tables[0]!;
    const destination = state.tables[1]!;

    store.createOrder(waiter.employee.id, { origin: "table", tableId: source.id, items: [{ productId: product.id, qty: 1 }] });
    store.transferTable(waiter.employee.id, source.id, destination.id);
    const after = store.publicState();

    expect(after.orders.find(order => order.tableId === destination.id)).toBeTruthy();
    expect(after.tables.find(table => table.id === source.id)?.status).toBe("free");
    expect(after.audit[0]).toMatchObject({ event: "MESA" });
  });

  it("conserva la venta pagada de delivery para imprimir su ticket operativo", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const product = store.publicState().products.find(item => item.type === "sellable")!;

    const created = store.createOrder(cashier.employee.id, { origin: "delivery", customerName: "Cliente ticket", phone: "5550000000", address: "Calle 1", items: [{ productId: product.id, qty: 1 }] });
    store.checkoutDelivery(cashier.employee.id, created.deliveryId!, "cash");
    const state = store.publicState();

    expect(state.sales[0]?.orderIds).toEqual(expect.arrayContaining(created.orderIds));
    expect(state.deliveries[0]).toMatchObject({ paymentStatus: "paid", paymentMethod: "cash" });
  });

  it("normaliza precio y costo a centavos enteros con half-up al guardar catálogo", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const product = store.saveProduct(admin.employee.id, {
      name: "Producto centavos",
      sku: "CEN-001",
      type: "sellable",
      category: "Platos fuertes",
      price: 19.995,
      cost: 2.675,
      stock: 5,
      minStock: 1,
      station: "kitchen",
      active: true,
      emoji: "🍽️",
      recipe: [],
    });

    expect(product.priceCents).toBe(2000);
    expect(product.costCents).toBe(268);
    expect(Number.isInteger(product.priceCents)).toBe(true);
    expect(Number.isInteger(product.costCents)).toBe(true);
    const persisted = store.publicState().products.find(item => item.id === product.id)!;
    expect(persisted.priceCents).toBe(2000);
    expect(persisted.costCents).toBe(268);
  });

  it("calcula IVA 16 % sobre $270.00 = $43.20 exacto y pagos mixtos en centavos", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const product = store.saveProduct(admin.employee.id, {
      name: "Banquete 270",
      sku: "IVA-270",
      type: "sellable",
      category: "Platos fuertes",
      price: 270,
      cost: 100,
      stock: 10,
      minStock: 1,
      station: "kitchen",
      active: true,
      emoji: "🍽️",
      recipe: [],
    });
    const table = store.publicState().tables[0]!;
    store.createOrder(cashier.employee.id, {
      origin: "table",
      tableId: table.id,
      items: [{ productId: product.id, qty: 1 }],
    });
    const sale = store.checkoutTable(cashier.employee.id, table.id, "mixed", [
      { method: "cash", amountCents: 27000, label: "Persona 1" },
      { method: "transfer", amountCents: 4320, label: "Persona 2" },
    ]);

    expect(sale.subtotalCents).toBe(27000);
    expect(sale.taxCents).toBe(4320);
    expect(sale.totalCents).toBe(31320);
    const paymentCents = sale.payments.map(payment => payment.amountCents);
    expect(paymentCents).toEqual([27000, 4320]);
    expect(paymentCents.every(cents => Number.isInteger(cents))).toBe(true);
    expect(sumCents(paymentCents)).toBe(sale.totalCents);
    const persisted = store.publicState().sales[0]!;
    expect(persisted.taxCents).toBe(4320);
    expect(persisted.totalCents).toBe(31320);
  });

  it("congela precio, costo e IVA por línea y no los altera si el IVA cambia antes de cobrar", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const product = store.saveProduct(admin.employee.id, {
      name: "Producto congelado",
      sku: "FRZ-001",
      type: "sellable",
      category: "Platos fuertes",
      priceCents: 27000,
      costCents: 10000,
      stock: 5,
      minStock: 1,
      station: "kitchen",
      active: true,
      emoji: "🍽️",
      recipe: [],
    });
    const table = store.publicState().tables[0]!;
    store.createOrder(cashier.employee.id, {
      origin: "table",
      tableId: table.id,
      items: [{ productId: product.id, qty: 1 }],
    });
    // Cambio de IVA posterior a la comanda: no debe alterar la línea ya congelada.
    store.configureBusiness(admin.employee.id, {
      businessName: "Restaurante de prueba",
      profile: "restaurant",
      taxRate: 0.08,
      deliveryFee: 0,
    });
    const sale = store.checkoutTable(cashier.employee.id, table.id, "cash");
    expect(sale).toMatchObject({ subtotalCents: 27000, taxCents: 4320, totalCents: 31320 });
    expect(store.publicState().orders[0]!.items[0]).toMatchObject({
      priceCents: 27000,
      costCents: 10000,
      taxRatePct: 16,
    });
  });

  it("persiste el blob moneyVersion 2 solo con campos monetarios enteros en centavos", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    store.openShift(cashier.employee.id, 50);
    store.addCashMovement(cashier.employee.id, { type: "in", amount: 2.5, reason: "Cambio" });
    const state = store.publicState();
    const product = state.products.find(item => item.type === "sellable")!;
    const table = state.tables[0]!;
    store.createOrder(cashier.employee.id, {
      origin: "table",
      tableId: table.id,
      items: [{ productId: product.id, qty: 1 }],
    });
    const taxCentsValue = percentOfCents(product.priceCents, 16);
    const totalCents = product.priceCents + taxCentsValue;
    store.checkoutTable(cashier.employee.id, table.id, "mixed", [
      { method: "cash", amountCents: 500 },
      { method: "card", amountCents: totalCents - 500 },
    ]);

    const blob = JSON.parse(String(persistedPayload(store))) as Record<string, any>;
    expect(blob.moneyVersion).toBe(2);
    expect(blob.settings.deliveryFeeCents).toBe(0);
    expect(blob.settings).not.toHaveProperty("deliveryFee");
    expect(Number.isInteger(blob.employees[0].hourlyRateCents)).toBe(true);
    expect(blob.employees[0]).not.toHaveProperty("hourlyRate");

    const persistedProduct = (blob.products as Array<Record<string, unknown>>).find(
      item => item.id === product.id,
    )!;
    expect(persistedProduct).toMatchObject({
      priceCents: product.priceCents,
      costCents: product.costCents,
    });
    expect(persistedProduct).not.toHaveProperty("price");
    expect(persistedProduct).not.toHaveProperty("cost");

    const persistedOrder = (blob.orders as Array<Record<string, any>>)[0]!;
    const persistedItem = (persistedOrder.items as Array<Record<string, unknown>>)[0]!;
    expect(persistedItem).toMatchObject({
      priceCents: product.priceCents,
      costCents: product.costCents,
      taxRatePct: 16,
    });
    expect(persistedItem).not.toHaveProperty("price");
    expect(persistedItem).not.toHaveProperty("cost");

    const persistedSale = (blob.sales as Array<Record<string, any>>)[0]!;
    expect(persistedSale).toMatchObject({
      subtotalCents: product.priceCents,
      taxCents: taxCentsValue,
      totalCents,
      costCents: product.costCents,
    });
    expect(persistedSale).not.toHaveProperty("total");
    expect(persistedSale).not.toHaveProperty("subtotal");
    expect(persistedSale).not.toHaveProperty("tax");
    expect(persistedSale).not.toHaveProperty("cost");
    for (const payment of persistedSale.payments as Array<Record<string, unknown>>) {
      expect(Number.isInteger(payment.amountCents)).toBe(true);
      expect(payment).not.toHaveProperty("amount");
    }

    const persistedShift = (blob.shifts as Array<Record<string, unknown>>)[0]!;
    expect(persistedShift).toMatchObject({ openingFloatCents: 5000 });
    expect(persistedShift).not.toHaveProperty("openingFloat");
    const persistedMovement = (blob.cashMovements as Array<Record<string, unknown>>)[0]!;
    expect(persistedMovement).toMatchObject({ amountCents: 250 });
    expect(persistedMovement).not.toHaveProperty("amount");
  });

  it("registra el desglose de un cobro mixto y suma solo efectivo al corte", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const state = store.publicState();
    const product = state.products.find(product => product.type === "sellable")!;
    const table = state.tables[0]!;
    store.openShift(cashier.employee.id, 100);
    store.createOrder(cashier.employee.id, { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }] });
    const totalCents = product.priceCents + percentOfCents(product.priceCents, 16);
    const sale = store.checkoutTable(cashier.employee.id, table.id, "mixed", [
      { method: "cash", amountCents: 500 },
      { method: "card", amountCents: totalCents - 500 },
    ]);
    const close = store.closeShift(cashier.employee.id, 105);

    expect(sale).toMatchObject({
      paymentMethod: "mixed",
      totalCents,
      payments: [
        { method: "cash", amountCents: 500 },
        { method: "card", amountCents: totalCents - 500 },
      ],
    });
    expect(close.expectedCents).toBe(10500);
  });

  it("registra aportaciones divididas con efectivo y transferencia en delivery", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const product = store.publicState().products.find(item => item.type === "sellable")!;
    const created = store.createOrder(cashier.employee.id, { origin: "delivery", customerName: "Cuenta dividida", phone: "5550001111", address: "Calle 2", items: [{ productId: product.id, qty: 1 }] });
    const totalCents = product.priceCents + percentOfCents(product.priceCents, 16);
    const sale = store.checkoutDelivery(cashier.employee.id, created.deliveryId!, "mixed", [
      { method: "cash", amountCents: 300, label: "Persona 1" },
      { method: "transfer", amountCents: totalCents - 300, label: "Persona 2" },
    ]);

    expect(sale.payments).toEqual([
      { method: "cash", amountCents: 300, label: "Persona 1" },
      { method: "transfer", amountCents: totalCents - 300, label: "Persona 2" },
    ]);
    expect(store.publicState().deliveries.find(delivery => delivery.id === created.deliveryId)).toMatchObject({ paymentStatus: "paid", paymentMethod: "mixed" });
  });

  it("descuenta los insumos configurados en una receta al crear la comanda", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const initial = store.publicState();
    const burger = initial.products.find(product => product.sku === "PLA-001")!;
    const bread = initial.products.find(product => product.id === "ing-brioche")!;
    const beef = initial.products.find(product => product.id === "ing-beef")!;
    const breadStock = bread.stock;
    const beefStock = beef.stock;

    store.saveRecipe(admin.employee.id, burger.id, [{ ingredientId: bread.id, qty: 2 }, { ingredientId: beef.id, qty: 1 }]);
    store.createOrder(cashier.employee.id, { origin: "direct", items: [{ productId: burger.id, qty: 2 }] });
    const after = store.publicState();

    expect(after.products.find(product => product.id === bread.id)?.stock).toBe(breadStock - 4);
    expect(after.products.find(product => product.id === beef.id)?.stock).toBe(beefStock - 2);
    expect(after.inventoryMovements.some(movement => movement.productId === bread.id && movement.reason === "Consumo por receta")).toBe(true);
  });

  it("crea y restaura un respaldo SQLite del estado operativo", () => {
    const store = createStore();
    const admin = store.authenticate("1234");

    store.configureBusiness(admin.employee.id, { businessName: "Café Respaldo", profile: "cafe", taxRate: 0.16, deliveryFee: 15 });
    const backup = store.createBackup(admin.employee.id);
    store.configureBusiness(admin.employee.id, { businessName: "Bar Temporal", profile: "bar", taxRate: 0.16, deliveryFee: 0 });
    store.restoreBackup(admin.employee.id, backup.fileName);
    const restored = store.publicState();

    expect(store.listBackups().some(item => item.fileName === backup.fileName)).toBe(true);
    expect(restored.settings).toMatchObject({ businessName: "Café Respaldo", profile: "cafe", deliveryFeeCents: 1500 });
  });

  it("preserva en cuarentena un estado corrupto antes de resembrar la base", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-corrupt-"));
    tempDirectories.push(directory);
    // Se fabrica una base con el esquema del store pero payload corrupto.
    const dataPath = join(directory, "pos.db");
    const preparer = new DatabaseSync(dataPath);
    preparer.exec("CREATE TABLE pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)");
    preparer.prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?)").run("{ esto no es json valido", new Date().toISOString());
    preparer.close();

    const store = new LocalPosStore(dataPath);
    openedStores.push(store);
    store.initialize();

    const recovered = join(directory, "recovered");
    const files = readdirSync(recovered).filter(file => file.startsWith("uastasi-pos-corrupt-"));
    expect(files.some(file => file.endsWith(".json"))).toBe(true);
    expect(files.some(file => file.endsWith(".db"))).toBe(true);
    const quarantinedPayload = files.find(file => file.endsWith(".json"))!;
    expect(readFileSync(join(recovered, quarantinedPayload), "utf8")).toBe("{ esto no es json valido");
    expect(store.publicState().audit.some(entry => entry.event === "RECUPERACIÓN")).toBe(true);
    // La base quedó operativa con datos semilla y un segundo arranque no rompe nada.
    store.initialize();
    expect(store.authenticate("1234").employee.role).toBe("admin");
  });

  it("devuelve el stock de productos e insumos al cancelar una comanda", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const initial = store.publicState();
    const burger = initial.products.find(product => product.sku === "PLA-001")!;
    const bread = initial.products.find(product => product.id === "ing-brioche")!;
    const beef = initial.products.find(product => product.id === "ing-beef")!;
    const burgerStock = burger.stock;
    const breadStock = bread.stock;
    const beefStock = beef.stock;

    const created = store.createOrder(cashier.employee.id, { origin: "direct", items: [{ productId: burger.id, qty: 2 }] });
    const afterOrder = store.publicState();
    expect(afterOrder.products.find(product => product.id === burger.id)?.stock).toBe(burgerStock - 2);
    expect(afterOrder.products.find(product => product.id === bread.id)?.stock).toBe(breadStock - 2);
    expect(afterOrder.products.find(product => product.id === beef.id)?.stock).toBe(beefStock - 2);

    store.updateOrderStatus(admin.employee.id, created.orderIds[0]!, "cancelled");
    const afterCancel = store.publicState();
    expect(afterCancel.products.find(product => product.id === burger.id)?.stock).toBe(burgerStock);
    expect(afterCancel.products.find(product => product.id === bread.id)?.stock).toBe(breadStock);
    expect(afterCancel.products.find(product => product.id === beef.id)?.stock).toBe(beefStock);
    expect(afterCancel.inventoryMovements.some(movement => movement.productId === burger.id && movement.type === "in" && movement.reason.includes("Cancelación"))).toBe(true);
    expect(afterCancel.inventoryMovements.some(movement => movement.productId === bread.id && movement.type === "in" && movement.reason.includes("receta"))).toBe(true);
    // Cancelar dos veces queda bloqueado por la máquina de estados: no hay doble devolución.
    expect(() => store.updateOrderStatus(admin.employee.id, created.orderIds[0]!, "cancelled")).toThrow("no está permitido");
    expect(store.publicState().products.find(product => product.id === burger.id)?.stock).toBe(burgerStock);
  });

  it("migra un archivo JSON heredado hacia SQLite sin perder datos operativos", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-legacy-"));
    tempDirectories.push(directory);
    const legacyPath = join(directory, "pos.json");
    writeFileSync(legacyPath, JSON.stringify({
      settings: { businessName: "Local Histórico", taxRate: 0.16, currency: "$", deliveryFee: 0 },
      employees: [{ id: "admin", name: "Admin Histórico", role: "admin", pinHash: hashPin("1234"), active: true, hourlyRate: 0 }],
      products: [{ id: "prd-legacy", sku: "LEG-01", name: "Taco histórico", category: "Tacos", price: 30, cost: 12, stock: 10, minStock: 2, station: "kitchen", active: true, emoji: "🌮" }],
      tables: [], orders: [], deliveries: [], sales: [], shifts: [], cashMovements: [], inventoryMovements: [], attendance: [], audit: [], counters: { order: 0, delivery: 0, sale: 0, shift: 0 },
    }), "utf8");
    const store = new LocalPosStore(legacyPath);
    openedStores.push(store);
    store.initialize();

    expect(existsSync(join(directory, "pos.db"))).toBe(true);
    expect(store.publicState().settings.businessName).toBe("Local Histórico");
    expect(store.publicState().products[0]).toMatchObject({
      name: "Taco histórico",
      type: "sellable",
      priceCents: 3000,
      costCents: 1200,
    });
  });

  it("encola order_delta por estación y expo_ticket en la transacción del pedido sin duplicar en replay", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    configurePrinters(store, ["kitchen", "bar", "cashier", "expo"]);
    const state = store.publicState();
    const kitchenProduct = state.products.find(item => item.type === "sellable" && item.station === "kitchen")!;
    const barProduct = state.products.find(item => item.type === "sellable" && item.station === "bar")!;
    const items = [{ productId: kitchenProduct.id, qty: 1 }, { productId: barProduct.id, qty: 1 }];

    store.createOrder(cashier.employee.id, { origin: "direct", items, commandId: "cmd-order-plain" });
    expect(printJobs(store, "cmd-order-plain").map(job => job.document_type).sort()).toEqual(["order_delta", "order_delta"]);

    storeClient(store).withTransaction(tx => setSetting(tx, { ...PRINT_CONTEXT, key: "print.expo_always", category: "print", value: true }));
    store.createOrder(cashier.employee.id, { origin: "direct", items, commandId: "cmd-order-expo" });
    const jobs = printJobs(store, "cmd-order-expo");
    expect(jobs.map(job => job.document_type).sort()).toEqual(["expo_ticket", "order_delta", "order_delta"]);
    expect(jobs.map(job => job.printer_id).sort()).toEqual(["imp-bar", "imp-expo", "imp-kitchen"]);
    expect(jobs.every(job => job.status === "queued")).toBe(true);
    const previews = jobs.map(job => jobPayload(job).textPreview);
    expect(previews.some(text => text.includes("** COCINA **"))).toBe(true);
    expect(previews.some(text => text.includes("** BARRA **"))).toBe(true);
    expect(previews.some(text => text.includes("EXPO · PEDIDO COMPLETO"))).toBe(true);

    store.createOrder(cashier.employee.id, { origin: "direct", items, commandId: "cmd-order-expo" });
    expect(printJobs(store, "cmd-order-expo")).toHaveLength(3);
  });

  it("revierte la comanda completa si falla el encolado de impresión", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    configurePrinters(store, ["kitchen"]);
    const product = store.publicState().products.find(item => item.type === "sellable" && item.station === "kitchen")!;
    const savedOrders = () => {
      const row = storeClient(store).connection.prepare("SELECT payload FROM pos_state WHERE id = 1").get() as { payload: string };
      return (JSON.parse(row.payload) as { orders: unknown[] }).orders.length;
    };
    const before = savedOrders();

    const spy = vi.spyOn(PrintJobsRepo.prototype, "enqueue").mockImplementation(() => {
      throw new Error("fallo de impresión simulado");
    });
    try {
      expect(() => store.createOrder(cashier.employee.id, { origin: "direct", items: [{ productId: product.id, qty: 1 }], commandId: "cmd-fail" })).toThrow("fallo de impresión simulado");
    } finally {
      spy.mockRestore();
    }
    expect(printJobs(store, "cmd-fail")).toHaveLength(0);
    expect(savedOrders()).toBe(before);
  });

  it("encola void_ticket al cancelar una comanda en la misma transacción", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    configurePrinters(store, ["kitchen"]);
    const product = store.publicState().products.find(item => item.type === "sellable" && item.station === "kitchen")!;
    const created = store.createOrder(cashier.employee.id, { origin: "direct", items: [{ productId: product.id, qty: 1 }], commandId: "cmd-cancel-order" });

    store.updateOrderStatus(admin.employee.id, created.orderIds[0]!, "cancelled", "cmd-cancel");
    const jobs = printJobs(store, "cmd-cancel");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ document_type: "void_ticket", document_id: created.orderIds[0], printer_id: "imp-kitchen", status: "queued" });
    const preview = jobPayload(jobs[0]!).textPreview;
    expect(preview).toContain("ANULACIÓN");
    expect(preview).toContain("Sin motivo");

    expect(() => store.updateOrderStatus(admin.employee.id, created.orderIds[0]!, "cancelled", "cmd-cancel")).toThrow("no está permitido");
    expect(printJobs(store, "cmd-cancel")).toHaveLength(1);
  });

  it("encola sale_ticket con pulso de cajón al cobrar en efectivo", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    configurePrinters(store, ["kitchen", "cashier"]);
    const state = store.publicState();
    const product = state.products.find(item => item.type === "sellable" && item.station === "kitchen")!;
    const table = state.tables[0]!;
    store.createOrder(cashier.employee.id, { origin: "table", tableId: table.id, items: [{ productId: product.id, qty: 1 }], commandId: "cmd-table-order" });
    const sale = store.checkoutTable(cashier.employee.id, table.id, "cash", undefined, "cmd-table-checkout");
    const jobs = printJobs(store, "cmd-table-checkout");

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ document_type: "sale_ticket", document_id: sale.id, printer_id: "imp-cashier", status: "queued" });
    const payload = jobPayload(jobs[0]!);
    expect(Buffer.from(payload.bytesBase64, "base64").includes(DRAWER_PULSE)).toBe(true);
    expect(payload.textPreview).toContain(sale.code);
    expect(payload.textPreview).toContain(`${table.name} · Cajero: María Caja`);
    expect(payload.textPreview).toContain("Efectivo");
  });

  it("encola sale_ticket y delivery_ticket al cobrar delivery y omite el pulso si no hay efectivo", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    configurePrinters(store, ["kitchen", "cashier"]);
    const product = store.publicState().products.find(item => item.type === "sellable" && item.station === "kitchen")!;
    const created = store.createOrder(cashier.employee.id, { origin: "delivery", customerName: "Juan Pérez", phone: "5550001111", address: "Calle 1 #23", items: [{ productId: product.id, qty: 1 }], commandId: "cmd-delivery-order" });
    const sale = store.checkoutDelivery(cashier.employee.id, created.deliveryId!, "card", undefined, "cmd-delivery-checkout");
    const jobs = printJobs(store, "cmd-delivery-checkout");

    expect(jobs.map(job => job.document_type).sort()).toEqual(["delivery_ticket", "sale_ticket"]);
    expect(jobs.every(job => job.printer_id === "imp-cashier")).toBe(true);
    for (const job of jobs) {
      expect(Buffer.from(jobPayload(job).bytesBase64, "base64").includes(DRAWER_PULSE)).toBe(false);
    }
    const previews = jobs.map(job => jobPayload(job).textPreview);
    expect(previews.some(text => text.includes("** DELIVERY **") && text.includes("Juan Pérez"))).toBe(true);
    expect(previews.some(text => text.includes(sale.code) && text.includes("Delivery DEL-"))).toBe(true);
  });
});

describe("Sesiones persistidas e idle en LocalPosStore (F3-01)", () => {
  it("persiste sesiones activas en SQLite y sobreviven el reinicio del store", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-store-restart-"));
    tempDirectories.push(directory);
    const dataPath = join(directory, "pos.json");
    const first = new LocalPosStore(dataPath);
    openedStores.push(first);
    first.initialize();
    const admin = first.authenticate("1234");
    first.completeInitialSetup(admin.employee.id, {
      businessName: "Reinicio",
      profile: "restaurant",
      taxRate: 0.16,
      deliveryFee: 0,
      adminPin: "1234",
      staff: [
        { name: "Caja", role: "cashier", pin: "2222" },
        { name: "Cocina", role: "kitchen", pin: "4444" },
      ],
    });
    const session = first.authenticate("1234");
    first.close();

    const second = new LocalPosStore(dataPath);
    openedStores.push(second);
    second.initialize();
    const resumed = second.resume(session.token);
    expect(resumed.token).toBe(session.token);
    expect(resumed.employee.id).toBe(admin.employee.id);
    expect(second.getEmployeeFromToken(session.token).id).toBe(admin.employee.id);

    const db = second.getDatabaseClient().connection;
    const row = db
      .prepare("SELECT * FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(session.token)) as Record<string, unknown>;
    expect(row.revoked_at).toBeNull();
    expect(row.token_hash).toBe(hashSessionToken(session.token));
    expect(JSON.stringify(row)).not.toContain(session.token);
  });

  it("P-20: idle cierra sesión, el fichaje sigue abierto y reautenticar no duplica fichaje", () => {
    const store = createStore();
    const cashier = store.authenticate("2222");
    const db = store.getDatabaseClient().connection;
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(
      new Date(Date.now() - 11 * 60_000).toISOString(),
      hashSessionToken(cashier.token),
    );

    let caught: unknown;
    try {
      store.resume(cashier.token);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "SESSION_EXPIRED", reason: "idle" });

    const row = db
      .prepare("SELECT revoked_at, revoked_reason FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(cashier.token)) as { revoked_at: string | null; revoked_reason: string | null };
    expect(row.revoked_at).not.toBeNull();
    expect(row.revoked_reason).toBe("idle");
    const blobAttendance = () =>
      store.publicState().attendance.filter(entry => entry.employeeId === cashier.employee.id);
    expect(blobAttendance().some(entry => !entry.checkOut)).toBe(true);
    expect(getOpenAttendance(db, cashier.employee.id)).not.toBeNull();

    const reauthenticated = store.authenticate("2222");
    expect(reauthenticated.token).not.toBe(cashier.token);
    expect(blobAttendance()).toHaveLength(1);
    expect(blobAttendance().some(entry => !entry.checkOut)).toBe(true);
    const count = db
      .prepare("SELECT COUNT(*) AS count FROM attendance WHERE employee_id = ?")
      .get(cashier.employee.id) as { count: number };
    expect(Number(count.count)).toBe(1);
    expect(getOpenAttendance(db, cashier.employee.id)).not.toBeNull();
  });

  it("logout explícito en el store revoca la sesión y cierra el fichaje en blob y v2", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const db = store.getDatabaseClient().connection;

    store.logout(cashier.token);

    const row = db
      .prepare("SELECT revoked_at, revoked_reason FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(cashier.token)) as { revoked_at: string | null; revoked_reason: string | null };
    expect(row.revoked_at).not.toBeNull();
    expect(row.revoked_reason).toBe("logout");
    expect(() => store.resume(cashier.token)).toThrowError(/SESSION_EXPIRED/);
    expect(getOpenAttendance(db, cashier.employee.id)).toBeNull();
    const cashierBlob = store
      .publicState()
      .attendance.find(entry => entry.employeeId === cashier.employee.id);
    expect(cashierBlob?.checkOut).toBeTruthy();
    expect(store.resume(admin.token).employee.id).toBe(admin.employee.id);
    expect(getOpenAttendance(db, admin.employee.id)).not.toBeNull();
  });

  it("cierre de turno revoca las sesiones del cajero titular y cierra su fichaje sin afectar al admin", () => {
    const store = createStore();
    const admin = store.authenticate("1234");
    const cashier = store.authenticate("2222");
    const db = store.getDatabaseClient().connection;

    store.openShift(cashier.employee.id, 10);
    store.closeShift(cashier.employee.id, 10);

    const cashierRow = db
      .prepare("SELECT revoked_at, revoked_reason FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(cashier.token)) as { revoked_at: string | null; revoked_reason: string | null };
    expect(cashierRow.revoked_at).not.toBeNull();
    expect(cashierRow.revoked_reason).toBe("logout");
    expect(() => store.resume(cashier.token)).toThrowError(/SESSION_EXPIRED/);
    expect(getOpenAttendance(db, cashier.employee.id)).toBeNull();
    const cashierBlob = store
      .publicState()
      .attendance.find(entry => entry.employeeId === cashier.employee.id);
    expect(cashierBlob?.checkOut).toBeTruthy();

    const adminRow = db
      .prepare("SELECT revoked_at FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(admin.token)) as { revoked_at: string | null };
    expect(adminRow.revoked_at).toBeNull();
    expect(store.resume(admin.token).employee.id).toBe(admin.employee.id);
    expect(getOpenAttendance(db, admin.employee.id)).not.toBeNull();
  });
});
