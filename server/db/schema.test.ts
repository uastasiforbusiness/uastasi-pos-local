import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "./client";
import { applyCoreSchema } from "./migrations";
import type { SqliteDb } from "./sqlite";

const clients: PosDbClient[] = [];

const EXPECTED_TABLES = [
  "attendance",
  "audit_log",
  "business_profile",
  "cash_movements",
  "categories",
  "deliveries",
  "delivery_zones",
  "employees",
  "event_outbox",
  "feature_flags",
  "inventory_movements",
  "kds_acks",
  "order_items",
  "orders",
  "payment_methods",
  "print_jobs",
  "printer_routes",
  "printers",
  "processed_commands",
  "products",
  "recipes",
  "sale_payments",
  "sales",
  "sequences",
  "sessions",
  "settings",
  "shifts",
  "tables",
  "zones",
];

const TS = "2026-12-17T10:00:00.000Z";

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  clients.push(client);
  applyCoreSchema(client.connection);
  return client;
}

function seedBase(db: SqliteDb): void {
  db.prepare(
    `INSERT INTO business_profile (id, name, active, activated_at, updated_by, updated_at)
     VALUES (?, ?, 1, ?, ?, ?)`,
  ).run("restaurante", "Restaurante", TS, "emp-admin", TS);

  db.prepare(
    `INSERT INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, 'admin', ?, 1, 0, ?, ?)`,
  ).run("emp-admin", "Administrador", "scrypt2:test:hash", TS, TS);

  db.prepare(
    `INSERT INTO categories (id, name, station, sort_order, active, updated_by, updated_at)
     VALUES (?, ?, 'kitchen', 0, 1, ?, ?)`,
  ).run("cat-platos", "Platos fuertes", "emp-admin", TS);

  db.prepare(
    `INSERT INTO products (id, sku, name, category_id, sellable, ingredient, track_stock, price_cents, cost_cents, updated_by, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, 1, 10000, 4000, ?, ?)`,
  ).run("prd-1", "SKU-1", "Hamburguesa", "cat-platos", "emp-admin", TS);

  db.prepare(
    `INSERT INTO products (id, sku, name, category_id, sellable, ingredient, track_stock, price_cents, cost_cents, updated_by, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, 1, 5000, 2000, ?, ?)`,
  ).run("prd-2", "SKU-2", "Café", "cat-platos", "emp-admin", TS);

  db.prepare(
    `INSERT INTO inventory_movements (id, product_id, product_name, type, qty, reason, resulting_stock, employee_id, created_at)
     VALUES (?, ?, ?, 'in', 10, 'Stock inicial', 10, ?, ?)`,
  ).run("mov-1", "prd-1", "Hamburguesa", "emp-admin", TS);

  db.prepare(
    `INSERT INTO inventory_movements (id, product_id, product_name, type, qty, reason, resulting_stock, employee_id, created_at)
     VALUES (?, ?, ?, 'sale', -3, 'Venta', 7, ?, ?)`,
  ).run("mov-2", "prd-1", "Hamburguesa", "emp-admin", "2026-12-17T10:05:00.000Z");

  db.prepare(
    `INSERT INTO zones (id, name, profile_id, active, updated_by, updated_at)
     VALUES (?, ?, 'restaurante', 1, ?, ?)`,
  ).run("zone-1", "Salón", "emp-admin", TS);

  db.prepare(
    `INSERT INTO tables (id, zone_id, number, name, capacity, active, updated_by, updated_at)
     VALUES (?, ?, ?, ?, 4, 1, ?, ?)`,
  ).run("tbl-1", "zone-1", "1", "Mesa 1", "emp-admin", TS);

  db.prepare(
    `INSERT INTO tables (id, zone_id, number, name, capacity, active, updated_by, updated_at)
     VALUES (?, ?, ?, ?, 2, 1, ?, ?)`,
  ).run("tbl-2", "zone-1", "2", "Mesa 2", "emp-admin", TS);
}

function insertOrder(
  db: SqliteDb,
  input: {
    id: string;
    code: string;
    tableId: string;
    status?: string;
    paymentStatus?: string;
  },
): void {
  db.prepare(
    `INSERT INTO orders (id, code, group_id, origin, station, status, table_id, payment_status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'table', 'kitchen', ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.code,
    `grp-${input.id}`,
    input.status ?? "pending",
    input.tableId,
    input.paymentStatus ?? "unpaid",
    "emp-admin",
    TS,
    TS,
  );
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("Esquema v2 (F2-01)", () => {
  it("crea todas las tablas, índices y vistas en :memory: de forma idempotente con foreign_keys=ON", () => {
    const client = createClient();
    expect(() => applyCoreSchema(client.connection)).not.toThrow();

    const foreignKeys = client.connection.prepare("PRAGMA foreign_keys").get() as {
      foreign_keys: number;
    };
    expect(foreignKeys.foreign_keys).toBe(1);

    const objects = client.connection
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ type: string; name: string }>;

    const tables = objects
      .filter((object) => object.type === "table")
      .map((object) => object.name)
      .sort();
    const views = objects
      .filter((object) => object.type === "view")
      .map((object) => object.name)
      .sort();

    expect(tables).toEqual([...EXPECTED_TABLES].sort());
    expect(views).toEqual(["v_product_stock", "v_table_status"]);
    expect(client.connection.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("rechaza valores inválidos mediante CHECK y respeta índices únicos parciales", () => {
    const client = createClient();
    seedBase(client.connection);

    // Un producto no puede ser ni vendible ni insumo a la vez.
    expect(() =>
      client.connection
        .prepare(
          `INSERT INTO products (id, sku, name, category_id, sellable, ingredient, track_stock, price_cents, cost_cents, updated_by, updated_at)
           VALUES (?, ?, ?, ?, 0, 0, 1, 0, 0, ?, ?)`,
        )
        .run("prd-invalid", "SKU-X", "Inválido", "cat-platos", "emp-admin", TS),
    ).toThrow();

    // El ledger no acepta cantidad cero.
    expect(() =>
      client.connection
        .prepare(
          `INSERT INTO inventory_movements (id, product_id, product_name, type, qty, reason, resulting_stock, employee_id, created_at)
           VALUES (?, ?, ?, 'adjustment', 0, 'Ajuste', 7, ?, ?)`,
        )
        .run("mov-zero", "prd-1", "Hamburguesa", "emp-admin", TS),
    ).toThrow();

    // Un solo fichaje abierto por empleado.
    const insertAttendance = (id: string) =>
      client.connection
        .prepare(
          `INSERT INTO attendance (id, employee_id, employee_name, check_in)
           VALUES (?, ?, ?, ?)`,
        )
        .run(id, "emp-admin", "Administrador", TS);
    insertAttendance("att-1");
    expect(() => insertAttendance("att-2")).toThrow();

    // Un solo turno abierto.
    const insertShift = (id: string) =>
      client.connection
        .prepare(
          `INSERT INTO shifts (id, code, opened_by, opened_at, status)
           VALUES (?, ?, ?, ?, 'open')`,
        )
        .run(id, `SHIFT-${id}`, "emp-admin", TS);
    insertShift("shift-1");
    expect(() => insertShift("shift-2")).toThrow();
  });

  it("v_product_stock devuelve el stock derivado del último movimiento del ledger", () => {
    const client = createClient();
    seedBase(client.connection);

    const initial = client.connection
      .prepare("SELECT product_id, stock FROM v_product_stock ORDER BY product_id")
      .all();
    expect(initial).toEqual([
      { product_id: "prd-1", stock: 7 },
      { product_id: "prd-2", stock: 0 },
    ]);

    client.connection
      .prepare(
        `INSERT INTO inventory_movements (id, product_id, product_name, type, qty, reason, resulting_stock, employee_id, created_at)
         VALUES (?, ?, ?, 'adjustment', 3, 'Conteo físico', 10, ?, ?)`,
      )
      .run("mov-3", "prd-1", "Hamburguesa", "emp-admin", "2026-12-17T11:00:00.000Z");

    const updated = client.connection
      .prepare("SELECT stock FROM v_product_stock WHERE product_id = ?")
      .get("prd-1");
    expect(updated).toEqual({ stock: 10 });
  });

  it("v_table_status deriva occupied/free según comandas impagas no canceladas", () => {
    const client = createClient();
    seedBase(client.connection);

    const statusOf = (tableId: string) =>
      (
        client.connection
          .prepare("SELECT status FROM v_table_status WHERE table_id = ?")
          .get(tableId) as { status: string }
      ).status;

    // Sin comandas: ambas libres.
    expect(statusOf("tbl-1")).toBe("free");
    expect(statusOf("tbl-2")).toBe("free");

    insertOrder(client.connection, { id: "ord-1", code: "ORD-1", tableId: "tbl-1" });
    insertOrder(client.connection, {
      id: "ord-2",
      code: "ORD-2",
      tableId: "tbl-2",
      status: "cancelled",
    });
    expect(statusOf("tbl-1")).toBe("occupied");
    expect(statusOf("tbl-2")).toBe("free");

    // Una comanda pagada deja de ocupar la mesa.
    client.connection
      .prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?")
      .run("ord-1");
    expect(statusOf("tbl-1")).toBe("free");

    // Otra comanda impaga (aunque entregada) vuelve a ocupar la mesa.
    insertOrder(client.connection, {
      id: "ord-3",
      code: "ORD-3",
      tableId: "tbl-1",
      status: "delivered",
    });
    expect(statusOf("tbl-1")).toBe("occupied");
  });
});
