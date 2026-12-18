import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { AccesoEventEmitter, type AccesoEvent } from "../acceso/events";
import { authenticate, resume } from "../acceso/service";
import {
  getBusinessInfo,
  initializeConfiguration,
  setSetting,
  type MutationContext as ConfigMutationContext,
} from "../configuracion/service";
import {
  createEmployee,
  getOpenAttendance,
  type PersonalMutationContext,
} from "../personal/service";
import { RespaldosEventEmitter, type RespaldosEvent } from "./events";
import {
  createBackup,
  listBackups,
  restoreBackup,
  verifyBackup,
  type RespaldosMutationContext,
} from "./service";

const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const T3 = "2026-12-18T12:00:00.000Z";

const CONFIG_CONTEXT: ConfigMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
};
const PERSONAL_CONTEXT: PersonalMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
};
const CONTEXT: RespaldosMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
  commandId: "cmd-backup-1",
  deviceId: "server",
  ip: "192.168.1.10",
};

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-backup-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  const client = openDatabase(dbPath);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, CONFIG_CONTEXT);
  clients.push(client);
  return { directory, dbPath, client, backupDir: join(directory, "backups") };
}

afterEach(() => {
  for (const client of clients.splice(0)) {
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("módulo Respaldos (F2-06)", () => {
  it("crea un respaldo verificable con metadata, auditoría y evento", () => {
    const { directory, client } = createFileClient();
    const externalDir = join(directory, "external-backups");
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "backups.external_path",
        category: "backups",
        value: externalDir,
      }),
    );
    const events: RespaldosEvent[] = [];
    const emitter = new RespaldosEventEmitter(event => events.push(event));

    const meta = createBackup(client, CONTEXT, { events: emitter });

    expect(meta.fileId).toMatch(/^uastasi-pos-2026-12-18T10-00-00-000Z\.db$/);
    expect(meta.createdAt).toBe(T1);
    expect(meta.sizeBytes).toBeGreaterThan(0);
    expect(meta.verified).toBe(true);
    expect(meta.durationMs).toBeGreaterThanOrEqual(0);
    expect(existsSync(resolve(externalDir, meta.fileId))).toBe(true);

    const verification = verifyBackup(client, meta.fileId);
    expect(verification.valid).toBe(true);
    expect(verification.hasPosTables).toBe(true);
    expect(verification.sizeBytes).toBe(meta.sizeBytes);

    const listed = listBackups(client);
    expect(listed).toEqual([
      { fileId: meta.fileId, sizeBytes: meta.sizeBytes, createdAt: meta.createdAt },
    ]);

    const audit = client.connection
      .prepare("SELECT module, entity, entity_id, action, actor_id, device_id, ip FROM audit_log WHERE module = 'respaldos'")
      .get() as {
      module: string;
      entity: string;
      entity_id: string;
      action: string;
      actor_id: string;
      device_id: string;
      ip: string;
    };
    expect(audit).toMatchObject({
      module: "respaldos",
      entity: "backup",
      entity_id: meta.fileId,
      action: "create",
      actor_id: "emp-admin",
      device_id: "server",
      ip: "192.168.1.10",
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("backup:completed");
    expect(events[0]?.payload).toMatchObject({
      fileId: meta.fileId,
      size: meta.sizeBytes,
      durationMs: meta.durationMs,
      commandId: "cmd-backup-1",
      deviceId: "server",
      actor: "emp-admin",
      timestamp: T1,
    });
    expect(events[0]?.payload.seq).toBeGreaterThan(0);
  });

  it("no sobrescribe respaldos con el mismo timestamp y los lista del más nuevo al más viejo", () => {
    const { client, backupDir } = createFileClient();
    const first = createBackup(client, CONTEXT, { backupDir });
    const second = createBackup(client, CONTEXT, { backupDir });
    const third = createBackup(
      client,
      { ...CONTEXT, updatedAt: T2 },
      { backupDir },
    );

    expect(new Set([first.fileId, second.fileId, third.fileId]).size).toBe(3);
    expect(second.fileId).toMatch(/-2\.db$/);
    const listed = listBackups(client, { backupDir }).map(entry => entry.fileId);
    expect(listed[0]).toBe(third.fileId);
    expect(new Set(listed.slice(1))).toEqual(new Set([first.fileId, second.fileId]));
  });

  it("restaura la base, invalida todas las sesiones y no cierra fichajes abiertos", () => {
    const { client, backupDir } = createFileClient();
    const employee = client.withTransaction(tx =>
      createEmployee(tx, PERSONAL_CONTEXT, { name: "Admin", role: "admin", pin: "1234" }),
    );
    const session = client.withTransaction(tx =>
      authenticate(
        tx,
        { deviceId: "caja-01", updatedAt: T1, commandId: "cmd-login" },
        { pin: "1234" },
      ),
    );
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "business.name",
        category: "business",
        value: "Negocio Original",
      }),
    );
    const backup = createBackup(client, CONTEXT, { backupDir });

    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "business.name",
        category: "business",
        value: "Cambio posterior",
      }),
    );
    expect(getBusinessInfo(client.connection).name).toBe("Cambio posterior");

    const accesoEvents: AccesoEvent[] = [];
    const result = restoreBackup(
      client,
      { ...CONTEXT, updatedAt: T2, commandId: "cmd-restore-1" },
      { fileId: backup.fileId },
      {
        backupDir,
        accesoEvents: new AccesoEventEmitter(event => accesoEvents.push(event)),
      },
    );
    clients.push(result.client);

    expect(result.restored).toBe(true);
    expect(result.fileId).toBe(backup.fileId);
    expect(result.meta.verified).toBe(true);
    expect(result.invalidatedSessions).toBe(1);
    expect(client.isClosed).toBe(true);
    expect(getBusinessInfo(result.client.connection).name).toBe("Negocio Original");

    // La sesión que existía en el respaldo quedó revocada y no reanuda.
    const sessionRow = result.client.connection
      .prepare("SELECT revoked_at FROM sessions WHERE employee_id = ?")
      .get(employee.id) as { revoked_at: string | null };
    expect(sessionRow.revoked_at).toBe(T2);
    expect(() =>
      resume(result.client.connection, { token: session.token }),
    ).toThrowError(/SESSION_EXPIRED/);
    // Restaurar invalida sesiones pero no cierra el fichaje abierto.
    expect(getOpenAttendance(result.client.connection, employee.id)).not.toBeNull();

    expect(accesoEvents).toHaveLength(1);
    expect(accesoEvents[0]?.payload.reason).toBe("backup_restore");

    const restoreAudit = result.client.connection
      .prepare("SELECT action, actor_id, command_id FROM audit_log WHERE module = 'respaldos' AND action = 'restore'")
      .get() as { action: string; actor_id: string; command_id: string };
    expect(restoreAudit).toEqual({
      action: "restore",
      actor_id: "emp-admin",
      command_id: "cmd-restore-1",
    });
  });

  it("revierte la base anterior si falla después de reemplazar el archivo", () => {
    const { client, dbPath, backupDir } = createFileClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "business.name",
        category: "business",
        value: "Negocio Original",
      }),
    );
    const backup = createBackup(client, CONTEXT, { backupDir });
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "business.name",
        category: "business",
        value: "Cambio posterior",
      }),
    );

    expect(() =>
      restoreBackup(client, { ...CONTEXT, updatedAt: T2 }, { fileId: backup.fileId }, {
        backupDir,
        afterSwap: () => {
          throw new Error("fallo simulado tras el swap");
        },
      }),
    ).toThrowError(/BACKUP_RESTORE_FAILED/);
    expect(client.isClosed).toBe(true);

    const reopened = openDatabase(dbPath);
    clients.push(reopened);
    expect(getBusinessInfo(reopened.connection).name).toBe("Cambio posterior");
    expect(verifyBackup(reopened, backup.fileId, { backupDir }).valid).toBe(true);
  });

  it("rechaza respaldos corruptos o rutas inválidas sin tocar la base viva", () => {
    const { client, backupDir } = createFileClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "business.name",
        category: "business",
        value: "Sin tocar",
      }),
    );
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(resolve(backupDir, "corrupto.db"), "esto no es sqlite", "utf8");

    const verification = verifyBackup(client, "corrupto.db", { backupDir });
    expect(verification.valid).toBe(false);
    expect(verification.hasPosTables).toBe(false);
    expect(() =>
      restoreBackup(client, CONTEXT, { fileId: "corrupto.db" }, { backupDir }),
    ).toThrowError(/BACKUP_RESTORE_FAILED/);
    expect(client.isClosed).toBe(false);
    expect(getBusinessInfo(client.connection).name).toBe("Sin tocar");

    expect(() => verifyBackup(client, "inexistente.db", { backupDir })).toThrowError(/NOT_FOUND/);
    expect(() =>
      restoreBackup(client, CONTEXT, { fileId: "../otro.db" }, { backupDir }),
    ).toThrowError(/INVALID_INPUT/);
    expect(() =>
      verifyBackup(client, "corrupto.txt", { backupDir }),
    ).toThrowError(/INVALID_INPUT/);
  });
});
