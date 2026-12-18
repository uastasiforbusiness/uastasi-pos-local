import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { CajaEventEmitter, type CajaEvent } from "./events";
import {
  addCashMovement,
  closeShift,
  expectedCashCents,
  getOpenShift,
  listCashMovements,
  openShift,
  type CajaMutationContext,
} from "./service";

const T1 = "2026-12-17T10:00:00.000Z";
const T2 = "2026-12-17T11:00:00.000Z";
const T3 = "2026-12-17T12:00:00.000Z";
const CONTEXT: CajaMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
  commandId: "cmd-caja",
  deviceId: "device-1",
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(T1, T1);
  clients.push(client);
  return client;
}

function seedCashSale(client: PosDbClient, id: string, createdAt: string, cashCents: number): void {
  client.connection
    .prepare(
      `INSERT INTO sales (id, code, shift_id, subtotal_cents, tax_cents, total_cents, cost_cents,
         service_fee_cents, payment_method, employee_id, created_at)
       VALUES (?, ?, NULL, ?, 0, ?, 0, 0, 'cash', 'emp-admin', ?)`,
    )
    .run(id, `VTA-${id}`, cashCents, cashCents, createdAt);
  client.connection
    .prepare(
      `INSERT INTO sale_payments (id, sale_id, method, amount_cents, label, created_at)
       VALUES (?, ?, 'cash', ?, NULL, ?)`,
    )
    .run(`pay-${id}`, id, cashCents, createdAt);
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Caja (F2-05)", () => {
  it("abre el turno único, audita movimientos y cierra con esperado y diferencia en centavos", () => {
    const client = createClient();
    const events: CajaEvent[] = [];
    const emitter = new CajaEventEmitter(event => events.push(event));

    const shift = client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 10_000 }));
    client.withTransaction(tx =>
      addCashMovement(tx, CONTEXT, { type: "in", amountCents: 5_000, reason: "Fondo extra" }),
    );
    client.withTransaction(tx =>
      addCashMovement(tx, CONTEXT, { type: "out", amountCents: 2_000, reason: "Proveedor" }),
    );
    expect(expectedCashCents(client.connection, shift.id)).toBe(13_000);

    const result = client.withTransaction(tx =>
      closeShift(tx, { ...CONTEXT, updatedAt: T3 }, { countedCashCents: 12_500 }, { events: emitter }),
    );
    expect(result.expectedCents).toBe(13_000);
    expect(result.differenceCents).toBe(-500);
    expect(result.shift.status).toBe("closed");
    expect(result.shift.countedCashCents).toBe(12_500);
    expect(result.shift.differenceCents).toBe(-500);
    expect(getOpenShift(client.connection)).toBeNull();

    const audit = client.connection
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE module = 'caja'")
      .get() as { count: number };
    expect(audit.count).toBe(4);

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("shift:closed");
    expect(events[0]?.payload).toMatchObject({
      shiftId: shift.id,
      expectedCents: 13_000,
      countedCents: 12_500,
      differenceCents: -500,
      commandId: "cmd-caja",
      deviceId: "device-1",
      actor: "emp-admin",
    });
    expect(events[0]?.payload.seq).toBeGreaterThan(0);
  });

  it("no permite abrir dos turnos a la vez", () => {
    const client = createClient();
    client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 0 }));
    expect(() =>
      client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 100 })),
    ).toThrowError(/CONFLICT/);
  });

  it("el corte solo suma ventas en efectivo dentro de la ventana del turno", () => {
    const client = createClient();
    const shift = client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 1_000 }));
    seedCashSale(client, "sale-before", "2026-12-17T09:00:00.000Z", 9_999);
    seedCashSale(client, "sale-inside", T2, 2_500);

    expect(expectedCashCents(client.connection, shift.id)).toBe(3_500);
    const result = client.withTransaction(tx =>
      closeShift(tx, { ...CONTEXT, updatedAt: T3 }, { countedCashCents: 3_500 }),
    );
    expect(result.expectedCents).toBe(3_500);
    expect(result.differenceCents).toBe(0);
  });

  it("bloquea el cierre si hay comandas abiertas (PENDING_ORDERS_EXIST)", () => {
    const client = createClient();
    client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 0 }));
    client.connection
      .prepare(
        `INSERT INTO orders (id, code, group_id, origin, station, created_at, created_by, updated_at)
         VALUES ('ord-1', 'ORD-00001', 'grp-1', 'direct', 'kitchen', ?, 'emp-admin', ?)`,
      )
      .run(T1, T1);

    expect(() =>
      client.withTransaction(tx => closeShift(tx, CONTEXT, { countedCashCents: 0 })),
    ).toThrowError(/PENDING_ORDERS_EXIST/);
    expect(getOpenShift(client.connection)).not.toBeNull();
  });

  it("registra movimientos del turno abierto en el ledger de caja", () => {
    const client = createClient();
    const shift = client.withTransaction(tx => openShift(tx, CONTEXT, { openingFloatCents: 0 }));
    const movement = client.withTransaction(tx =>
      addCashMovement(tx, CONTEXT, { type: "in", amountCents: 1_234, reason: "Cambio" }),
    );
    expect(movement.amountCents).toBe(1_234);
    expect(listCashMovements(client.connection, shift.id).map(row => row.amountCents)).toEqual([1_234]);
  });
});

function addEmployee(client: PosDbClient, id: string, name: string, role: string): void {
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES (?, ?, ?, 'scrypt2:x:y', ?, ?)`,
    )
    .run(id, name, role, T1, T1);
}

const CASHIER_1 = { ...CONTEXT, actorId: "emp-cash-1", actorName: "Caja Uno", actorRole: "cashier" as const };
const CASHIER_2 = { ...CONTEXT, actorId: "emp-cash-2", actorName: "Caja Dos", actorRole: "cashier" as const };
const ADMIN = { ...CONTEXT, actorId: "emp-admin", actorName: "Admin", actorRole: "admin" as const };

function auditActions(client: PosDbClient, entityId?: string): Array<{ action: string; new_value: string | null; reason: string | null }> {
  const sql = entityId
    ? "SELECT action, new_value, reason FROM audit_log WHERE module = 'caja' AND entity_id = ? ORDER BY rowid"
    : "SELECT action, new_value, reason FROM audit_log WHERE module = 'caja' ORDER BY rowid";
  return (entityId
    ? client.connection.prepare(sql).all(entityId)
    : client.connection.prepare(sql).all()) as Array<{ action: string; new_value: string | null; reason: string | null }>;
}

describe("titularidad del turno (F2-18)", () => {
  it("el cajero titular cierra su propio turno", () => {
    const client = createClient();
    addEmployee(client, "emp-cash-1", "Caja Uno", "cashier");
    const shift = client.withTransaction(tx => openShift(tx, CASHIER_1, { openingFloatCents: 0 }));
    const closed = client.withTransaction(tx =>
      closeShift(tx, { ...CASHIER_1, updatedAt: T3 }, { countedCashCents: 0 }),
    );
    expect(closed.shift.status).toBe("closed");
    expect(auditActions(client, shift.id).map(row => row.action)).toEqual(["open", "close"]);
  });

  it("un cajero no puede cerrar el turno de otro (SHIFT_NOT_OWNER)", () => {
    const client = createClient();
    addEmployee(client, "emp-cash-1", "Caja Uno", "cashier");
    addEmployee(client, "emp-cash-2", "Caja Dos", "cashier");
    const shift = client.withTransaction(tx => openShift(tx, CASHIER_1, { openingFloatCents: 0 }));

    expect(() =>
      client.withTransaction(tx =>
        closeShift(tx, { ...CASHIER_2, updatedAt: T3 }, { countedCashCents: 0 }),
      ),
    ).toThrowError(/SHIFT_NOT_OWNER/);
    expect(getOpenShift(client.connection)?.id).toBe(shift.id);
    expect(auditActions(client, shift.id).map(row => row.action)).toEqual(["open"]);
  });

  it("Admin cierra el turno de un cajero y deja auditoría de la excepción", () => {
    const client = createClient();
    addEmployee(client, "emp-cash-1", "Caja Uno", "cashier");
    const shift = client.withTransaction(tx => openShift(tx, CASHIER_1, { openingFloatCents: 0 }));

    const result = client.withTransaction(tx =>
      closeShift(tx, { ...ADMIN, updatedAt: T3 }, { countedCashCents: 0 }),
    );
    expect(result.shift.status).toBe("closed");
    expect(getOpenShift(client.connection)).toBeNull();
    const rows = auditActions(client, shift.id);
    expect(rows.map(row => row.action)).toEqual(["open", "close", "close_foreign"]);
    const foreign = rows.find(row => row.action === "close_foreign")!;
    expect(foreign.reason).toBe("Excepción de Admin: cierre de turno ajeno");
    expect(JSON.parse(foreign.new_value ?? "{}")).toMatchObject({
      closed_by: "emp-admin",
      actor_role: "admin",
      owner_id: "emp-cash-1",
    });
  });

  it("turno legacy sin titular: solo Admin puede cerrarlo y queda auditado", () => {
    const client = createClient();
    addEmployee(client, "emp-cash-1", "Caja Uno", "cashier");
    const shift = client.withTransaction(tx => openShift(tx, CASHIER_1, { openingFloatCents: 0 }));
    // Simula un turno legacy sin titular (la FK impide dejarlo vacío en operación normal).
    client.connection.exec("PRAGMA foreign_keys = OFF");
    client.connection.prepare("UPDATE shifts SET opened_by = '' WHERE id = ?").run(shift.id);
    client.connection.exec("PRAGMA foreign_keys = ON");

    expect(() =>
      client.withTransaction(tx =>
        closeShift(tx, { ...CASHIER_1, updatedAt: T3 }, { countedCashCents: 0 }),
      ),
    ).toThrowError(/SHIFT_NOT_OWNER/);
    expect(getOpenShift(client.connection)?.id).toBe(shift.id);

    const result = client.withTransaction(tx =>
      closeShift(tx, { ...ADMIN, updatedAt: T3 }, { countedCashCents: 0 }),
    );
    expect(result.shift.status).toBe("closed");
    const foreign = auditActions(client, shift.id).find(row => row.action === "close_foreign");
    expect(foreign).toBeTruthy();
    expect(JSON.parse(foreign!.new_value ?? "{}")).toMatchObject({ owner_id: null, closed_by: "emp-admin" });
  });
});
