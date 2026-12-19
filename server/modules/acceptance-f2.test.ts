/**
 * Aceptación F2 (F2-11): escenarios P-01, P-02, P-05, P-08, P-10, P-11, P-12,
 * P-13, P-21, P-22 y P-24 sobre los módulos v2 y la base SQLite real.
 *
 * Cada prueba usa la API pública de los servicios (`service.ts`) o los
 * repositorios de infraestructura permitidos; no modifica lógica de negocio.
 */

import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { migrateV1ToV2 } from "../db/migrations/v2Migration";
import { runIdempotentCommand } from "../middlewares/idempotency";
import {
  authenticate,
  resume,
  type AuthRequestContext,
} from "./acceso/service";
import {
  closeShift,
  expectedCashCents,
  getOpenShift,
  openShift,
  type CajaMutationContext,
} from "./caja/service";
import {
  createCategory,
  getProduct,
  getRecipe,
  listIngredients,
  listSellableProducts,
  saveProduct,
  setRecipe,
  type CatalogoMutationContext,
} from "./catalogo/service";
import {
  createOrder,
  createTableOrdersPort,
  getOrder,
  updateOrderStatus,
  type ComandasMutationContext,
} from "./comandas/service";
import {
  createPrinter,
  getSetting,
  initializeConfiguration,
  setSetting,
} from "./configuracion/service";
import {
  adjustInventory,
  getStock,
  type InventarioMutationContext,
} from "./inventario/service";
import { PrintJobsRepo } from "./impresion/repo";
import {
  createTable,
  createZone,
  deactivateTable,
  getTableStatus,
  listTables,
  transferTable,
  type MesasMutationContext,
} from "./mesas/service";
import { createEmployee, type PersonalMutationContext } from "./personal/service";
import {
  buildRealtimeEvent,
  canRoleReceiveEvent,
  projectStateForRole,
  REALTIME_EVENT_POLICY,
} from "./tiempo-real/service";
import {
  getSale,
  registerSale,
  type Sale,
  type VentasMutationContext,
} from "./ventas/service";

const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const T3 = "2026-12-18T12:00:00.000Z";

const SYSTEM_CONTEXT = { actorId: "system", actorName: "Sistema", updatedAt: T1 };
const CATALOG_CONTEXT: CatalogoMutationContext = {
  actorId: "system",
  actorName: "Sistema",
  updatedAt: T1,
};
const INVENTORY_CONTEXT: InventarioMutationContext = {
  actorId: "system",
  actorName: "Sistema",
  updatedAt: T1,
  commandId: "cmd-inv-seed",
  deviceId: "caja-1",
};

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(path = ":memory:"): PosDbClient {
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, SYSTEM_CONTEXT);
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-f2-acceptance-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  return { client: createClient(dbPath), dbPath, directory };
}

function createAdmin(client: PosDbClient, pin = "1234") {
  const context: PersonalMutationContext = {
    actorId: "system",
    actorName: "Sistema",
    updatedAt: T1,
  };
  return client.withTransaction(tx =>
    createEmployee(tx, context, {
      name: "Admin Pruebas",
      role: "admin",
      pin,
      rateCentsPerHour: 0,
    }),
  );
}

function actorContexts(employee: { id: string; name: string }, commandId: string, deviceId = "caja-1") {
  const base = {
    actorId: employee.id,
    actorName: employee.name,
    updatedAt: T1,
    commandId,
    deviceId,
  };
  return {
    comandas: base as ComandasMutationContext,
    mesas: base as MesasMutationContext,
    inventario: base as InventarioMutationContext,
    ventas: base as VentasMutationContext,
    caja: base as CajaMutationContext,
  };
}

function seedCatalog(
  client: PosDbClient,
  options: { trackStock?: boolean; priceCents?: number; station?: "kitchen" | "bar" } = {},
) {
  const category = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, {
      name: `Categoría ${Math.random().toString(36).slice(2, 8)}`,
      station: options.station ?? "kitchen",
    }),
  );
  const product = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: `SKU-${Math.random().toString(36).slice(2, 8)}`,
      name: "Producto de prueba",
      categoryId: category.id,
      trackStock: options.trackStock ?? false,
      priceCents: options.priceCents ?? 5_000,
      costCents: 1_500,
    }),
  ).product;
  return { category, product };
}

afterEach(() => {
  for (const client of clients.splice(0)) {
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("aceptación F2 (F2-11)", () => {
  it("P-01: dos terminales crean la misma orden con commandId distinto sin duplicar", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const { product } = seedCatalog(client, { trackStock: true });
    client.withTransaction(tx =>
      adjustInventory(tx, { ...INVENTORY_CONTEXT, ...actorContexts(employee, "cmd-p01-stock").inventario }, {
        productId: product.id,
        qty: 10,
        reason: "Stock inicial",
      }),
    );

    const cajaA = actorContexts(employee, "cmd-p01-a", "caja-1");
    const cajaB = actorContexts(employee, "cmd-p01-b", "caja-2");
    const input = {
      origin: "direct" as const,
      items: [{ productId: product.id, qty: 1 }],
    };

    const resultA = runIdempotentCommand(
      client,
      {
        commandId: "cmd-p01-a",
        module: "comandas",
        payload: input,
        actorId: employee.id,
        actorName: employee.name,
        deviceId: "caja-1",
      },
      tx => createOrder(tx, cajaA.comandas, input),
    );
    const resultB = runIdempotentCommand(
      client,
      {
        commandId: "cmd-p01-b",
        module: "comandas",
        payload: input,
        actorId: employee.id,
        actorName: employee.name,
        deviceId: "caja-2",
      },
      tx => createOrder(tx, cajaB.comandas, input),
    );

    expect(resultA.replayed).toBe(false);
    expect(resultB.replayed).toBe(false);
    expect(resultA.result.orderIds).toHaveLength(1);
    expect(resultB.result.orderIds).toHaveLength(1);
    expect(resultA.result.orderIds[0]).not.toBe(resultB.result.orderIds[0]);

    const orderCount = client.connection
      .prepare("SELECT COUNT(*) AS count FROM orders")
      .get() as { count: number };
    const itemCount = client.connection
      .prepare("SELECT COUNT(*) AS count FROM order_items")
      .get() as { count: number };
    expect(orderCount.count).toBe(2);
    expect(itemCount.count).toBe(2);
    expect(getStock(client.connection, product.id)).toBe(8);
  });

  it("P-02: reinicio a mitad de turno conserva sesiones, turno, comandas y cola de impresión", () => {
    const { client, dbPath } = createFileClient();
    const employee = createAdmin(client, "1234");
    const authContext: AuthRequestContext = {
      deviceId: "caja-1",
      ip: "192.168.1.10",
      updatedAt: T1,
      commandId: "cmd-p02-login",
    };
    const session = client.withTransaction(tx =>
      authenticate(tx, authContext, { pin: "1234" }),
    );
    const ctx = actorContexts(employee, "cmd-p02-turno", "caja-1");
    const shift = client.withTransaction(tx =>
      openShift(tx, ctx.caja, { openingFloatCents: 10_000 }),
    );
    const { product } = seedCatalog(client);
    const order = client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "direct",
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    client.withTransaction(tx => {
      createPrinter(tx, {
        ...SYSTEM_CONTEXT,
        id: "prn-p02",
        name: "Caja",
        ipAddress: "192.168.1.50",
        station: "cashier",
        codepage: "PC858",
      });
    });
    const jobId = new PrintJobsRepo(client.connection).enqueue(
      {
        printerId: "prn-p02",
        documentType: "test_print",
        documentId: "doc-p02",
        payload: { bytesBase64: "G1Y=", textPreview: "Ticket de prueba" },
        commandId: "cmd-p02-print",
      },
      T1,
    );

    // Simula el apagado del servidor: cierra la conexión y reabre el mismo archivo.
    client.close();
    const reopened = openDatabase(dbPath);
    clients.push(reopened);

    // F3-01: reanudar dentro del idle de 10 min del admin (el reinicio no pierde sesión).
    const resumed = resume(reopened.connection, {
      token: session.token,
      updatedAt: "2026-12-18T10:05:00.000Z",
    });
    expect(resumed.employee.id).toBe(employee.id);
    expect(resumed.employee.role).toBe("admin");
    expect(getOpenShift(reopened.connection)?.id).toBe(shift.id);
    const restoredOrder = getOrder(reopened.connection, order.orderIds[0]!);
    expect(restoredOrder).not.toBeNull();
    expect(restoredOrder?.origin).toBe("direct");
    const queued = new PrintJobsRepo(reopened.connection).listByStatus("queued");
    expect(queued.map(job => job.id)).toContain(jobId);
    expect(queued.find(job => job.id === jobId)?.commandId).toBe("cmd-p02-print");
  });

  it("P-05: corte de energía durante escritura no corrompe la base (WAL + synchronous=FULL)", () => {
    const { client, dbPath } = createFileClient();
    client.withTransaction(tx =>
      setSetting(
        tx,
        { ...SYSTEM_CONTEXT, key: "business.name", category: "business", value: "Tras el corte" },
      ),
    );

    const journal = client.connection.prepare("PRAGMA journal_mode").get() as {
      journal_mode: string;
    };
    const synchronous = client.connection.prepare("PRAGMA synchronous").get() as {
      synchronous: number;
    };
    expect(journal.journal_mode).toBe("wal");
    expect(synchronous.synchronous).toBe(2);

    // Copia en caliente de db + WAL/SHM: simula la pérdida de la conexión sin checkpoint.
    const crashDir = mkdtempSync(join(tmpdir(), "uastasi-f2-crash-"));
    directories.push(crashDir);
    const crashPath = join(crashDir, "pos.local.db");
    copyFileSync(dbPath, crashPath);
    if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, `${crashPath}-wal`);
    if (existsSync(`${dbPath}-shm`)) copyFileSync(`${dbPath}-shm`, `${crashPath}-shm`);

    const recovered = openDatabase(crashPath);
    clients.push(recovered);
    const integrity = recovered.connection.prepare("PRAGMA integrity_check").get() as {
      integrity_check: string;
    };
    expect(integrity.integrity_check).toBe("ok");
    expect(getSetting(recovered.connection, "business.name")?.value).toBe("Tras el corte");
  });

  it("P-08: catálogo con flags combinables, trackStock y precio 0", () => {
    const client = createClient();
    const category = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Combos", station: "bar" }),
    );

    const result = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "COMBO-P08",
        name: "Combo combinado",
        categoryId: category.id,
        sellable: true,
        ingredient: true,
        trackStock: true,
        priceCents: 0,
        costCents: 0,
      }),
    );

    expect(result.warning).toBe("PRICE_ZERO");
    expect(result.product).toMatchObject({
      sellable: true,
      ingredient: true,
      trackStock: true,
      priceCents: 0,
      costCents: 0,
    });
    expect(getProduct(client.connection, result.product.id)?.trackStock).toBe(true);
    expect(listSellableProducts(client.connection).map(product => product.id)).toContain(
      result.product.id,
    );
    expect(listIngredients(client.connection).map(product => product.id)).toContain(
      result.product.id,
    );
  });

  it("P-10: la migración v1→v2 conserva totales exactos, pagos, stock y contadores", () => {
    const { client, dbPath, directory } = createFileClient();
    const legacy = {
      settings: {
        businessName: "Bar Prueba",
        taxRate: 0.16,
        currency: "$",
        deliveryFee: 0,
        profile: "restaurant",
        features: {
          tables: true,
          delivery: true,
          pickup: true,
          kitchenStation: true,
          barStation: true,
        },
        setupCompleted: true,
        ticketDisclaimer: "Comprobante operativo no fiscal",
        lanAddress: "",
      },
      employees: [
        {
          id: "emp-admin",
          name: "Admin",
          role: "admin",
          pinHash: "scrypt2:admin:salt-hash",
          active: true,
          hourlyRate: 0,
        },
      ],
      products: [
        {
          id: "p-1",
          sku: "SKU-1",
          name: "Producto",
          type: "sellable",
          category: "Platos",
          price: 116,
          cost: 50,
          stock: 10,
          minStock: 1,
          station: "kitchen",
          active: true,
          emoji: "🍔",
          recipe: [],
        },
      ],
      tables: [],
      orders: [
        {
          id: "ord-1",
          code: "ORD-00001",
          groupId: "grp-1",
          origin: "direct",
          station: "kitchen",
          status: "delivered",
          customerName: "Mostrador",
          note: "",
          items: [{ productId: "p-1", name: "Producto", qty: 1, price: 116, cost: 50 }],
          createdAt: "2026-12-18T10:05:00.000Z",
          createdBy: "Admin",
          paymentStatus: "paid",
          paymentMethod: "cash",
          paidAt: "2026-12-18T10:06:00.000Z",
        },
      ],
      deliveries: [],
      sales: [
        {
          id: "sale-1",
          code: "VTA-00001",
          orderIds: ["ord-1"],
          total: 116,
          subtotal: 100,
          tax: 16,
          cost: 50,
          paymentMethod: "cash",
          payments: [{ method: "cash", amount: 116 }],
          createdAt: "2026-12-18T10:06:00.000Z",
          employeeId: "emp-admin",
        },
      ],
      shifts: [],
      cashMovements: [],
      inventoryMovements: [
        {
          id: "mov-1",
          productId: "p-1",
          productName: "Producto",
          type: "in",
          qty: 10,
          reason: "Stock inicial",
          createdAt: "2026-12-18T09:00:00.000Z",
          employeeId: "emp-admin",
          resultingStock: 10,
        },
      ],
      attendance: [],
      audit: [],
      counters: { order: 1, delivery: 0, sale: 1, shift: 0 },
    };

    client.connection.exec(
      "CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
    );
    client.connection
      .prepare("INSERT INTO pos_state (id, payload) VALUES (1, ?)")
      .run(JSON.stringify(legacy));

    const result = migrateV1ToV2(client);
    expect(result.status).toBe("migrated");
    expect(result.backupPath && existsSync(result.backupPath)).toBe(true);
    expect(result.quarantinePath && existsSync(result.quarantinePath)).toBe(true);
    expect(result.backupPath?.startsWith(directory)).toBe(true);

    const sale = client.connection
      .prepare("SELECT subtotal_cents, tax_cents, total_cents, cost_cents FROM sales WHERE id = 'sale-1'")
      .get() as {
      subtotal_cents: number;
      tax_cents: number;
      total_cents: number;
      cost_cents: number;
    };
    expect(sale).toEqual({
      subtotal_cents: 10_000,
      tax_cents: 1_600,
      total_cents: 11_600,
      cost_cents: 5_000,
    });
    const payments = client.connection
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM sale_payments WHERE sale_id = 'sale-1'")
      .get() as { paid: number };
    expect(payments.paid).toBe(11_600);
    const item = client.connection
      .prepare("SELECT unit_price_cents, unit_cost_cents FROM order_items WHERE order_id = 'ord-1'")
      .get() as { unit_price_cents: number; unit_cost_cents: number };
    expect(item).toEqual({ unit_price_cents: 11_600, unit_cost_cents: 5_000 });
    const stock = client.connection
      .prepare("SELECT stock FROM v_product_stock WHERE product_id = 'p-1'")
      .get() as { stock: number };
    expect(stock.stock).toBe(10);
    const sequences = client.connection
      .prepare("SELECT name, value FROM sequences ORDER BY name")
      .all() as Array<{ name: string; value: number }>;
    expect(sequences).toEqual([
      { name: "delivery", value: 0 },
      { name: "event", value: 0 },
      { name: "order", value: 1 },
      { name: "sale", value: 1 },
      { name: "shift", value: 0 },
    ]);
    // El archivo original sigue siendo operable tras migrar.
    expect(existsSync(dbPath)).toBe(true);
  });

  it("P-11: replay del mismo commandId no duplica la comanda ni el stock", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const { product } = seedCatalog(client, { trackStock: true });
    const ctx = actorContexts(employee, "cmd-p11", "caja-1");
    client.withTransaction(tx =>
      adjustInventory(tx, ctx.inventario, {
        productId: product.id,
        qty: 5,
        reason: "Stock inicial",
      }),
    );
    const input = {
      origin: "direct" as const,
      items: [{ productId: product.id, qty: 1 }],
    };
    const command = {
      commandId: "cmd-p11-order",
      module: "comandas",
      payload: input,
      actorId: employee.id,
      actorName: employee.name,
      deviceId: "caja-1",
    };

    const first = runIdempotentCommand(client, command, tx =>
      createOrder(tx, ctx.comandas, input),
    );
    const replay = runIdempotentCommand(client, command, tx =>
      createOrder(tx, ctx.comandas, input),
    );

    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    const orders = client.connection
      .prepare("SELECT COUNT(*) AS count FROM orders")
      .get() as { count: number };
    expect(orders.count).toBe(1);
    expect(getStock(client.connection, product.id)).toBe(4);
    const movements = client.connection
      .prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ? AND type = 'sale'")
      .get(product.id) as { count: number };
    expect(movements.count).toBe(1);
  });

  it("P-12: mesa → cocina/barra → cobro mixto → corte de turno", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const kitchenCtx = actorContexts(employee, "cmd-p12-order", "mesero-1");
    const kitchenCategory = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const barCategory = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Barra", station: "bar" }),
    );
    const burger = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "P12-BURGER",
        name: "Hamburguesa",
        categoryId: kitchenCategory.id,
        trackStock: true,
        priceCents: 5_000,
        costCents: 1_500,
      }),
    ).product;
    const beer = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "P12-BEER",
        name: "Cerveza",
        categoryId: barCategory.id,
        trackStock: false,
        priceCents: 2_000,
        costCents: 500,
      }),
    ).product;
    client.withTransaction(tx =>
      adjustInventory(tx, kitchenCtx.inventario, {
        productId: burger.id,
        qty: 5,
        reason: "Stock inicial",
      }),
    );
    const zone = client.withTransaction(tx =>
      createZone(tx, kitchenCtx.mesas, { name: "Salón", profileId: "restaurante" }),
    );
    const table = client.withTransaction(tx =>
      createTable(tx, kitchenCtx.mesas, { zoneId: zone.id, number: "1", capacity: 4 }),
    );

    const shift = client.withTransaction(tx =>
      openShift(tx, { ...kitchenCtx.caja, updatedAt: T1, actorRole: "admin" }, {
        openingFloatCents: 1_000,
      }),
    );
    const created = client.withTransaction(tx =>
      createOrder(tx, { ...kitchenCtx.comandas, updatedAt: T2 }, {
        origin: "table",
        tableId: table.id,
        items: [
          { productId: burger.id, qty: 1 },
          { productId: beer.id, qty: 2 },
        ],
      }),
    );
    expect(created.orderIds).toHaveLength(2);
    expect(getTableStatus(client.connection, table.id)).toBe("occupied");

    for (const orderId of created.orderIds) {
      for (const status of ["preparing", "ready", "delivered"] as const) {
        client.withTransaction(tx =>
          updateOrderStatus(tx, { ...kitchenCtx.comandas, updatedAt: T2 }, { orderId, status }),
        );
      }
    }
    for (const orderId of created.orderIds) {
      expect(getOrder(client.connection, orderId)?.status).toBe("delivered");
    }

    const sale = client.withTransaction(tx =>
      registerSale(tx, { ...kitchenCtx.ventas, updatedAt: T2 }, {
        orderIds: created.orderIds,
        paymentMethod: "mixed",
        payments: [
          { method: "cash", amountCents: 5_000 },
          { method: "card", amountCents: 5_440 },
        ],
      }),
    );
    expect(sale.subtotalCents).toBe(9_000);
    expect(sale.taxCents).toBe(1_440);
    expect(sale.totalCents).toBe(10_440);
    expect(sale.payments).toEqual([
      { method: "cash", amountCents: 5_000 },
      { method: "card", amountCents: 5_440 },
    ]);
    expect(getTableStatus(client.connection, table.id)).toBe("free");
    expect(expectedCashCents(client.connection, shift.id)).toBe(6_000);

    const closed = client.withTransaction(tx =>
      closeShift(
        tx,
        { ...kitchenCtx.caja, updatedAt: T3, actorRole: "admin" },
        { countedCashCents: 6_000 },
      ),
    );
    expect(closed.expectedCents).toBe(6_000);
    expect(closed.shift.countedCashCents).toBe(6_000);
    expect(closed.differenceCents).toBe(0);
    expect(closed.shift.status).toBe("closed");
    expect(getOpenShift(client.connection)).toBeNull();
  });

  it("P-13: sin broadcast pos:state y eventos incrementales filtrados por rol", () => {
    expect(Object.prototype.hasOwnProperty.call(REALTIME_EVENT_POLICY, "pos:state")).toBe(false);
    const unknown = buildRealtimeEvent("pos:state", { seq: 1 });
    expect(unknown).toBeNull();

    expect(canRoleReceiveEvent("order:created", "kitchen")).toBe(true);
    expect(canRoleReceiveEvent("order:created", "waiter")).toBe(true);
    expect(canRoleReceiveEvent("sale:completed", "kitchen")).toBe(false);
    expect(canRoleReceiveEvent("sale:completed", "courier")).toBe(false);
    expect(canRoleReceiveEvent("sale:completed", "admin")).toBe(true);
    expect(canRoleReceiveEvent("sale:completed", "cashier")).toBe(true);

    const saleEvent = buildRealtimeEvent("sale:completed", { seq: 4, saleId: "sale-1" });
    expect(saleEvent).toEqual({
      type: "sale:completed",
      seq: 4,
      payload: { seq: 4, saleId: "sale-1" },
      role_visible: ["admin", "cashier"],
    });

    const state = {
      settings: { businessName: "Bar" },
      permissions: {},
      generatedAt: T1,
      server: { port: 3000, dataLocation: "/secreto/db" },
      products: [
        { id: "p-1", name: "Hamburguesa", type: "sellable", active: true, priceCents: 5000, costCents: 1500 },
      ],
      tables: [{ id: "t-1", name: "Mesa 1", status: "free" }],
      orders: [
        { id: "ord-k", station: "kitchen", status: "pending", items: [] },
        { id: "ord-b", station: "bar", status: "pending", items: [] },
      ],
      deliveries: [{ id: "d-1", courierId: "c-1" }],
      sales: [{ id: "sale-1", totalCents: 11600 }],
      shifts: [{ id: "shift-1" }],
      cashMovements: [{ id: "cm-1" }],
      inventoryMovements: [{ id: "im-1" }],
      attendance: [{ id: "att-1" }],
      audit: [{ id: "audit-1" }],
      reports: { totalCents: 11600 },
      openShift: null,
      employees: [{ id: "e-1", name: "Admin", role: "admin" }],
    };
    const kitchenView = projectStateForRole(state, "kitchen", "e-kitchen");
    for (const hidden of [
      "sales",
      "shifts",
      "cashMovements",
      "audit",
      "employees",
      "reports",
      "openShift",
      "attendance",
      "inventoryMovements",
      "deliveries",
      "tables",
    ]) {
      expect(kitchenView, hidden).not.toHaveProperty(hidden);
    }
    expect(kitchenView.orders).toHaveLength(2);

    const socketSource = readFileSync(resolve(process.cwd(), "server/pos/socketServer.ts"), "utf8");
    const homeSource = readFileSync(resolve(process.cwd(), "client/src/pages/Home.tsx"), "utf8");
    const posSocketSource = readFileSync(resolve(process.cwd(), "client/src/lib/posSocket.ts"), "utf8");
    expect(socketSource).not.toContain("pos:state");
    expect(homeSource).not.toContain("pos:state");
    expect(posSocketSource).not.toContain("pos:state");
  });

  it("P-21: IVA 16% sobre 270.00 = 43.20 exacto y el cambio de IVA no altera ventas históricas", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const ctx = actorContexts(employee, "cmd-p21", "caja-1");
    client.withTransaction(tx =>
      openShift(tx, ctx.caja, { openingFloatCents: 0 }),
    );
    const { product } = seedCatalog(client, { priceCents: 27_000 });

    // Tasa explícita 16 % antes de crear la primera comanda.
    client.withTransaction(tx =>
      setSetting(tx, { ...SYSTEM_CONTEXT, key: "tax.iva_rate", category: "tax", value: 16 }),
    );
    const firstOrder = client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "direct",
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    const firstOrderId = firstOrder.orderIds[0]!;
    const firstItem = getOrder(client.connection, firstOrderId)!.items[0]!;
    expect(firstItem.taxRatePct).toBe(16);

    const firstSale = client.withTransaction(tx =>
      registerSale(tx, ctx.ventas, { orderIds: [firstOrderId], paymentMethod: "cash" }),
    );
    expect(firstSale.subtotalCents).toBe(27_000);
    expect(firstSale.taxCents).toBe(4_320);
    expect(firstSale.totalCents).toBe(31_320);

    // Cambia el IVA vigente a 8 %: la comanda y venta históricas no cambian.
    client.withTransaction(tx =>
      setSetting(tx, { ...SYSTEM_CONTEXT, key: "tax.iva_rate", category: "tax", value: 8 }),
    );
    const historical = getSale(client.connection, firstSale.id) as Sale;
    expect(historical.taxCents).toBe(4_320);
    expect(historical.totalCents).toBe(31_320);
    expect(getOrder(client.connection, firstOrderId)!.items[0]!.taxRatePct).toBe(16);

    const secondOrder = client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "direct",
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    const secondOrderId = secondOrder.orderIds[0]!;
    expect(getOrder(client.connection, secondOrderId)!.items[0]!.taxRatePct).toBe(8);
    const secondSale = client.withTransaction(tx =>
      registerSale(tx, ctx.ventas, { orderIds: [secondOrderId], paymentMethod: "cash" }),
    );
    expect(secondSale.subtotalCents).toBe(27_000);
    expect(secondSale.taxCents).toBe(2_160);
    expect(secondSale.totalCents).toBe(29_160);
  });

  it("P-22: producto combinado sellable+ingredient descuenta los insumos de su receta", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const ctx = actorContexts(employee, "cmd-p22", "caja-1");
    const category = client.withTransaction(tx =>
      createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
    );
    const bun = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "P22-BUN",
        name: "Pan",
        categoryId: category.id,
        sellable: false,
        ingredient: true,
        trackStock: true,
      }),
    ).product;
    const combined = client.withTransaction(tx =>
      saveProduct(tx, CATALOG_CONTEXT, {
        sku: "P22-COMBO",
        name: "Sandwich combinado",
        categoryId: category.id,
        sellable: true,
        ingredient: true,
        trackStock: false,
        priceCents: 2_500,
        costCents: 800,
      }),
    ).product;
    client.withTransaction(tx =>
      setRecipe(tx, CATALOG_CONTEXT, {
        productId: combined.id,
        lines: [{ ingredientId: bun.id, qty: 1 }],
      }),
    );
    expect(getRecipe(client.connection, combined.id)).toEqual([
      { ingredientId: bun.id, qty: 1 },
    ]);
    client.withTransaction(tx =>
      adjustInventory(tx, ctx.inventario, {
        productId: bun.id,
        qty: 10,
        reason: "Stock inicial",
      }),
    );

    expect(listSellableProducts(client.connection).map(p => p.id)).toContain(combined.id);
    expect(listIngredients(client.connection).map(p => p.id)).toContain(combined.id);

    client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "direct",
        items: [{ productId: combined.id, qty: 1 }],
      }),
    );
    expect(getStock(client.connection, bun.id)).toBe(9);
    const movement = client.connection
      .prepare(
        "SELECT type, qty FROM inventory_movements WHERE product_id = ? AND type = 'sale' ORDER BY created_at DESC LIMIT 1",
      )
      .get(bun.id) as { type: string; qty: number } | undefined;
    expect(movement).toEqual({ type: "sale", qty: -1 });
  });

  it("P-24: transferir a mesa ocupada falla y dar de baja una mesa con comanda abierta falla", () => {
    const client = createClient();
    const employee = createAdmin(client);
    const ctx = actorContexts(employee, "cmd-p24", "caja-1");
    const { product } = seedCatalog(client);
    const zone = client.withTransaction(tx =>
      createZone(tx, ctx.mesas, { name: "Salón", profileId: "restaurante" }),
    );
    const tableA = client.withTransaction(tx =>
      createTable(tx, ctx.mesas, { zoneId: zone.id, number: "1", capacity: 4 }),
    );
    const tableB = client.withTransaction(tx =>
      createTable(tx, ctx.mesas, { zoneId: zone.id, number: "2", capacity: 4 }),
    );

    const orderA = client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "table",
        tableId: tableA.id,
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    const orderB = client.withTransaction(tx =>
      createOrder(tx, ctx.comandas, {
        origin: "table",
        tableId: tableB.id,
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    expect(getTableStatus(client.connection, tableA.id)).toBe("occupied");
    expect(getTableStatus(client.connection, tableB.id)).toBe("occupied");

    expect(() =>
      client.withTransaction(tx =>
        transferTable(
          tx,
          ctx.mesas,
          { fromTableId: tableA.id, toTableId: tableB.id },
          createTableOrdersPort(tx, ctx.comandas),
        ),
      ),
    ).toThrowError(/TABLE_HAS_OPEN_ORDERS/);

    expect(() =>
      client.withTransaction(tx => deactivateTable(tx, ctx.mesas, tableB.id)),
    ).toThrowError(/TABLE_HAS_OPEN_ORDERS/);

    // Nada cambió: ambas mesas siguen activas y ocupadas, con sus comandas.
    expect(listTables(client.connection).find(table => table.id === tableA.id)?.active).toBe(true);
    expect(listTables(client.connection).find(table => table.id === tableB.id)?.active).toBe(true);
    expect(getOrder(client.connection, orderA.orderIds[0]!)?.tableId).toBe(tableA.id);
    expect(getOrder(client.connection, orderB.orderIds[0]!)?.tableId).toBe(tableB.id);
  });
});
