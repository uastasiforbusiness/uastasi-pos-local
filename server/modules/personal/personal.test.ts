import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { PersonalEventEmitter, type PersonalEvent } from "./events";
import {
  checkIn,
  closeOpenAttendance,
  correctAttendance,
  createEmployee,
  deactivateEmployee,
  ensureAttendanceOpen,
  findActiveEmployeeByPin,
  getEmployee,
  getOpenAttendance,
  hashPin,
  listAttendance,
  listEmployees,
  resetEmployeePin,
  updateEmployee,
  verifyPin,
  type PersonalMutationContext,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CONTEXT: PersonalMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  actorRole: "admin",
  updatedAt: TS,
  commandId: "cmd-personal",
  deviceId: "device-1",
  ip: "192.168.1.10",
};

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

function seedEmployee(client: PosDbClient, pin = "1234", role = "cashier") {
  return client.withTransaction(tx =>
    createEmployee(tx, CONTEXT, {
      name: "Cajera",
      role,
      pin,
      rateCentsPerHour: 5_000,
      hireDate: "2026-01-15",
    }),
  );
}

describe("módulo Personal (F2-06)", () => {
  it("nunca expone PIN ni pin_hash en listados, consultas, eventos ni auditoría", () => {
    const client = createClient();
    const events: PersonalEvent[] = [];
    const employee = client.withTransaction(tx =>
      createEmployee(
        tx,
        CONTEXT,
        { name: "Cajera", role: "cashier", pin: "2468" },
        { events: new PersonalEventEmitter(event => events.push(event)) },
      ),
    );

    const listed = listEmployees(client.connection);
    const fetched = getEmployee(client.connection, employee.id);
    const serialized = JSON.stringify({ listed, fetched, events });
    expect(serialized).not.toContain("2468");
    expect(serialized).not.toContain("pin_hash");
    expect(serialized).not.toContain("pinHash");
    expect(serialized).not.toContain("scrypt2:");

    const stored = client.connection
      .prepare("SELECT pin_hash FROM employees WHERE id = ?")
      .get(employee.id) as { pin_hash: string };
    expect(stored.pin_hash).toMatch(/^scrypt2:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(stored.pin_hash).not.toContain("2468");

    const audit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log").all() as unknown[],
    );
    expect(audit).not.toContain("2468");
    expect(audit).not.toContain(stored.pin_hash);

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("employees:updated");
    expect(events[0]?.payload).toMatchObject({
      employeeId: employee.id,
      action: "create",
      commandId: "cmd-personal",
      deviceId: "device-1",
      actor: "emp-admin",
      timestamp: TS,
    });
    expect(events[0]?.payload.seq).toBeGreaterThan(0);
  });

  it("hashea el PIN con scrypt y sal aleatoria por empleado", () => {
    const first = hashPin("1234");
    const second = hashPin("1234");
    expect(first).not.toBe(second);
    expect(first).toMatch(/^scrypt2:[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(verifyPin("1234", first)).toBe(true);
    expect(verifyPin("1234", second)).toBe(true);
    expect(verifyPin("9999", first)).toBe(false);
    expect(verifyPin("1234", "hash-corrupto")).toBe(false);
  });

  it("mantiene un solo fichaje abierto por empleado y reutiliza el existente al reautenticar", () => {
    const client = createClient();
    const employee = seedEmployee(client);

    const first = client.withTransaction(tx => checkIn(tx, CONTEXT, employee.id));
    expect(first.checkOut).toBeNull();
    expect(() => client.withTransaction(tx => checkIn(tx, CONTEXT, employee.id))).toThrowError(
      /ATTENDANCE_ALREADY_OPEN/,
    );

    const today = "2026-12-18T11:00:00.000Z";
    const reauth = client.withTransaction(tx =>
      ensureAttendanceOpen(tx, { ...CONTEXT, updatedAt: today }, employee.id),
    );
    expect(reauth.created).toBe(false);
    expect(reauth.entry.id).toBe(first.id);

    const openRows = client.connection
      .prepare("SELECT COUNT(*) AS count FROM attendance WHERE employee_id = ? AND check_out IS NULL")
      .get(employee.id) as { count: number };
    expect(openRows.count).toBe(1);
  });

  it("un empleado inactivo no se encuentra para autenticar y su baja cierra el fichaje", () => {
    const client = createClient();
    const employee = seedEmployee(client, "4321");
    expect(findActiveEmployeeByPin(client.connection, "4321")?.id).toBe(employee.id);

    client.withTransaction(tx => checkIn(tx, CONTEXT, employee.id));
    const deactivated = client.withTransaction(tx =>
      deactivateEmployee(tx, { ...CONTEXT, updatedAt: "2026-12-18T12:00:00.000Z" }, employee.id),
    );
    expect(deactivated.active).toBe(false);
    expect(findActiveEmployeeByPin(client.connection, "4321")).toBeNull();
    expect(getOpenAttendance(client.connection, employee.id)).toBeNull();

    const [attendance] = listAttendance(client.connection, { employeeId: employee.id });
    expect(attendance?.checkOut).toBe("2026-12-18T12:00:00.000Z");
    expect(attendance?.note).toBe("cierre por baja de empleado");
    expect(attendance?.closedBy).toBe("emp-admin");
  });

  it("logout explícito cierra el fichaje abierto con nota y auditoría", () => {
    const client = createClient();
    const employee = seedEmployee(client);
    client.withTransaction(tx => checkIn(tx, CONTEXT, employee.id));

    const closed = client.withTransaction(tx =>
      closeOpenAttendance(tx, { ...CONTEXT, updatedAt: "2026-12-18T13:00:00.000Z" }, {
        employeeId: employee.id,
        note: "Cierre de sesión",
      }),
    );
    expect(closed?.checkOut).toBe("2026-12-18T13:00:00.000Z");
    expect(closed?.note).toBe("Cierre de sesión");
    expect(getOpenAttendance(client.connection, employee.id)).toBeNull();

    const again = client.withTransaction(tx =>
      closeOpenAttendance(tx, CONTEXT, { employeeId: employee.id }),
    );
    expect(again).toBeNull();
  });

  it("restablece el PIN devolviéndolo una sola vez y sin escribirlo en auditoría", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1111");

    const { newPin } = client.withTransaction(tx =>
      resetEmployeePin(tx, CONTEXT, { id: employee.id, newPin: "9087" }),
    );
    expect(newPin).toBe("9087");
    expect(findActiveEmployeeByPin(client.connection, "1111")).toBeNull();
    expect(findActiveEmployeeByPin(client.connection, "9087")?.id).toBe(employee.id);

    const audit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log").all() as unknown[],
    );
    expect(audit).not.toContain("9087");

    const generated = client.withTransaction(tx =>
      resetEmployeePin(tx, CONTEXT, { id: employee.id }),
    );
    expect(generated.newPin).toMatch(/^\d{4}$/);
  });

  it("permite tarifa en centavos y exige admin + motivo para corregir asistencia", () => {
    const client = createClient();
    const employee = seedEmployee(client, "5555");
    expect(employee.rateCentsPerHour).toBe(5_000);
    expect(employee.hireDate).toBe("2026-01-15");

    const updated = client.withTransaction(tx =>
      updateEmployee(tx, CONTEXT, { id: employee.id, rateCentsPerHour: 7_250 }),
    );
    expect(updated.rateCentsPerHour).toBe(7_250);
    expect(() =>
      client.withTransaction(tx =>
        updateEmployee(tx, CONTEXT, { id: employee.id, rateCentsPerHour: 10.5 }),
      ),
    ).toThrowError(/INVALID_INPUT/);

    const attendance = client.withTransaction(tx => checkIn(tx, CONTEXT, employee.id));
    expect(() =>
      client.withTransaction(tx =>
        correctAttendance(tx, { ...CONTEXT, actorRole: "cashier" }, {
          id: attendance.id,
          reason: "Olvidó checar",
        }),
      ),
    ).toThrowError(/PERMISSION_DENIED/);
    expect(() =>
      client.withTransaction(tx =>
        correctAttendance(tx, CONTEXT, { id: attendance.id, reason: "  " }),
      ),
    ).toThrowError(/INVALID_INPUT/);

    const corrected = client.withTransaction(tx =>
      correctAttendance(tx, CONTEXT, {
        id: attendance.id,
        checkOut: "2026-12-18T18:00:00.000Z",
        reason: "Olvidó checar salida",
      }),
    );
    expect(corrected.checkOut).toBe("2026-12-18T18:00:00.000Z");
    const audit = client.connection
      .prepare("SELECT action, reason FROM audit_log WHERE action = 'correct'")
      .get() as { action: string; reason: string };
    expect(audit.reason).toBe("Olvidó checar salida");
  });
});
