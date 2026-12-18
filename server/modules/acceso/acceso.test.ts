import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  getOpenAttendance,
  listEmployees,
  createEmployee,
  deactivateEmployee,
  type PersonalMutationContext,
} from "../personal/service";
import {
  initializeConfiguration,
  setSetting,
  type MutationContext as ConfigMutationContext,
} from "../configuracion/service";
import { AccesoEventEmitter, type AccesoEvent } from "./events";
import {
  AccessError,
  authenticate,
  DEFAULT_IDLE_MINUTES,
  closeEmployeeSessionsAndAttendance,
  expireIdleSessions,
  hashSessionToken,
  idleMinutesForRole,
  invalidateAllSessions,
  logout,
  resume,
  type AuthRequestContext,
} from "./service";
import type { SessionRow } from "./schema";

const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const PERSONAL_CONTEXT: PersonalMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
};
const CONFIG_CONTEXT: ConfigMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
};
const AUTH_CONTEXT: AuthRequestContext = {
  deviceId: "caja-01",
  ip: "192.168.1.10",
  updatedAt: T1,
  commandId: "cmd-auth-1",
};

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(path = ":memory:"): PosDbClient {
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-acceso-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  return { client: createClient(dbPath), dbPath, directory };
}

afterEach(() => {
  for (const client of clients.splice(0)) {
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function seedEmployee(client: PosDbClient, pin = "1234", role = "admin", name = "Admin") {
  return client.withTransaction(tx =>
    createEmployee(tx, PERSONAL_CONTEXT, { name, role, pin, rateCentsPerHour: 0 }),
  );
}

describe("módulo Acceso y Sesiones (F2-06)", () => {
  it("autentica por PIN, persiste solo el hash del token y abre fichaje automático", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1234");

    const session = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    expect(session.employee.id).toBe(employee.id);
    expect(session.token).toMatch(/^[0-9a-f]{64}$/);
    expect(session.idleMinutes).toBe(10);
    expect(session.expiresAt).toBe("2026-12-19T10:00:00.000Z");
    expect(JSON.stringify(session.employee)).not.toContain("pin");
    expect(JSON.stringify(session.employee)).not.toContain("scrypt2:");

    const row = client.connection
      .prepare("SELECT * FROM sessions")
      .get() as SessionRow;
    expect(row.token_hash).toBe(hashSessionToken(session.token));
    expect(row.token_hash).not.toBe(session.token);
    expect(row.last_seen_at).toBe(T1);
    expect(row.expires_at).toBe("2026-12-19T10:00:00.000Z");
    expect(row.idle_minutes).toBe(10);

    const rawSession = JSON.stringify(row);
    expect(rawSession).not.toContain(session.token);
    const audit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log").all() as unknown[],
    );
    expect(audit).not.toContain(session.token);
    expect(audit).not.toContain("1234");
    expect(audit).not.toContain(hashSessionToken(session.token));

    expect(getOpenAttendance(client.connection, employee.id)).not.toBeNull();
  });

  it("la sesión persiste en SQLite y sobrevive el reinicio del server", () => {
    const { client, dbPath } = createFileClient();
    const employee = seedEmployee(client, "1234");
    const session = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    client.close();

    const reopened = createClient(dbPath);
    const T_INSIDE_IDLE = "2026-12-18T10:05:00.000Z";
    const resumed = resume(reopened.connection, {
      token: session.token,
      updatedAt: T_INSIDE_IDLE,
    });
    expect(resumed.employee.id).toBe(employee.id);
    expect(resumed.token).toBe(session.token);
    expect(resumed.idleMinutes).toBe(10);

    const row = reopened.connection
      .prepare("SELECT last_seen_at FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(session.token)) as { last_seen_at: string };
    expect(row.last_seen_at).toBe(T_INSIDE_IDLE);
  });

  it("logout explícito revoca la sesión, cierra el fichaje y emite auth:expired", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1234");
    const session = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    const events: AccesoEvent[] = [];
    const emitter = new AccesoEventEmitter(event => events.push(event));

    const result = client.withTransaction(tx =>
      logout(tx, { ...AUTH_CONTEXT, updatedAt: T2 }, { token: session.token }, { events: emitter }),
    );
    expect(result).toEqual({ loggedOut: true, attendanceClosed: true, employeeId: employee.id });
    expect(getOpenAttendance(client.connection, employee.id)).toBeNull();
    expect(() => resume(client.connection, { token: session.token })).toThrowError(/SESSION_EXPIRED/);

    const again = client.withTransaction(tx =>
      logout(tx, AUTH_CONTEXT, { token: session.token }),
    );
    expect(again.loggedOut).toBe(false);

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: "auth:expired",
      payload: { reason: "logout", message: "Sesión cerrada." },
    });

    const rawAudit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log WHERE module = 'acceso'").all() as unknown[],
    );
    expect(rawAudit).not.toContain(session.token);
  });

  it("invalidar todas las sesiones (restore) revoca tokens y NO cierra fichajes abiertos", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1234");
    const first = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    const second = client.withTransaction(tx =>
      authenticate(tx, { ...AUTH_CONTEXT, deviceId: "caja-02" }, { pin: "1234" }),
    );
    const events: AccesoEvent[] = [];
    const emitter = new AccesoEventEmitter(event => events.push(event));

    const result = client.withTransaction(tx =>
      invalidateAllSessions(
        tx,
        { ...CONFIG_CONTEXT, updatedAt: T2, deviceId: "server", ip: "127.0.0.1" },
        { reason: "backup_restore", message: "Respaldo restaurado." },
        { events: emitter },
      ),
    );
    expect(result.revoked).toBe(2);
    expect(() => resume(client.connection, { token: first.token })).toThrowError(/SESSION_EXPIRED/);
    expect(() => resume(client.connection, { token: second.token })).toThrowError(/SESSION_EXPIRED/);
    expect(getOpenAttendance(client.connection, employee.id)).not.toBeNull();

    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({
      reason: "backup_restore",
      message: "Respaldo restaurado.",
    });
    const audit = client.connection
      .prepare("SELECT actor_id, actor_name, device_id, ip, action FROM audit_log WHERE action = 'invalidate_all'")
      .get() as { actor_id: string; actor_name: string; device_id: string; ip: string; action: string };
    expect(audit).toMatchObject({
      actor_id: "emp-admin",
      actor_name: "Admin",
      device_id: "server",
      ip: "127.0.0.1",
      action: "invalidate_all",
    });
  });

  it("un empleado inactivo no autentica y su sesión previa deja de reanudar", () => {
    const client = createClient();
    const employee = seedEmployee(client, "4321");
    const session = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "4321" }));

    client.withTransaction(tx =>
      deactivateEmployee(tx, { ...PERSONAL_CONTEXT, updatedAt: T2 }, employee.id),
    );
    expect(listEmployees(client.connection, { activeOnly: true })).toEqual([]);
    expect(() =>
      client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "4321" })),
    ).toThrowError(/AUTH_FAILED/);
    expect(() => resume(client.connection, { token: session.token })).toThrowError(
      /SESSION_EXPIRED/,
    );
    expect(() =>
      client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "12" })),
    ).toThrowError(/AUTH_FAILED/);
  });

  it("toma idle_minutes de Configuración por rol y persiste expires_at de jornada", () => {
    const client = createClient();
    initializeConfiguration(client, CONFIG_CONTEXT);
    const kitchen = seedEmployee(client, "5555", "kitchen", "Cocinero");
    const cashier = seedEmployee(client, "6666", "cashier", "Cajera");
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "session.idle_min_cashier",
        category: "session",
        value: 12,
      }),
    );

    expect(idleMinutesForRole(client.connection, "admin")).toBe(10);
    expect(idleMinutesForRole(client.connection, "kitchen")).toBe(15);
    expect(idleMinutesForRole(client.connection, "cashier")).toBe(12);

    const kitchenSession = client.withTransaction(tx =>
      authenticate(tx, AUTH_CONTEXT, { pin: "5555" }),
    );
    expect(kitchenSession.employee.id).toBe(kitchen.id);
    expect(kitchenSession.idleMinutes).toBe(15);
    const cashierSession = client.withTransaction(tx =>
      authenticate(tx, AUTH_CONTEXT, { pin: "6666" }),
    );
    expect(cashierSession.employee.id).toBe(cashier.id);
    expect(cashierSession.idleMinutes).toBe(12);

    const row = client.connection
      .prepare("SELECT idle_minutes, expires_at FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(kitchenSession.token)) as { idle_minutes: number; expires_at: string };
    expect(row).toEqual({ idle_minutes: 15, expires_at: "2026-12-19T10:00:00.000Z" });
  });
});

function sessionRow(client: PosDbClient, token: string) {
  return client.connection
    .prepare("SELECT * FROM sessions WHERE token_hash = ?")
    .get(hashSessionToken(token)) as SessionRow;
}

function countAttendance(client: PosDbClient, employeeId: string) {
  const row = client.connection
    .prepare("SELECT COUNT(*) AS count FROM attendance WHERE employee_id = ?")
    .get(employeeId) as { count: number };
  return Number(row.count);
}

describe("sesiones persistidas e idle por rol (F3-01)", () => {
  it("resume por token vencido por idle revoca la sesión, devuelve reason='idle' y NO cierra fichaje", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1234");
    const session = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));

    const T_IDLE = "2026-12-18T10:10:00.000Z";
    let caught: unknown;
    try {
      resume(client.connection, { token: session.token, updatedAt: T_IDLE });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AccessError);
    expect(caught).toMatchObject({ code: "SESSION_EXPIRED", reason: "idle" });
    expect((caught as Error).message).toMatch(/inactividad/);

    const row = sessionRow(client, session.token);
    expect(row.revoked_at).toBe(T_IDLE);
    expect(row.revoked_reason).toBe("idle");
    // RN-SES-03 / RN-PER-02: el empleado sigue fichado.
    expect(getOpenAttendance(client.connection, employee.id)).not.toBeNull();

    const auditRow = client.connection
      .prepare(
        "SELECT module, action, entity_id, new_value FROM audit_log WHERE action = 'expire_idle'",
      )
      .get() as { module: string; action: string; entity_id: string; new_value: string };
    expect(auditRow.module).toBe("acceso");
    expect(auditRow.entity_id).toBe(employee.id);
    expect(JSON.parse(auditRow.new_value)).toMatchObject({
      employeeId: employee.id,
      reason: "idle",
    });
    const rawAudit = JSON.stringify(
      client.connection.prepare("SELECT * FROM audit_log").all() as unknown[],
    );
    expect(rawAudit).not.toContain(session.token);
    expect(rawAudit).not.toContain(hashSessionToken(session.token));
  });

  it("P-20: reautenticar tras expirar por idle no duplica el fichaje abierto y renueva el token", () => {
    const client = createClient();
    const employee = seedEmployee(client, "1234");
    const first = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    expect(() =>
      resume(client.connection, { token: first.token, updatedAt: "2026-12-18T10:11:00.000Z" }),
    ).toThrowError(/SESSION_EXPIRED/);
    expect(getOpenAttendance(client.connection, employee.id)).not.toBeNull();
    expect(countAttendance(client, employee.id)).toBe(1);

    const second = client.withTransaction(tx =>
      authenticate(tx, { ...AUTH_CONTEXT, updatedAt: "2026-12-18T10:11:05.000Z" }, { pin: "1234" }),
    );
    expect(second.token).not.toBe(first.token);
    expect(second.employee.id).toBe(employee.id);
    expect(getOpenAttendance(client.connection, employee.id)).not.toBeNull();
    expect(countAttendance(client, employee.id)).toBe(1);
    expect(resume(client.connection, { token: second.token, updatedAt: "2026-12-18T10:11:10.000Z" }).employee.id).toBe(
      employee.id,
    );
  });

  it("job expireIdleSessions revoca solo las sesiones inactivas, emite auth:expired idle y no cierra fichajes", () => {
    const client = createClient();
    const admin = seedEmployee(client, "1234", "admin", "Admin");
    const kitchen = seedEmployee(client, "5555", "kitchen", "Cocinero");
    const adminSession = client.withTransaction(tx => authenticate(tx, { ...AUTH_CONTEXT, deviceId: "caja-01" }, { pin: "1234" }));
    const kitchenSession = client.withTransaction(tx => authenticate(tx, { ...AUTH_CONTEXT, deviceId: "cocina-01" }, { pin: "5555" }));
    const events: AccesoEvent[] = [];
    const emitter = new AccesoEventEmitter(event => events.push(event));

    // A las 10:11 admin (10 min) ya venció; cocina (15 min) sigue vigente.
    const result = client.withTransaction(tx =>
      expireIdleSessions(tx, { updatedAt: "2026-12-18T10:11:00.000Z", commandId: "job-idle-1" }, { events: emitter }),
    );
    expect(result.revoked).toBe(1);
    expect(result.expired).toEqual([
      { employeeId: admin.id, deviceId: "caja-01", revokedAt: "2026-12-18T10:11:00.000Z" },
    ]);
    expect(sessionRow(client, adminSession.token)).toMatchObject({
      revoked_at: "2026-12-18T10:11:00.000Z",
      revoked_reason: "idle",
    });
    expect(sessionRow(client, kitchenSession.token).revoked_at).toBeNull();
    expect(getOpenAttendance(client.connection, admin.id)).not.toBeNull();
    expect(getOpenAttendance(client.connection, kitchen.id)).not.toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "auth:expired",
      payload: {
        reason: "idle",
        employeeId: admin.id,
      },
    });
    expect(events[0]?.payload.message).toContain("inactividad");

    // El job es repetible sin volver a revocar ni duplicar eventos.
    const again = client.withTransaction(tx =>
      expireIdleSessions(tx, { updatedAt: "2026-12-18T10:11:01.000Z" }),
    );
    expect(again.revoked).toBe(0);
  });

  it("defaults canónicos de idle_minutes por rol (caja 10, mesero 10, cocina 15, admin 10, repartidor 10)", () => {
    const client = createClient();
    initializeConfiguration(client, CONFIG_CONTEXT);
    expect(DEFAULT_IDLE_MINUTES).toEqual({
      admin: 10,
      cashier: 10,
      waiter: 10,
      kitchen: 15,
      courier: 10,
    });
    for (const role of ["admin", "cashier", "waiter", "kitchen", "courier"] as const) {
      expect(idleMinutesForRole(client.connection, role)).toBe(DEFAULT_IDLE_MINUTES[role]);
    }
  });

  it("rechaza cambiar idle_minutes fuera de rango 5–15 con INVALID_INPUT", () => {
    const client = createClient();
    initializeConfiguration(client, CONFIG_CONTEXT);
    for (const invalid of [4, 16, 0, 99]) {
      expect(() =>
        client.withTransaction(tx =>
          setSetting(tx, {
            ...CONFIG_CONTEXT,
            commandId: `cmd-idle-bad-${invalid}`,
            key: "session.idle_min_cashier",
            category: "session",
            value: invalid,
          }),
        ),
      ).toThrowError(/INVALID_INPUT/);
    }
    expect(idleMinutesForRole(client.connection, "cashier")).toBe(10);
    // Límites válidos 5 y 15 se aceptan.
    client.withTransaction(tx =>
      setSetting(tx, { ...CONFIG_CONTEXT, commandId: "cmd-idle-5", key: "session.idle_min_cashier", category: "session", value: 5 }),
    );
    expect(idleMinutesForRole(client.connection, "cashier")).toBe(5);
    client.withTransaction(tx =>
      setSetting(tx, { ...CONFIG_CONTEXT, commandId: "cmd-idle-15", key: "session.idle_min_cashier", category: "session", value: 15 }),
    );
    expect(idleMinutesForRole(client.connection, "cashier")).toBe(15);
  });

  it("cierre de turno revoca las sesiones del empleado y cierra su fichaje sin tocar a otro empleado", () => {
    const client = createClient();
    const admin = seedEmployee(client, "1234", "admin", "Admin");
    const cashier = seedEmployee(client, "2222", "cashier", "Caja");
    const adminSession = client.withTransaction(tx => authenticate(tx, AUTH_CONTEXT, { pin: "1234" }));
    const cashierFirst = client.withTransaction(tx => authenticate(tx, { ...AUTH_CONTEXT, deviceId: "caja-01" }, { pin: "2222" }));
    const cashierSecond = client.withTransaction(tx => authenticate(tx, { ...AUTH_CONTEXT, deviceId: "caja-02" }, { pin: "2222" }));
    const events: AccesoEvent[] = [];
    const emitter = new AccesoEventEmitter(event => events.push(event));

    const result = client.withTransaction(tx =>
      closeEmployeeSessionsAndAttendance(
        tx,
        { ...AUTH_CONTEXT, actorId: admin.id, actorName: admin.name, updatedAt: T2, commandId: "cmd-close-shift-1" },
        { employeeId: cashier.id, note: "Cierre de turno" },
        { events: emitter },
      ),
    );
    expect(result).toEqual({ employeeId: cashier.id, revokedSessions: 2, attendanceClosed: true });
    expect(sessionRow(client, cashierFirst.token).revoked_reason).toBe("logout");
    expect(sessionRow(client, cashierSecond.token).revoked_reason).toBe("logout");
    expect(getOpenAttendance(client.connection, cashier.id)).toBeNull();
    expect(sessionRow(client, adminSession.token).revoked_at).toBeNull();
    expect(getOpenAttendance(client.connection, admin.id)).not.toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "auth:expired",
      payload: { reason: "logout", employeeId: cashier.id },
    });
    const auditRow = client.connection
      .prepare("SELECT action, new_value FROM audit_log WHERE action = 'close_shift_sessions'")
      .get() as { action: string; new_value: string };
    expect(JSON.parse(auditRow.new_value)).toMatchObject({
      employeeId: cashier.id,
      reason: "logout",
      revokedSessions: 2,
      attendanceClosed: true,
    });
  });
});
