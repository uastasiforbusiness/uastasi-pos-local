import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase, type PosDbClient } from "./client";
import {
  getMigrationHealth,
  MIGRATION_ERROR_CODE,
  migrateV1ToV2,
  MigrationError,
  sha256Hex,
} from "./migrations/v2Migration";
import { remigrateV1ToV2 } from "./migrations/remigrateV2";
import {
  insertStockReconciliationAdjustment,
  STOCK_RECONCILIATION_REASON,
} from "./migrations/v2MigrationMapping";
import { LocalPosStore } from "../pos/store";
import { toCents } from "../../shared/money";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      get: (...params: unknown[]) => unknown;
      all: (...params: unknown[]) => unknown[];
      run: (...params: unknown[]) => unknown;
    };
    close: () => void;
  };
};

const clients: PosDbClient[] = [];
const stores: LocalPosStore[] = [];
const directories: string[] = [];

function createTempDirectory(prefix = "uastasi-v2-migration-"): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function realisticLegacyBlob() {
  const initialAt = "2026-12-18T09:00:00.000Z";
  const saleAt = "2026-12-18T10:05:00.000Z";
  const deliveryAt = "2026-12-18T11:00:00.000Z";
  const product = (
    overrides: Record<string, unknown>,
  ) => ({
    type: "sellable",
    price: 0,
    cost: 0,
    stock: 0,
    minStock: 0,
    station: "kitchen",
    active: true,
    emoji: "🍽️",
    recipe: [],
    ...overrides,
  });
  const movement = (
    id: string,
    productId: string,
    productName: string,
    qty: number,
    resultingStock: number,
    createdAt: string,
    type = "in",
    reason = "Stock inicial",
  ) => ({
    id,
    productId,
    productName,
    type,
    qty,
    reason,
    createdAt,
    employeeId: "system",
    resultingStock,
  });

  return {
    settings: {
      businessName: "La Recaída Bar",
      taxRate: 0.16,
      currency: "$",
      deliveryFee: 20,
      profile: "cafe",
      features: {
        tables: true,
        delivery: true,
        pickup: true,
        kitchenStation: true,
        barStation: true,
      },
      setupCompleted: true,
      ticketDisclaimer: "Comprobante operativo no fiscal",
      lanAddress: "192.168.1.20",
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
      {
        id: "emp-cashier",
        name: "Cajera Uno",
        role: "cashier",
        pinHash: "scrypt2:cashier:salt-hash",
        active: true,
        hourlyRate: 5.5,
      },
      {
        id: "emp-courier",
        name: "Rita Reparto",
        role: "courier",
        pinHash: "scrypt2:courier:salt-hash",
        active: true,
        hourlyRate: 4.8,
      },
    ],
    products: [
      product({
        id: "prd-burger",
        sku: "PLA-001",
        name: "Hamburguesa Clásica",
        type: "sellable",
        category: "Platos fuertes",
        price: 120.5,
        cost: 45.25,
        stock: 20,
        minStock: 5,
        station: "kitchen",
        emoji: "🍔",
        recipe: [
          { ingredientId: "ing-pan", qty: 2 },
          { ingredientId: "ing-beef", qty: 1 },
        ],
      }),
      product({
        id: "ing-pan",
        sku: "ING-001",
        name: "Pan brioche",
        type: "ingredient",
        category: "Insumos",
        price: 0,
        cost: 12,
        stock: 100.5,
        minStock: 10,
        station: "kitchen",
        emoji: "🥖",
      }),
      product({
        id: "ing-beef",
        sku: "ING-002",
        name: "Carne de res",
        type: "ingredient",
        category: "Insumos",
        price: 0,
        cost: 40,
        stock: 78,
        minStock: 15,
        station: "kitchen",
        emoji: "🥩",
      }),
      product({
        id: "prd-drink",
        sku: "BEB-001",
        name: "Limonada",
        type: "sellable",
        category: "Bebidas",
        price: 35,
        cost: 10,
        stock: 14,
        minStock: 4,
        station: "bar",
        emoji: "🍋",
      }),
      product({
        id: "prd-pastel",
        sku: "POS-001",
        name: "Pastel de chocolate",
        type: "sellable",
        category: "Postres",
        price: 60,
        cost: 22,
        stock: 7,
        minStock: 2,
        station: "kitchen",
        emoji: "🍰",
      }),
    ],
    tables: [
      { id: "tbl-1", name: "Mesa 1", zone: "Salón", capacity: 4, openedAt: null },
      { id: "tbl-2", name: "Mesa 2", zone: "Salón", capacity: 2, openedAt: null },
      { id: "tbl-3", name: "Barra 1", zone: "Barra", capacity: 2, openedAt: null },
    ],
    orders: [
      {
        id: "ord-1",
        code: "ORD-00001",
        groupId: "group-1",
        origin: "direct",
        station: "kitchen",
        status: "delivered",
        tableId: null,
        tableName: null,
        deliveryId: null,
        customerName: "Mostrador",
        note: "Sin cebolla",
        items: [
          {
            productId: "prd-burger",
            name: "Hamburguesa Clásica",
            qty: 2,
            price: 120.5,
            cost: 45.25,
            note: "Término medio",
          },
        ],
        createdAt: saleAt,
        createdBy: "Cajera Uno",
        paymentStatus: "paid",
        paymentMethod: "mixed",
        paidAt: saleAt,
      },
      {
        id: "ord-delivery",
        code: "ORD-00002",
        groupId: "group-2",
        origin: "delivery",
        station: "bar",
        status: "ready",
        tableId: null,
        tableName: null,
        deliveryId: "del-1",
        customerName: "Cliente Delivery",
        note: "",
        items: [
          {
            productId: "prd-drink",
            name: "Limonada",
            qty: 1,
            price: 35,
            cost: 10,
          },
        ],
        createdAt: deliveryAt,
        createdBy: "Cajera Uno",
        paymentStatus: "unpaid",
        paymentMethod: null,
        paidAt: null,
      },
    ],
    deliveries: [
      {
        id: "del-1",
        code: "DEL-00001",
        type: "delivery",
        customerName: "Cliente Delivery",
        phone: "555-0101",
        address: "Calle Falsa 123",
        status: "ready",
        courierId: "emp-courier",
        createdAt: deliveryAt,
        fee: 20,
        paymentStatus: "unpaid",
        paymentMethod: null,
      },
    ],
    sales: [
      {
        id: "sale-1",
        code: "VTA-00001",
        orderIds: ["ord-1"],
        total: 279.56,
        subtotal: 241,
        tax: 38.56,
        cost: 90.5,
        paymentMethod: "mixed",
        payments: [
          { method: "cash", amount: 100, label: "Efectivo" },
          { method: "card", amount: 179.56 },
        ],
        createdAt: saleAt,
        employeeId: "emp-cashier",
      },
    ],
    shifts: [
      {
        id: "shift-1",
        code: "TUR-00001",
        openedBy: "emp-cashier",
        openedAt: initialAt,
        openingFloat: 500,
        status: "closed",
        closedAt: "2026-12-18T12:00:00.000Z",
        countedCash: 628,
        difference: -2,
      },
    ],
    cashMovements: [
      {
        id: "cash-1",
        shiftId: "shift-1",
        type: "in",
        amount: 50,
        reason: "Fondo extra",
        createdAt: "2026-12-18T09:30:00.000Z",
        employeeId: "emp-cashier",
      },
      {
        id: "cash-2",
        shiftId: "shift-1",
        type: "out",
        amount: 20,
        reason: "Compra hielo",
        createdAt: "2026-12-18T09:45:00.000Z",
        employeeId: "emp-cashier",
      },
    ],
    inventoryMovements: [
      movement("mov-burger-sale", "prd-burger", "Hamburguesa Clásica", -2, 20, saleAt, "sale", "Orden enviada"),
      movement("mov-burger-init", "prd-burger", "Hamburguesa Clásica", 22, 22, initialAt),
      movement("mov-pan-sale", "ing-pan", "Pan brioche", -4, 100.5, saleAt, "sale", "Consumo por receta"),
      movement("mov-pan-init", "ing-pan", "Pan brioche", 104.5, 104.5, initialAt),
      movement("mov-beef-sale", "ing-beef", "Carne de res", -2, 78, saleAt, "sale", "Consumo por receta"),
      movement("mov-beef-init", "ing-beef", "Carne de res", 80, 80, initialAt),
      movement("mov-drink-sale", "prd-drink", "Limonada", -1, 14, deliveryAt, "sale", "Orden enviada"),
      movement("mov-drink-init", "prd-drink", "Limonada", 15, 15, initialAt),
    ],
    attendance: [
      {
        id: "att-1",
        employeeId: "emp-cashier",
        employeeName: "Cajera Uno",
        checkIn: initialAt,
        checkOut: "2026-12-18T12:00:00.000Z",
      },
    ],
    audit: [
      {
        id: "aud-1",
        createdAt: initialAt,
        actor: "Cajera Uno",
        event: "ACCESO",
        detail: "Inicio de sesión por PIN",
      },
    ],
    counters: { order: 2, delivery: 1, sale: 1, shift: 1 },
  };
}

function createLegacyDatabase(payload: unknown): {
  directory: string;
  dbPath: string;
  client: PosDbClient;
  rawPayload: string;
} {
  const directory = createTempDirectory();
  const dbPath = join(directory, "pos.db");
  const client = openDatabase(dbPath);
  clients.push(client);
  client.connection.exec(
    "CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)",
  );
  const rawPayload = typeof payload === "string" ? payload : JSON.stringify(payload);
  client.connection
    .prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?)")
    .run(rawPayload, "2026-12-18T12:00:00.000Z");
  return { directory, dbPath, client, rawPayload };
}

function numberValue(row: unknown, key: string): number {
  return Number((row as Record<string, unknown>)[key]);
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const client of clients.splice(0)) client.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Migración automática v1→v2 (F2-02)", () => {
  it("migra un blob realista, verifica ventas/stock/contadores y deja respaldo y cuarentena", () => {
    const blob = realisticLegacyBlob();
    const { directory, client, rawPayload } = createLegacyDatabase(blob);

    const result = migrateV1ToV2(client);

    expect(result.status).toBe("migrated");
    expect(result.completedAt).toBeTruthy();
    expect(result.backupPath && existsSync(result.backupPath)).toBe(true);
    expect(result.quarantinePath && existsSync(result.quarantinePath)).toBe(true);
    expect(readFileSync(result.quarantinePath!, "utf8")).toBe(rawPayload);

    const backups = readdirSync(join(directory, "backups"));
    const preMigrationBackup = backups.find(
      file => file.startsWith("pre-migration-") && file.endsWith(".db"),
    );
    expect(preMigrationBackup).toBeTruthy();
    const backupDatabase = new DatabaseSync(join(directory, "backups", preMigrationBackup!));
    const backupRow = backupDatabase
      .prepare("SELECT payload FROM pos_state WHERE id = 1")
      .get() as { payload: string };
    backupDatabase.close();
    expect(backupRow.payload).toBe(rawPayload);

    const db = client.connection;
    const setting = (key: string) =>
      (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string }).value;
    expect(JSON.parse(setting("business.name"))).toBe("La Recaída Bar");
    expect(JSON.parse(setting("tax.iva_rate"))).toBe(16);
    expect(JSON.parse(setting("network.host_ip"))).toBe("192.168.1.20");
    expect(JSON.parse(setting("onboarding.completed_at"))).toBe(result.completedAt);
    expect(JSON.parse(setting("migration.v2_completed_at"))).toBe(result.completedAt);

    const activeProfile = db
      .prepare("SELECT id FROM business_profile WHERE active = 1")
      .get() as { id: string };
    expect(activeProfile.id).toBe("cafeteria");
    const tablesFlag = db
      .prepare("SELECT enabled, is_override FROM feature_flags WHERE key = 'tables.enabled' AND profile_id = 'cafeteria'")
      .get() as { enabled: number; is_override: number };
    expect(tablesFlag).toEqual({ enabled: 1, is_override: 0 });

    const deliveryZone = db
      .prepare("SELECT name, fee_cents FROM delivery_zones WHERE id = 'dz-general'")
      .get() as { name: string; fee_cents: number };
    expect(deliveryZone).toEqual({ name: "General", fee_cents: 2000 });

    const employees = db
      .prepare("SELECT id, pin_hash, rate_cents_per_hour, active FROM employees ORDER BY id")
      .all() as Array<{ id: string; pin_hash: string; rate_cents_per_hour: number; active: number }>;
    expect(employees).toEqual([
      { id: "emp-admin", pin_hash: "scrypt2:admin:salt-hash", rate_cents_per_hour: 0, active: 1 },
      { id: "emp-cashier", pin_hash: "scrypt2:cashier:salt-hash", rate_cents_per_hour: 0, active: 1 },
      { id: "emp-courier", pin_hash: "scrypt2:courier:salt-hash", rate_cents_per_hour: 0, active: 1 },
    ]);

    const categories = db
      .prepare("SELECT name, station FROM categories ORDER BY name")
      .all() as Array<{ name: string; station: string }>;
    expect(categories).toEqual([
      { name: "Bebidas", station: "bar" },
      { name: "Insumos", station: "kitchen" },
      { name: "Platos fuertes", station: "kitchen" },
      { name: "Postres", station: "kitchen" },
    ]);

    const burger = db
      .prepare("SELECT sellable, ingredient, track_stock, price_cents, cost_cents, station_override FROM products WHERE id = 'prd-burger'")
      .get() as Record<string, number | null>;
    expect(burger).toEqual({
      sellable: 1,
      ingredient: 0,
      track_stock: 1,
      price_cents: 12050,
      cost_cents: 4525,
      station_override: null,
    });
    const pan = db
      .prepare("SELECT sellable, ingredient, price_cents, cost_cents FROM products WHERE id = 'ing-pan'")
      .get() as Record<string, number>;
    expect(pan).toEqual({ sellable: 0, ingredient: 1, price_cents: 0, cost_cents: 1200 });

    const recipeRows = db
      .prepare("SELECT product_id, ingredient_id, qty FROM recipes ORDER BY ingredient_id")
      .all() as Array<{ product_id: string; ingredient_id: string; qty: number }>;
    expect(recipeRows).toEqual([
      { product_id: "prd-burger", ingredient_id: "ing-beef", qty: 1 },
      { product_id: "prd-burger", ingredient_id: "ing-pan", qty: 2 },
    ]);

    const zones = db.prepare("SELECT name FROM zones ORDER BY name").all() as Array<{ name: string }>;
    expect(zones.map(zone => zone.name)).toEqual(["Barra", "Salón"]);
    const tables = db
      .prepare("SELECT number, name FROM tables ORDER BY number, name")
      .all() as Array<{ number: string; name: string }>;
    expect(tables).toHaveLength(3);
    expect(tables.map(table => table.number).sort()).toEqual(["1", "1", "2"]);

    const orderCount = db.prepare("SELECT COUNT(*) AS count FROM orders").get() as { count: number };
    expect(numberValue(orderCount, "count")).toBe(blob.orders.length);
    const orderRows = db
      .prepare("SELECT id, status_seq, sale_id, created_by FROM orders ORDER BY id")
      .all() as Array<{ id: string; status_seq: number; sale_id: string | null; created_by: string }>;
    expect(orderRows).toEqual([
      { id: "ord-1", status_seq: 0, sale_id: "sale-1", created_by: "emp-cashier" },
      { id: "ord-delivery", status_seq: 0, sale_id: null, created_by: "emp-cashier" },
    ]);
    const itemRows = db
      .prepare("SELECT product_id, qty, unit_price_cents, unit_cost_cents, tax_rate_pct, station FROM order_items ORDER BY product_id")
      .all() as Array<Record<string, unknown>>;
    expect(itemRows).toEqual([
      {
        product_id: "prd-burger",
        qty: 2,
        unit_price_cents: 12050,
        unit_cost_cents: 4525,
        tax_rate_pct: 16,
        station: "kitchen",
      },
      {
        product_id: "prd-drink",
        qty: 1,
        unit_price_cents: 3500,
        unit_cost_cents: 1000,
        tax_rate_pct: 16,
        station: "bar",
      },
    ]);

    const salesSum = db
      .prepare("SELECT COALESCE(SUM(total_cents), 0) AS total_cents FROM sales")
      .get() as { total_cents: number };
    const expectedSalesCents = blob.sales.reduce(
      (sum, sale) => sum + toCents(sale.total),
      0,
    );
    expect(numberValue(salesSum, "total_cents")).toBe(expectedSalesCents);
    expect(expectedSalesCents).toBe(27956);
    const sale = db
      .prepare("SELECT shift_id, subtotal_cents, tax_cents, total_cents, cost_cents FROM sales WHERE id = 'sale-1'")
      .get() as Record<string, unknown>;
    expect(sale).toEqual({
      shift_id: "shift-1",
      subtotal_cents: 24100,
      tax_cents: 3856,
      total_cents: 27956,
      cost_cents: 9050,
    });
    const payments = db
      .prepare("SELECT method, amount_cents, label FROM sale_payments WHERE sale_id = 'sale-1' ORDER BY method DESC")
      .all() as Array<Record<string, unknown>>;
    expect(payments).toEqual([
      { method: "cash", amount_cents: 10000, label: "Efectivo" },
      { method: "card", amount_cents: 17956, label: null },
    ]);

    const delivery = db
      .prepare("SELECT fee_cents, courier_id, updated_at FROM deliveries WHERE id = 'del-1'")
      .get() as Record<string, unknown>;
    expect(delivery).toEqual({
      fee_cents: 2000,
      courier_id: "emp-courier",
      updated_at: "2026-12-18T11:00:00.000Z",
    });

    const shift = db
      .prepare("SELECT opening_float_cents, counted_cash_cents, expected_cash_cents, difference_cents FROM shifts WHERE id = 'shift-1'")
      .get() as Record<string, unknown>;
    expect(shift).toEqual({
      opening_float_cents: 50000,
      counted_cash_cents: 62800,
      expected_cash_cents: 63000,
      difference_cents: -200,
    });
    const cashMovements = db
      .prepare("SELECT type, amount_cents FROM cash_movements ORDER BY id")
      .all() as Array<{ type: string; amount_cents: number }>;
    expect(cashMovements).toEqual([
      { type: "in", amount_cents: 5000 },
      { type: "out", amount_cents: 2000 },
    ]);

    const stockRows = db
      .prepare("SELECT product_id, stock FROM v_product_stock")
      .all() as Array<{ product_id: string; stock: number }>;
    const stockByProduct = new Map(stockRows.map(row => [row.product_id, Number(row.stock)]));
    for (const legacyProduct of blob.products) {
      expect(stockByProduct.get(legacyProduct.id)).toBeCloseTo(legacyProduct.stock, 6);
    }
    const pastelInitial = db
      .prepare("SELECT type, qty, resulting_stock, reason FROM inventory_movements WHERE product_id = 'prd-pastel'")
      .get() as Record<string, unknown>;
    expect(pastelInitial).toEqual({
      type: "in",
      qty: 7,
      resulting_stock: 7,
      reason: "Stock inicial",
    });

    const sequences = db
      .prepare("SELECT name, value FROM sequences ORDER BY name")
      .all() as Array<{ name: string; value: number }>;
    expect(sequences).toEqual([
      { name: "delivery", value: 1 },
      { name: "event", value: 0 },
      { name: "order", value: 2 },
      { name: "sale", value: 1 },
      { name: "shift", value: 1 },
    ]);

    const migrationAudit = db
      .prepare("SELECT module, action, actor_id FROM audit_log WHERE module = 'migration'")
      .all() as Array<Record<string, unknown>>;
    expect(migrationAudit).toEqual([
      { module: "migration", action: "migrate_v1_v2", actor_id: "legacy" },
    ]);
    const legacyAudit = db
      .prepare("SELECT actor_id, actor_name, action, detail FROM audit_log WHERE module = 'legacy'")
      .all() as Array<Record<string, unknown>>;
    expect(legacyAudit).toEqual([
      {
        actor_id: "legacy",
        actor_name: "Cajera Uno",
        action: "ACCESO",
        detail: "Inicio de sesión por PIN",
      },
    ]);
    const attendance = db
      .prepare("SELECT employee_id, check_out FROM attendance WHERE id = 'att-1'")
      .get() as Record<string, unknown>;
    expect(attendance).toEqual({
      employee_id: "emp-cashier",
      check_out: "2026-12-18T12:00:00.000Z",
    });
  });

  it("aplica half-up al migrar importes con fracción de centavo (19.999 → 2000)", () => {
    const blob = realisticLegacyBlob();
    blob.sales[0]!.total = 19.999;
    blob.sales[0]!.subtotal = 19.999;
    blob.sales[0]!.tax = 0;
    blob.sales[0]!.cost = 0;
    blob.sales[0]!.payments = [{ method: "cash", amount: 19.999 }];
    const { client } = createLegacyDatabase(blob);

    expect(migrateV1ToV2(client).status).toBe("migrated");
    const sale = client.connection
      .prepare(
        "SELECT total_cents, subtotal_cents, tax_cents, cost_cents FROM sales WHERE id = 'sale-1'",
      )
      .get() as Record<string, unknown>;
    expect(sale).toEqual({
      total_cents: 2000,
      subtotal_cents: 2000,
      tax_cents: 0,
      cost_cents: 0,
    });
    const payment = client.connection
      .prepare("SELECT amount_cents FROM sale_payments WHERE sale_id = 'sale-1'")
      .get() as { amount_cents: number };
    expect(Number(payment.amount_cents)).toBe(2000);
  });

  it("migra un blob del store actual en centavos (moneyVersion 2) sin duplicar valores", () => {
    const directory = createTempDirectory("uastasi-v2-cents-blob-");
    const dbPath = join(directory, "pos.db");
    const first = new LocalPosStore(dbPath);
    stores.push(first);
    first.initialize();
    const admin = first.authenticate("1234");
    first.completeInitialSetup(admin.employee.id, {
      businessName: "Local centavos",
      profile: "restaurant",
      taxRate: 0.16,
      deliveryFee: 15,
      adminPin: "1234",
      staff: [
        { name: "Caja", role: "cashier", pin: "2222", hourlyRate: 5 },
        { name: "Cocina", role: "kitchen", pin: "4444", hourlyRate: 4 },
      ],
    });
    const storedBlob = JSON.parse(
      String(
        first
          .getDatabaseClient()
          .connection.prepare("SELECT payload FROM pos_state WHERE id = 1")
          .get()!.payload,
      ),
    ) as Record<string, unknown>;
    expect(storedBlob.moneyVersion).toBe(2);
    first.close();

    const second = new LocalPosStore(dbPath);
    stores.push(second);
    second.initialize();
    const db = second.getDatabaseClient().connection;
    const products = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
      count: number;
    };
    expect(Number(products.count)).toBe(12);
    const zone = db
      .prepare("SELECT fee_cents FROM delivery_zones WHERE id = 'dz-general'")
      .get() as { fee_cents: number };
    expect(Number(zone.fee_cents)).toBe(1500);
    const completed = db
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
      .get() as { value: string };
    expect(JSON.parse(completed.value)).toBeTruthy();
  });

  it("es idempotente: la segunda ejecución no hace nada con migration.v2_completed_at", () => {
    const { client, directory } = createLegacyDatabase(realisticLegacyBlob());
    const first = migrateV1ToV2(client);
    expect(first.status).toBe("migrated");
    const backupFolder = join(directory, "backups");
    const backupsAfterFirst = readdirSync(backupFolder).filter(file =>
      file.startsWith("pre-migration-"),
    );
    const auditAfterFirst = client.connection
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'migrate_v1_v2'")
      .get() as { count: number };

    client.connection
      .prepare(
        `UPDATE settings SET value = ? WHERE key = 'business.name'`,
      )
      .run(JSON.stringify("Nombre posterior"));
    const categoryCount = client.connection
      .prepare("SELECT COUNT(*) AS count FROM categories")
      .get() as { count: number };

    const second = migrateV1ToV2(client);

    expect(second.status).toBe("already_completed");
    const name = client.connection
      .prepare("SELECT value FROM settings WHERE key = 'business.name'")
      .get() as { value: string };
    expect(JSON.parse(name.value)).toBe("Nombre posterior");
    expect(
      readdirSync(backupFolder).filter(file => file.startsWith("pre-migration-")),
    ).toEqual(backupsAfterFirst);
    expect(
      client.connection.prepare("SELECT COUNT(*) AS count FROM categories").get(),
    ).toEqual(categoryCount);
    expect(
      client.connection
        .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'migrate_v1_v2'")
        .get(),
    ).toEqual(auditAfterFirst);
  });

  it("revierte la transacción, restaura el respaldo y detiene con MIGRATION_FAILED si falla la verificación", () => {
    const blob = realisticLegacyBlob();
    blob.products[0]!.stock = 999;
    const { directory, dbPath, client } = createLegacyDatabase(blob);

    let caught: unknown;
    try {
      migrateV1ToV2(client);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MigrationError);
    expect((caught as MigrationError).code).toBe(MIGRATION_ERROR_CODE);
    expect((caught as Error).message).toContain("MIGRATION_FAILED");
    expect((caught as Error).message).toContain("stock");

    const backups = readdirSync(join(directory, "backups")).filter(file =>
      file.startsWith("pre-migration-"),
    );
    expect(backups).toHaveLength(1);
    const backupPath = join(directory, "backups", backups[0]!);
    expect(existsSync(backupPath)).toBe(true);

    const restored = openDatabase(dbPath);
    clients.push(restored);
    const productCount = restored.connection
      .prepare("SELECT COUNT(*) AS count FROM products")
      .get() as { count: number };
    expect(numberValue(productCount, "count")).toBe(0);
    const saved = restored.connection
      .prepare("SELECT payload FROM pos_state WHERE id = 1")
      .get() as { payload: string };
    expect(JSON.parse(saved.payload)).toEqual(blob);
    const completed = restored.connection
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
      .get();
    expect(completed).toBeUndefined();
  });

  it("manda un estado corrupto a cuarentena sin marcar la migración como completada", () => {
    const corruptPayload = "{ esto no es json válido";
    const { client, directory } = createLegacyDatabase(corruptPayload);

    const result = migrateV1ToV2(client);

    expect(result.status).toBe("corrupt");
    expect(result.quarantinePath && existsSync(result.quarantinePath)).toBe(true);
    expect(readFileSync(result.quarantinePath!, "utf8")).toBe(corruptPayload);
    const quarantined = readdirSync(join(directory, "backups")).filter(
      file => file.startsWith("pos_state-v1-") && file.endsWith(".json"),
    );
    expect(quarantined).toHaveLength(1);
    const completed = client.connection
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
      .get();
    expect(completed).toBeUndefined();
  });

  it("se dispara automáticamente al arrancar LocalPosStore con un blob legado", () => {
    const directory = createTempDirectory("uastasi-v2-startup-");
    const dbPath = join(directory, "pos.db");
    const preparer = new DatabaseSync(dbPath);
    const rawPayload = JSON.stringify(realisticLegacyBlob());
    preparer.exec(
      "CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)",
    );
    preparer
      .prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?)")
      .run(rawPayload, "2026-12-18T12:00:00.000Z");
    preparer.close();

    const store = new LocalPosStore(dbPath);
    stores.push(store);
    store.initialize();

    const db = store.getDatabaseClient().connection;
    const businessName = db
      .prepare("SELECT value FROM settings WHERE key = 'business.name'")
      .get() as { value: string };
    expect(JSON.parse(businessName.value)).toBe("La Recaída Bar");
    const productCount = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
      count: number;
    };
    expect(numberValue(productCount, "count")).toBe(5);
    const completed = db
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
      .get() as { value: string };
    expect(JSON.parse(completed.value)).toBeTruthy();
  });
});

describe("Endurecimiento post-auditoría v1→v2 (F2-12)", () => {
  it("reconcilia un producto creado por UI con historial parcial (stock 7, ventas -3)", () => {
    const blob = realisticLegacyBlob();
    blob.products.push({
      id: "prd-ui",
      sku: "UI-001",
      name: "Producto UI",
      type: "sellable" as const,
      category: "Platos fuertes",
      price: 50,
      cost: 20,
      stock: 7,
      minStock: 1,
      station: "kitchen" as const,
      active: true,
      emoji: "🍟",
      recipe: [],
    });
    blob.inventoryMovements.push({
      id: "mov-ui-sale",
      productId: "prd-ui",
      productName: "Producto UI",
      type: "sale",
      qty: -3,
      reason: "Orden enviada",
      createdAt: "2026-12-18T10:10:00.000Z",
      employeeId: "emp-cashier",
      resultingStock: 7,
    });
    const { client } = createLegacyDatabase(blob);

    const result = migrateV1ToV2(client);
    expect(result.status).toBe("migrated");

    const db = client.connection;
    const view = db
      .prepare("SELECT stock FROM v_product_stock WHERE product_id = 'prd-ui'")
      .get() as { stock: number };
    expect(Number(view.stock)).toBeCloseTo(7, 6);
    const sum = db
      .prepare("SELECT COALESCE(SUM(qty), 0) AS qty FROM inventory_movements WHERE product_id = 'prd-ui'")
      .get() as { qty: number };
    expect(Number(sum.qty)).toBeCloseTo(7, 6);
    const adjustment = db
      .prepare(
        "SELECT type, qty, reason, employee_id, resulting_stock, created_at FROM inventory_movements WHERE product_id = 'prd-ui' AND type = 'adjustment'",
      )
      .get() as Record<string, unknown>;
    expect(adjustment).toEqual({
      type: "adjustment",
      qty: 10,
      reason: "Conciliación de migración v1→v2",
      employee_id: "system",
      resulting_stock: 10,
      created_at: "2026-12-18T10:09:59.999Z",
    });
    // Debe ordenarse antes que el movimiento más antiguo.
    const oldest = db
      .prepare(
        "SELECT created_at FROM inventory_movements WHERE product_id = 'prd-ui' ORDER BY created_at ASC LIMIT 1",
      )
      .get() as { created_at: string };
    expect(oldest.created_at).toBe("2026-12-18T10:09:59.999Z");
  });

  it("inserta conciliación ante drift deliberado y pasa la verificación aditiva", () => {
    const blob = realisticLegacyBlob();
    // El último movimiento conserva resulting_stock=14 (= stock del blob), pero la suma
    // con signo da 10 - 1 = 9; debe insertarse un ajuste de +5 antes del histórico.
    const initMovement = blob.inventoryMovements.find(m => m.id === "mov-drink-init")!;
    initMovement.qty = 10;
    const { client } = createLegacyDatabase(blob);

    expect(() => migrateV1ToV2(client)).not.toThrow();

    const db = client.connection;
    const sum = db
      .prepare("SELECT COALESCE(SUM(qty), 0) AS qty FROM inventory_movements WHERE product_id = 'prd-drink'")
      .get() as { qty: number };
    expect(Number(sum.qty)).toBeCloseTo(14, 6);
    const adjustment = db
      .prepare(
        "SELECT qty, reason, resulting_stock, created_at FROM inventory_movements WHERE product_id = 'prd-drink' AND type = 'adjustment'",
      )
      .get() as Record<string, unknown>;
    expect(adjustment).toEqual({
      qty: 5,
      reason: "Conciliación de migración v1→v2",
      resulting_stock: 5,
      created_at: "2026-12-18T08:59:59.999Z",
    });
  });

  it("migra empleados desactivados como active=0", () => {
    const blob = realisticLegacyBlob();
    blob.employees.push({
      id: "emp-old",
      name: "Cajero Antiguo",
      role: "cashier" as const,
      pinHash: "scrypt2:old:salt-hash",
      active: false,
      hourlyRate: 0,
    });
    const { client } = createLegacyDatabase(blob);

    expect(migrateV1ToV2(client).status).toBe("migrated");
    const row = client.connection
      .prepare("SELECT active FROM employees WHERE id = 'emp-old'")
      .get() as { active: number };
    expect(Number(row.active)).toBe(0);
  });

  it("resuelve createdBy duplicado/desconocido/renombrado de forma determinista y lo cuenta en auditoría", () => {
    const blob = realisticLegacyBlob();
    blob.employees.push(
      {
        id: "emp-zzz",
        name: "Cajera Uno",
        role: "cashier" as const,
        pinHash: "scrypt2:zzz:salt-hash",
        active: true,
        hourlyRate: 6,
      },
      {
        id: "emp-aaa",
        name: "Cajera Uno",
        role: "cashier" as const,
        pinHash: "scrypt2:aaa:salt-hash",
        active: true,
        hourlyRate: 7,
      },
      {
        id: "emp-inactive",
        name: "Doble Nombre",
        role: "cashier" as const,
        pinHash: "scrypt2:inactivo:salt-hash",
        active: false,
        hourlyRate: 4,
      },
      {
        id: "emp-active",
        name: "DOBLE NOMBRE",
        role: "cashier" as const,
        pinHash: "scrypt2:activo:salt-hash",
        active: true,
        hourlyRate: 5,
      },
    );
    const baseOrder = blob.orders[0]!;
    blob.orders = [
      { ...baseOrder, id: "ord-dup", code: "ORD-00001", createdBy: "Cajera Uno" },
      { ...baseOrder, id: "ord-case", code: "ORD-00002", createdBy: "cajera uno" },
      { ...baseOrder, id: "ord-inactive", code: "ORD-00003", createdBy: "Doble Nombre" },
      { ...baseOrder, id: "ord-unknown", code: "ORD-00004", createdBy: "Empleado Renombrado" },
    ];
    blob.counters.order = 4;
    const { client } = createLegacyDatabase(blob);

    const result = migrateV1ToV2(client);
    expect(result.status).toBe("migrated");
    expect(result.payloadSha256).toBe(sha256Hex(JSON.stringify(blob)));

    const db = client.connection;
    const createdBy = (orderId: string) =>
      (
        db.prepare("SELECT created_by FROM orders WHERE id = ?").get(orderId) as {
          created_by: string;
        }
      ).created_by;
    expect(createdBy("ord-dup")).toBe("emp-aaa");
    expect(createdBy("ord-case")).toBe("emp-aaa");
    // Entre dos empleados con el mismo nombre, gana el activo aunque su id sea mayor.
    expect(createdBy("ord-inactive")).toBe("emp-active");
    // Nombre desconocido/renombrado cae al admin de respaldo.
    expect(createdBy("ord-unknown")).toBe("emp-admin");

    const audit = db
      .prepare("SELECT detail FROM audit_log WHERE action = 'migrate_v1_v2'")
      .get() as { detail: string };
    expect(audit.detail).toContain("created_by_ambiguous=3");
    expect(audit.detail).toContain("created_by_unresolved=1");
    expect(audit.detail).toContain('"emp-aaa":7');
    expect(audit.detail).toContain('"emp-zzz":6');
    expect(audit.detail).toContain("tax_rate_pct histórico usa la tasa vigente");
    expect(audit.detail).toContain("service_fee_cents=0");
  });

  it("cuadra pagos mixtos con centavos impares contra total_cents exacto", () => {
    const blob = realisticLegacyBlob();
    blob.sales[0]!.total = 100.01;
    blob.sales[0]!.subtotal = 86.22;
    blob.sales[0]!.tax = 13.79;
    blob.sales[0]!.payments = [
      { method: "cash", amount: 33.33, label: "Efectivo" },
      { method: "card", amount: 33.33 },
      { method: "transfer", amount: 33.35 },
    ];
    const { client } = createLegacyDatabase(blob);

    expect(migrateV1ToV2(client).status).toBe("migrated");
    const row = client.connection
      .prepare(
        `SELECT s.total_cents AS total_cents,
                (SELECT SUM(amount_cents) FROM sale_payments sp WHERE sp.sale_id = s.id) AS paid_cents
         FROM sales s WHERE s.id = 'sale-1'`,
      )
      .get() as { total_cents: number; paid_cents: number };
    expect(Number(row.total_cents)).toBe(10001);
    expect(Number(row.paid_cents)).toBe(10001);
  });

  it("marca station_override cuando una categoría mezcla estaciones", () => {
    const blob = realisticLegacyBlob();
    blob.products.push({
      id: "prd-snack",
      sku: "SNK-001",
      name: "Botana de cocina",
      type: "sellable" as const,
      category: "Bebidas",
      price: 25,
      cost: 8,
      stock: 5,
      minStock: 1,
      station: "kitchen" as const,
      active: true,
      emoji: "🍿",
      recipe: [],
    });
    const { client } = createLegacyDatabase(blob);

    expect(migrateV1ToV2(client).status).toBe("migrated");
    const db = client.connection;
    const category = db
      .prepare("SELECT station FROM categories WHERE name = 'Bebidas'")
      .get() as { station: string };
    expect(category.station).toBe("bar");
    const override = db
      .prepare("SELECT station_override FROM products WHERE id = 'prd-snack'")
      .get() as { station_override: string | null };
    expect(override.station_override).toBe("kitchen");
    const same = db
      .prepare("SELECT station_override FROM products WHERE id = 'prd-drink'")
      .get() as { station_override: string | null };
    expect(same.station_override).toBeNull();
  });

  it("deja una instalación fresca en not_ready, sin respaldo ni marcador, con settings sembrados", () => {
    const directory = createTempDirectory("uastasi-v2-fresh-");
    const dbPath = join(directory, "pos.db");
    const preparer = new DatabaseSync(dbPath);
    const blob = realisticLegacyBlob();
    blob.settings.setupCompleted = false;
    const rawPayload = JSON.stringify(blob);
    preparer.exec(
      "CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)",
    );
    preparer
      .prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?)")
      .run(rawPayload, "2026-12-18T12:00:00.000Z");
    preparer.close();

    const previousPin = process.env.UASTASI_INITIAL_ADMIN_PIN;
    process.env.UASTASI_INITIAL_ADMIN_PIN = previousPin || "1234";
    try {
      const store = new LocalPosStore(dbPath);
      stores.push(store);
      store.initialize();
      const db = store.getDatabaseClient().connection;

      // initializeConfiguration siembra los defaults (null), pero no se marca la migración.
      const marker = db
        .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
        .get() as { value: string };
      expect(JSON.parse(marker.value)).toBeNull();
      const hash = db
        .prepare("SELECT value FROM settings WHERE key = 'migration.v2_payload_sha256'")
        .get() as { value: string };
      expect(JSON.parse(hash.value)).toBeNull();
      expect(existsSync(join(directory, "backups"))).toBe(false);
      expect(getMigrationHealth().status).toBe("not_ready");

      const productCount = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
        count: number;
      };
      expect(Number(productCount.count)).toBe(0);
      const settingsCount = db.prepare("SELECT COUNT(*) AS count FROM settings").get() as {
        count: number;
      };
      expect(Number(settingsCount.count)).toBeGreaterThan(0);
      const flagsCount = db.prepare("SELECT COUNT(*) AS count FROM feature_flags").get() as {
        count: number;
      };
      expect(Number(flagsCount.count)).toBeGreaterThan(0);
      const profilesCount = db
        .prepare("SELECT COUNT(*) AS count FROM business_profile")
        .get() as { count: number };
      expect(Number(profilesCount.count)).toBeGreaterThan(0);
    } finally {
      if (previousPin === undefined) delete process.env.UASTASI_INITIAL_ADMIN_PIN;
      else process.env.UASTASI_INITIAL_ADMIN_PIN = previousPin;
    }
  });

  it("detecta divergencia si el blob cambia tras migrar, audita y no borra v2", () => {
    const blob = realisticLegacyBlob();
    const { client } = createLegacyDatabase(blob);
    expect(migrateV1ToV2(client).status).toBe("migrated");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const changed = realisticLegacyBlob();
      changed.settings.businessName = "La Recaída Bar Renovada";
      client.connection
        .prepare("UPDATE pos_state SET payload = ? WHERE id = 1")
        .run(JSON.stringify(changed));

      const second = migrateV1ToV2(client);
      expect(second.status).toBe("diverged");
      expect(second.payloadSha256).toBe(sha256Hex(JSON.stringify(changed)));
      expect(warn).toHaveBeenCalled();
      expect(getMigrationHealth().diverged).toBe(true);

      const products = client.connection
        .prepare("SELECT COUNT(*) AS count FROM products")
        .get() as { count: number };
      expect(Number(products.count)).toBe(5);
      const divergedAudit = client.connection
        .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'migration_diverged'")
        .get() as { count: number };
      expect(Number(divergedAudit.count)).toBe(1);
      // El marcador y el hash no se tocan automáticamente.
      const marker = client.connection
        .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
        .get() as { value: string };
      expect(JSON.parse(marker.value)).toBeTruthy();
    } finally {
      warn.mockRestore();
    }
  });

  it("remigrate-v2 exige --force en divergencia, respalda .bak, registra pasos y no duplica stock/pagos", () => {
    const blob = realisticLegacyBlob();
    const { client, directory } = createLegacyDatabase(blob);
    expect(migrateV1ToV2(client).status).toBe("migrated");

    const changed = realisticLegacyBlob();
    changed.settings.businessName = "La Recaída Bar Renovada";
    const pastel = changed.products.find(p => p.id === "prd-pastel")!;
    pastel.stock = 9;
    const changedPayload = JSON.stringify(changed);
    client.connection
      .prepare("UPDATE pos_state SET payload = ? WHERE id = 1")
      .run(changedPayload);

    const backupsBefore = readdirSync(join(directory, "backups"));
    expect(() => remigrateV1ToV2(client, { log: () => {} })).toThrow(/--force/);
    // El rechazo es de solo lectura: ni tablas ni respaldos se tocan.
    expect(readdirSync(join(directory, "backups"))).toEqual(backupsBefore);
    expect(
      Number(
        (client.connection.prepare("SELECT COUNT(*) AS count FROM products").get() as { count: number })
          .count,
      ),
    ).toBe(5);

    const logs: string[] = [];
    const result = remigrateV1ToV2(client, { force: true, log: line => logs.push(line) });
    expect(result.status).toBe("remigrated");
    expect(result.migration.status).toBe("migrated");
    expect(result.migration.payloadSha256).toBe(sha256Hex(changedPayload));
    expect(result.hashBefore).toBe(sha256Hex(changedPayload));
    expect(result.hashAfter).toBe(sha256Hex(changedPayload));
    expect(result.backupPath && result.backupPath.endsWith(".bak")).toBe(true);
    expect(result.backupPath && existsSync(result.backupPath)).toBe(true);
    expect(result.cleanedRows.products).toBe(5);
    const logText = logs.join("\n");
    expect(logText).toContain("precheck status=diverged force=true");
    expect(logText).toContain("cleanup table=products rows_removed=5");
    expect(logText).toContain("populate table=products rows=5");
    expect(logText).toContain(`hash_before=${sha256Hex(changedPayload)}`);
    expect(logText).toContain(`hash_after=${sha256Hex(changedPayload)}`);

    const db = client.connection;
    const name = db
      .prepare("SELECT value FROM settings WHERE key = 'business.name'")
      .get() as { value: string };
    expect(JSON.parse(name.value)).toBe("La Recaída Bar Renovada");
    const stock = db
      .prepare("SELECT stock FROM v_product_stock WHERE product_id = 'prd-pastel'")
      .get() as { stock: number };
    expect(Number(stock.stock)).toBe(9);
    const sum = db
      .prepare("SELECT COALESCE(SUM(qty), 0) AS qty FROM inventory_movements WHERE product_id = 'prd-pastel'")
      .get() as { qty: number };
    expect(Number(sum.qty)).toBe(9);
    const storedHash = db
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_payload_sha256'")
      .get() as { value: string };
    expect(JSON.parse(storedHash.value)).toBe(sha256Hex(changedPayload));

    // Los pagos y movimientos conservan exactamente las filas del blob (sin duplicados).
    const expectedPayments = changed.sales.reduce(
      (total, sale) => total + (sale.payments.length > 0 ? sale.payments.length : 1),
      0,
    );
    const payments = db
      .prepare("SELECT COUNT(*) AS count FROM sale_payments")
      .get() as { count: number };
    expect(Number(payments.count)).toBe(expectedPayments);
    expect(migrateV1ToV2(client).status).toBe("already_completed");
  });

  it("remigrate-v2 rechaza una base not_ready sin --force y con --force la migra con respaldo", () => {
    const blob = realisticLegacyBlob();
    blob.settings.setupCompleted = false;
    const { client, directory } = createLegacyDatabase(blob);
    expect(() => remigrateV1ToV2(client, { log: () => {} })).toThrow(/not_ready/);
    expect(existsSync(join(directory, "backups"))).toBe(false);

    const logs: string[] = [];
    const result = remigrateV1ToV2(client, { force: true, log: line => logs.push(line) });
    expect(result.status).toBe("remigrated");
    expect(result.migration.status).toBe("migrated");
    expect(result.backupPath && existsSync(result.backupPath)).toBe(true);
    expect(logs.join("\n")).toContain("precheck status=not_ready force=true");
    const marker = client.connection
      .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
      .get() as { value: string };
    expect(JSON.parse(marker.value)).toBeTruthy();
  });

  it("remigrate-v2 sobre base ya migrada con el mismo hash es no-op sin duplicar stock ni pagos", () => {
    const blob = realisticLegacyBlob();
    const { client, directory } = createLegacyDatabase(blob);
    expect(migrateV1ToV2(client).status).toBe("migrated");

    const db = client.connection;
    const snapshot = () => ({
      movements: Number(
        (db.prepare("SELECT COUNT(*) AS count FROM inventory_movements").get() as { count: number })
          .count,
      ),
      payments: Number(
        (db.prepare("SELECT COUNT(*) AS count FROM sale_payments").get() as { count: number })
          .count,
      ),
      stockSum: Number(
        (db.prepare("SELECT COALESCE(SUM(qty), 0) AS qty FROM inventory_movements").get() as {
          qty: number;
        }).qty,
      ),
    });
    const before = snapshot();
    const backupsBefore = readdirSync(join(directory, "backups"));

    const logs: string[] = [];
    const result = remigrateV1ToV2(client, { log: line => logs.push(line) });
    expect(result.status).toBe("noop");
    expect(result.migration.status).toBe("already_completed");
    expect(result.cleanedRows).toEqual({});
    expect(result.backupPath).toBeUndefined();
    expect(snapshot()).toEqual(before);
    expect(readdirSync(join(directory, "backups"))).toEqual(backupsBefore);
    expect(logs.join("\n")).toContain("no-op");
  });

  it("scripts/remigrate-v2.mjs sale distinto de cero en divergencia sin --force y con --force deja .bak", () => {
    const blob = realisticLegacyBlob();
    const { client, dbPath, directory } = createLegacyDatabase(blob);
    expect(migrateV1ToV2(client).status).toBe("migrated");
    const changed = realisticLegacyBlob();
    changed.settings.businessName = "La Recaída Bar CLI";
    client.connection
      .prepare("UPDATE pos_state SET payload = ? WHERE id = 1")
      .run(JSON.stringify(changed));
    client.close();

    const script = new URL("../../scripts/remigrate-v2.mjs", import.meta.url).pathname;
    const refused = spawnSync(process.execPath, [script, dbPath], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(refused.status).not.toBe(0);
    expect(`${refused.stdout}${refused.stderr}`).toContain("--force");
    const afterRefusal = new DatabaseSync(dbPath);
    const retained = afterRefusal
      .prepare("SELECT COUNT(*) AS count FROM products")
      .get() as { count: number };
    afterRefusal.close();
    expect(Number(retained.count)).toBe(5);

    const forced = spawnSync(process.execPath, [script, "--force", dbPath], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(forced.status).toBe(0);
    expect(forced.stdout).toContain("precheck status=diverged force=true");
    expect(forced.stdout).toContain("cleanup table=products rows_removed=5");
    const backups = readdirSync(join(directory, "backups"));
    expect(backups.some(file => file.startsWith("remigrate-") && file.endsWith(".bak"))).toBe(true);

    const verify = new DatabaseSync(dbPath);
    const name = verify
      .prepare("SELECT value FROM settings WHERE key = 'business.name'")
      .get() as { value: string };
    verify.close();
    expect(JSON.parse(name.value)).toBe("La Recaída Bar CLI");
  });

  it("deduplica el ajuste aditivo de conciliación de stock por producto", () => {
    const blob = realisticLegacyBlob();
    const { client } = createLegacyDatabase(blob);
    expect(migrateV1ToV2(client).status).toBe("migrated");
    const db = client.connection;
    db.prepare("DELETE FROM inventory_movements WHERE product_id = ? AND type = 'adjustment'").run(
      "prd-burger",
    );

    const first = insertStockReconciliationAdjustment(db, {
      productId: "prd-burger",
      productName: "Hamburguesa",
      qty: 1.5,
      resultingStock: 1.5,
      createdAt: "2026-12-18T08:59:59.999Z",
    });
    const second = insertStockReconciliationAdjustment(db, {
      productId: "prd-burger",
      productName: "Hamburguesa",
      qty: 1.5,
      resultingStock: 1.5,
      createdAt: "2026-12-18T08:59:59.999Z",
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    const rows = db
      .prepare(
        "SELECT id, qty, reason FROM inventory_movements WHERE product_id = ? AND type = 'adjustment'",
      )
      .all("prd-burger") as Array<{ id: string; qty: number; reason: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "migration-adjustment-prd-burger",
      reason: STOCK_RECONCILIATION_REASON,
    });
    expect(Number(rows[0]!.qty)).toBe(1.5);
  });
});
