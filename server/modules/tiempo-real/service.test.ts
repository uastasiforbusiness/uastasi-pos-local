import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../../db/client";
import {
  REALTIME_EVENT_POLICY,
  buildRealtimeEvent,
  buildStateSnapshot,
  canRoleReceiveEvent,
  currentEventSeq,
  filterEventForSession,
  nextEventSeq,
  reconcileEventSequence,
  projectStateForRole,
  rolesForRealtimeEvent,
} from "./service";

const clients: PosDbClient[] = [];

function createSequenceClient(): PosDbClient {
  const client = openDatabase(":memory:");
  client.connection.exec(
    `CREATE TABLE sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0)`,
  );
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

const kitchenOrder = {
  id: "ord-k",
  station: "kitchen",
  status: "pending",
  items: [{ productId: "p-1", qty: 1 }],
};
const barOrder = {
  id: "ord-b",
  station: "bar",
  status: "pending",
  items: [{ productId: "p-2", qty: 1 }],
};
const snapshotFixture = () => ({
  settings: { businessName: "Bar", features: { kitchenStation: true } },
  permissions: { admin: ["*"] },
  generatedAt: "2026-12-18T10:00:00.000Z",
  server: {
    startedAt: "2026-12-18T09:00:00.000Z",
    connectedStations: 2,
    port: 3000,
    ticketDisclaimer: "Comprobante",
    dataLocation: "/secreto/pos.db",
    backups: [{ fileName: "backup.db" }],
    legacyPins: 0,
  },
  products: [
    { id: "p-1", name: "Hamburguesa", type: "sellable", active: true, price: 10, cost: 4, recipe: [] },
    { id: "p-2", name: "Cerveza", type: "sellable", active: true, price: 5, cost: 2, recipe: [] },
    { id: "p-3", name: "Inactivo", type: "sellable", active: false, price: 1, cost: 1, recipe: [] },
    { id: "ing-1", name: "Pan", type: "ingredient", active: true, price: 0, cost: 1, recipe: [] },
  ],
  tables: [{ id: "t-1", name: "Mesa 1", status: "free" }],
  orders: [kitchenOrder, barOrder],
  deliveries: [
    { id: "d-1", code: "DEL-1", type: "delivery", customerName: "Ana", status: "ready", courierId: "courier-a", createdAt: "2026-12-18T09:30:00.000Z", fee: 30 },
    { id: "d-2", code: "DEL-2", type: "delivery", customerName: "Luis", status: "ready", courierId: "courier-b", createdAt: "2026-12-18T09:40:00.000Z", fee: 30 },
  ],
  sales: [{ id: "sale-1", total: 100 }],
  shifts: [{ id: "shift-1", status: "closed" }],
  cashMovements: [{ id: "cm-1" }],
  inventoryMovements: [{ id: "im-1" }],
  attendance: [{ id: "att-1" }],
  audit: [{ id: "audit-1" }],
  reports: { total: 100 },
  openShift: null,
  employees: [{ id: "e-1", name: "Caja", role: "cashier" }],
});

describe("módulo Tiempo Real — snapshot y política de eventos (F2-08)", () => {
  it("proyecta kitchen sin ventas, caja, auditoría, empleados ni reparto y sin costos", () => {
    const state = snapshotFixture();
    const kitchen = projectStateForRole(state, "kitchen", "e-cocina", { station: "kitchen" });

    expect(kitchen.orders).toEqual([kitchenOrder]);
    expect(kitchen.settings).toBeDefined();
    const keys = [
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
    ];
    for (const key of keys) {
      expect(kitchen, key).not.toHaveProperty(key);
    }
    const products = kitchen.products as Array<Record<string, unknown>>;
    expect(products.map(product => product.id)).toEqual(["p-1", "p-2"]);
    for (const product of products) {
      expect(product).not.toHaveProperty("cost");
      expect(product).not.toHaveProperty("recipe");
    }

    const snapshot = buildStateSnapshot(state, "kitchen", "e-cocina", 7, { station: "bar" });
    expect(snapshot.seq).toBe(7);
    expect(snapshot.generatedAt).toBe("2026-12-18T10:00:00.000Z");
    expect(snapshot.orders).toEqual([barOrder]);
  });

  it("filtra waiter, cashier, courier y admin según su rol", () => {
    const state = snapshotFixture();

    const cashier = projectStateForRole(state, "cashier");
    expect(cashier).not.toHaveProperty("audit");
    expect(cashier.sales).toBeDefined();
    expect(cashier.shifts).toBeDefined();
    expect((cashier.server as Record<string, unknown>).dataLocation).toBeUndefined();
    expect((cashier.server as Record<string, unknown>).backups).toBeUndefined();

    const waiter = projectStateForRole(state, "waiter");
    expect(waiter.tables).toBeDefined();
    expect(waiter.orders).toHaveLength(2);
    expect((waiter.deliveries as Array<Record<string, unknown>>)[0]).not.toHaveProperty("fee");

    const courier = projectStateForRole(state, "courier", "courier-a");
    expect(courier.deliveries).toEqual([state.deliveries[0]]);
    expect(courier.employees).toBeDefined();
    expect(courier).not.toHaveProperty("sales");
    expect(courier).not.toHaveProperty("audit");

    const admin = projectStateForRole(state, "admin");
    expect(admin).toBe(state);
    expect(admin.audit).toBeDefined();
  });

  it("autoriza eventos solo a los roles de la política y filtra estación/asignación", () => {
    for (const role of ["kitchen", "waiter", "cashier", "admin"] as const) {
      expect(canRoleReceiveEvent("order:created", role), role).toBe(true);
    }
    expect(canRoleReceiveEvent("order:created", "courier")).toBe(false);
    for (const role of ["kitchen", "waiter"] as const) {
      expect(canRoleReceiveEvent("sale:completed", role), role).toBe(false);
      expect(canRoleReceiveEvent("shift:closed", role), role).toBe(false);
      expect(canRoleReceiveEvent("audit:fraudAlert", role), role).toBe(false);
    }
    expect(canRoleReceiveEvent("sale:completed", "cashier")).toBe(true);
    expect(canRoleReceiveEvent("shift:closed", "cashier")).toBe(true);
    expect(canRoleReceiveEvent("sale:completed", "admin")).toBe(true);
    expect(canRoleReceiveEvent("audit:fraudAlert", "admin")).toBe(true);
    expect(canRoleReceiveEvent("audit:fraudAlert", "kitchen")).toBe(false);
    expect(canRoleReceiveEvent("order:created", "kitchen")).toBe(true);
    expect(canRoleReceiveEvent("order:statusChanged", "kitchen")).toBe(true);

    expect(rolesForRealtimeEvent("evento:desconocido")).toBeNull();
    expect(buildRealtimeEvent("evento:desconocido", { seq: 1 })).toBeNull();

    const event = buildRealtimeEvent("order:created", {
      seq: 4,
      orderId: "ord-k",
      station: "kitchen",
      items: [],
    });
    expect(event).toEqual({
      type: "order:created",
      seq: 4,
      payload: { seq: 4, orderId: "ord-k", station: "kitchen", items: [] },
      role_visible: REALTIME_EVENT_POLICY["order:created"],
    });
    expect(event).not.toBeNull();
    expect(filterEventForSession(event!, { role: "kitchen" }, { station: "kitchen" })).toBe(true);
    expect(filterEventForSession(event!, { role: "kitchen" }, { station: "bar" })).toBe(false);
    expect(filterEventForSession(event!, { role: "kitchen" })).toBe(true);
    expect(filterEventForSession(event!, { role: "cashier" })).toBe(true);

    const deliveryEvent = buildRealtimeEvent("delivery:updated", {
      seq: 5,
      deliveryId: "d-1",
      courierId: "courier-a",
      status: "ready",
      paymentStatus: "unpaid",
    })!;
    expect(
      filterEventForSession(deliveryEvent, { role: "courier", employeeId: "courier-a" }),
    ).toBe(true);
    expect(
      filterEventForSession(deliveryEvent, { role: "courier", employeeId: "courier-b" }),
    ).toBe(false);
    expect(filterEventForSession(deliveryEvent, { role: "kitchen" })).toBe(false);

    expect(canRoleReceiveEvent("state:snapshot", "kitchen")).toBe(true);
    expect(canRoleReceiveEvent("state:snapshot", "courier")).toBe(true);
  });

  it("asigna seq global monotónico desde sequences(name='event')", () => {
    const client = createSequenceClient();
    expect(currentEventSeq(client.connection)).toBe(0);
    expect(nextEventSeq(client.connection)).toBe(1);
    expect(nextEventSeq(client.connection)).toBe(2);
    expect(currentEventSeq(client.connection)).toBe(2);
    expect(nextEventSeq(client.connection)).toBe(3);
  });

  it("reconcilia la secuencia si quedó por detrás del outbox (sin reutilizar seq)", () => {
    const client = createSequenceClient();
    client.connection.exec(
      `CREATE TABLE event_outbox (seq INTEGER NOT NULL UNIQUE);
       INSERT INTO sequences (name, value) VALUES ('event', 0);
       INSERT INTO event_outbox (seq) VALUES (1), (2), (3);`,
    );
    expect(reconcileEventSequence(client.connection)).toBe(3);
    expect(nextEventSeq(client.connection)).toBe(4);
    // Idempotente: reconciliar de nuevo no retrocede ni salta.
    expect(reconcileEventSequence(client.connection)).toBe(4);
  });
});
