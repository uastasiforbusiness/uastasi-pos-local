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
  authenticate,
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
    const resumed = resume(reopened.connection, {
      token: session.token,
      updatedAt: T2,
    });
    expect(resumed.employee.id).toBe(employee.id);
    expect(resumed.token).toBe(session.token);
    expect(resumed.idleMinutes).toBe(10);

    const row = reopened.connection
      .prepare("SELECT last_seen_at FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(session.token)) as { last_seen_at: string };
    expect(row.last_seen_at).toBe(T2);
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

    // TODO(F3-01): la expiración por inactividad y su job quedan para F3-01;
    // aquí solo se verifica que los campos base quedan persistidos.
    const row = client.connection
      .prepare("SELECT idle_minutes, expires_at FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(kitchenSession.token)) as { idle_minutes: number; expires_at: string };
    expect(row).toEqual({ idle_minutes: 15, expires_at: "2026-12-19T10:00:00.000Z" });
  });
});
