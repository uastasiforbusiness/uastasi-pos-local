import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { appRouter } from "../../routers";
import { collectSystemHealth } from "../../trpc/health";
import { disposePrintRuntime } from "../../trpc/printRuntime";
import { AccesoEventEmitter, type AccesoEvent } from "../acceso/events";
import { authenticate, resume } from "../acceso/service";
import { openShift } from "../caja/service";
import {
  getBusinessInfo,
  initializeConfiguration,
  setSetting,
  type MutationContext as ConfigMutationContext,
} from "../configuracion/service";
import { createEmployee, type PersonalMutationContext } from "../personal/service";
import { RespaldosEventEmitter, type RespaldosEvent } from "./events";
import {
  copyLatestBackupToExternal,
  createBackup,
  createPostCloseBackup,
  createPreCloseBackup,
  getBackupHealth,
  getBackupPolicy,
  getBackupSchedulerState,
  listBackups,
  resolveLocalBackupDirectory,
  restoreBackup,
  runAutomaticBackup,
  runAutomaticBackupWithRetry,
  runExternalBackupCopyWithRetry,
  startAutomaticBackupScheduler,
  verifyBackup,
  type RespaldosMutationContext,
} from "./service";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(): unknown[]; get(): unknown };
    close(): void;
  };
};

const T0 = "2026-12-18T10:00:00.000Z";
const T1 = "2026-12-18T09:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const CONFIG_CONTEXT: ConfigMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T0,
};
const PERSONAL_CONTEXT: PersonalMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T0,
};
const CONTEXT: RespaldosMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T0,
  commandId: "cmd-backup-f304",
  deviceId: "server",
  ip: "192.168.1.10",
};

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-f304-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  const client = openDatabase(dbPath);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, CONFIG_CONTEXT);
  // Este archivo prueba respaldos; se libera la operación sin onboarding.
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify("2026-12-18T10:00:00.000Z"));
  clients.push(client);
  return {
    directory,
    dbPath,
    client,
    backupDir: resolveLocalBackupDirectory(client),
    externalDir: join(directory, "external-backups"),
  };
}

function insertAdmin(client: PosDbClient): void {
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', 1, 0, ?, ?)`,
    )
    .run(T0, T0);
}

function readBusinessNameFromFile(filePath: string): string | null {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'business.name'").get() as
      | { value?: string }
      | undefined;
    return row?.value ? (JSON.parse(row.value) as string) : null;
  } finally {
    db.close();
  }
}

function readIntegrity(filePath: string): string {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
    const first = rows[0];
    return first ? String(Object.values(first)[0] ?? "") : "";
  } finally {
    db.close();
  }
}

afterEach(() => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) {
    try {
      disposePrintRuntime(client);
    } catch {
      // Runtime no inicializado en todas las pruebas.
    }
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("F3-04 respaldos automáticos y health check", () => {
  it("P-27: el job programado crea un archivo nuevo cada 15 min (timer simulado)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    const { client, backupDir } = createFileClient();
    const scheduler = startAutomaticBackupScheduler(client, {
      runPendingOnStart: false,
      wait: async () => undefined,
      logger: () => undefined,
    });
    try {
      expect(scheduler.intervalMs).toBe(15 * 60_000);
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      await scheduler.whenIdle();
      const first = listBackups(client, { backupDir });
      expect(first).toHaveLength(1);
      expect(first[0]?.fileId).toMatch(/^auto-2026-12-18T10-15-00-000Z\.db$/);

      await vi.advanceTimersByTimeAsync(15 * 60_000);
      await scheduler.whenIdle();
      const second = listBackups(client, { backupDir });
      expect(second).toHaveLength(2);
      expect(second.map(entry => entry.fileId)).toContain("auto-2026-12-18T10-30-00-000Z.db");
      expect(new Set(second.map(entry => entry.fileId)).size).toBe(2);
    } finally {
      scheduler.stop();
    }
  });

  it("verifica integridad (PRAGMA integrity_check OK) tras cada respaldo automático", () => {
    const { client, backupDir } = createFileClient();
    const meta = runAutomaticBackup(client, { now: T0 });

    expect(verifyBackup(client, meta.fileId, { backupDir })).toMatchObject({
      fileId: meta.fileId,
      valid: true,
      hasPosTables: true,
      sizeBytes: meta.sizeBytes,
    });
    expect(readIntegrity(resolve(backupDir, meta.fileId))).toBe("ok");
    expect(meta.verified).toBe(true);
  });

  it("el cierre de turno crea respaldos pre-close y post-close", async () => {
    const { client, backupDir } = createFileClient();
    insertAdmin(client);
    const shift = client.withTransaction(tx =>
      openShift(tx, { ...CONTEXT, updatedAt: T1, commandId: "cmd-open-shift" }, { openingFloatCents: 0 }),
    );
    const caller = appRouter.createCaller({
      db: client,
      actor: { id: "emp-admin", name: "Admin", role: "admin" },
    });

    const closed = await caller.cash.close({
      commandId: "cmd-close-shift-1",
      countedCashCents: 0,
    });
    expect(closed.shift.id).toBe(shift.id);
    expect(closed.shift.status).toBe("closed");

    const files = readdirSync(backupDir);
    expect(files).toContain(`pre-close-${shift.id}.db`);
    expect(files).toContain(`post-close-${shift.id}.db`);
    for (const fileId of [`pre-close-${shift.id}.db`, `post-close-${shift.id}.db`]) {
      expect(verifyBackup(client, fileId, { backupDir }).valid).toBe(true);
      expect(readIntegrity(resolve(backupDir, fileId))).toBe("ok");
    }
    // El post-cierre conserva el turno ya cerrado.
    const postDb = new DatabaseSync(resolve(backupDir, `post-close-${shift.id}.db`), {
      readOnly: true,
    });
    try {
      const row = postDb.prepare("SELECT status FROM shifts WHERE id = ?").get(shift.id) as {
        status?: string;
      };
      expect(row.status).toBe("closed");
    } finally {
      postDb.close();
    }
  });

  it("respeta backups.close_of_shift=false sin crear respaldos de cierre", () => {
    const { client, backupDir } = createFileClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "backups.close_of_shift",
        category: "backups",
        value: false,
      }),
    );
    expect(getBackupPolicy(client).closeOfShift).toBe(false);
    expect(createPreCloseBackup(client, CONTEXT, "shift-x")).toBeNull();
    expect(createPostCloseBackup(client, CONTEXT, "shift-x")).toBeNull();
    expect(existsSync(backupDir) ? readdirSync(backupDir).filter(f => f.endsWith(".db")) : []).toEqual([]);
  });

  it("copia el último respaldo a external_path configurado y lo verifica", async () => {
    const { client, backupDir, externalDir } = createFileClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "backups.external_path",
        category: "backups",
        value: externalDir,
      }),
    );
    const meta = runAutomaticBackup(client, { now: T0 });

    const result = await runExternalBackupCopyWithRetry(client, {
      retryDelaysMs: [],
      wait: async () => undefined,
      now: T0,
    });

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.fileId).toBe(meta.fileId);
    expect(existsSync(join(externalDir, meta.fileId))).toBe(true);
    expect(verifyBackup(client, meta.fileId, { backupDir: externalDir }).valid).toBe(true);
    expect(readIntegrity(join(externalDir, meta.fileId))).toBe("ok");
    expect(getBackupSchedulerState(client)).toMatchObject({
      lastExternalFileId: meta.fileId,
      lastExternalError: null,
    });
    expect(backupDir).not.toBe(externalDir);
    const audit = client.connection
      .prepare("SELECT action, actor_id FROM audit_log WHERE module = 'respaldos' AND action = 'external_copy'")
      .get() as { action: string; actor_id: string };
    expect(audit).toEqual({ action: "external_copy", actor_id: "system" });
  });

  it("si la copia externa falla (path inválido) reintenta y health reporta advertencia", async () => {
    const { directory, client } = createFileClient();
    const invalidPath = join(directory, "no-es-carpeta");
    writeFileSync(invalidPath, "archivo", "utf8");
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "backups.external_path",
        category: "backups",
        value: invalidPath,
      }),
    );
    runAutomaticBackup(client, { now: T0 });

    const result = await runExternalBackupCopyWithRetry(client, {
      retryDelaysMs: [1, 2],
      wait: async () => undefined,
      logger: () => undefined,
    });

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.error).toBeTruthy();
    expect(getBackupSchedulerState(client).lastExternalError).toBeTruthy();

    const health = collectSystemHealth(client);
    expect(health.backups.external).toMatchObject({
      configured: true,
      lastBackupAt: null,
      stale: true,
    });
    expect(health.backups.external.lastError).toBeTruthy();
    const codes = health.warnings.map(warning => warning.code);
    expect(codes).toContain("BACKUP_EXTERNAL_FAILED");
    expect(codes).toContain("BACKUP_EXTERNAL_STALE");
  });

  it("restore atómico preserva la base actual como .bak antes del swap y emite restore:completed", () => {
    const { dbPath, client, backupDir } = createFileClient();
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

    const events: RespaldosEvent[] = [];
    const result = restoreBackup(
      client,
      { ...CONTEXT, updatedAt: T2, commandId: "cmd-restore-f304" },
      { fileId: backup.fileId },
      { backupDir, events: new RespaldosEventEmitter(event => events.push(event)) },
    );
    clients.push(result.client);

    expect(result.restored).toBe(true);
    expect(result.invalidatedSessions).toBe(0);
    expect(result.preservedBackupPath).toBe(`${dbPath}.bak`);
    expect(existsSync(`${dbPath}.bak`)).toBe(true);
    expect(readBusinessNameFromFile(`${dbPath}.bak`)).toBe("Cambio posterior");
    expect(getBusinessInfo(result.client.connection).name).toBe("Negocio Original");

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("restore:completed");
    expect(events[0]?.payload).toMatchObject({
      fileId: backup.fileId,
      invalidatedSessions: 0,
      size: result.meta.sizeBytes,
      commandId: "cmd-restore-f304",
    });
    expect((events[0]?.payload as { seq: number }).seq).toBeGreaterThan(0);
  });

  it("restore fallido (archivo corrupto) responde BACKUP_RESTORE_FAILED sin perder datos ni emitir evento", () => {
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
    writeFileSync(resolve(backupDir, "corrupto-f304.db"), "esto no es sqlite", "utf8");

    const events: RespaldosEvent[] = [];
    expect(() =>
      restoreBackup(
        client,
        { ...CONTEXT, updatedAt: T2 },
        { fileId: "corrupto-f304.db" },
        { backupDir, events: new RespaldosEventEmitter(event => events.push(event)) },
      ),
    ).toThrowError(/BACKUP_RESTORE_FAILED/);

    expect(events).toHaveLength(0);
    expect(client.isClosed).toBe(false);
    expect(getBusinessInfo(client.connection).name).toBe("Sin tocar");
  });

  it("P-19: restore invalida las sesiones activas y emite auth:expired backup_restore", () => {
    const { client, backupDir } = createFileClient();
    const employee = client.withTransaction(tx =>
      createEmployee(tx, PERSONAL_CONTEXT, { name: "Admin", role: "admin", pin: "1234" }),
    );
    const session = client.withTransaction(tx =>
      authenticate(
        tx,
        { deviceId: "caja-01", updatedAt: T1, commandId: "cmd-login-f304" },
        { pin: "1234" },
      ),
    );
    const backup = createBackup(client, CONTEXT, { backupDir });

    const accesoEvents: AccesoEvent[] = [];
    const result = restoreBackup(
      client,
      { ...CONTEXT, updatedAt: T2, commandId: "cmd-restore-p19" },
      { fileId: backup.fileId },
      {
        backupDir,
        accesoEvents: new AccesoEventEmitter(event => accesoEvents.push(event)),
      },
    );
    clients.push(result.client);

    expect(result.invalidatedSessions).toBe(1);
    expect(accesoEvents).toHaveLength(1);
    expect(employee.id).toBeTruthy();
    expect(accesoEvents[0]?.payload).toMatchObject({ reason: "backup_restore" });
    expect(() => resume(result.client.connection, { token: session.token })).toThrowError(
      /SESSION_EXPIRED/,
    );
  });

  it("backup:completed se emite con fileId, size y durationMs", async () => {
    const { client } = createFileClient();
    const events: RespaldosEvent[] = [];
    const result = await runAutomaticBackupWithRetry(client, {
      now: T0,
      events: new RespaldosEventEmitter(event => events.push(event)),
      retryDelaysMs: [],
      wait: async () => undefined,
    });

    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("backup:completed");
    expect(events[0]?.payload).toMatchObject({
      fileId: expect.stringMatching(/^auto-2026-12-18T10-00-00-000Z\.db$/),
      size: expect.any(Number),
      durationMs: expect.any(Number),
      actor: "system",
      commandId: null,
    });
    const payload = events[0]?.payload as { size: number; durationMs: number; seq: number };
    expect(payload.size).toBeGreaterThan(0);
    expect(payload.durationMs).toBeGreaterThanOrEqual(0);
    expect(payload.seq).toBeGreaterThan(0);

    const audit = client.connection
      .prepare("SELECT new_value FROM audit_log WHERE module = 'respaldos' AND action = 'create'")
      .get() as { new_value: string };
    expect(JSON.parse(audit.new_value)).toMatchObject({ kind: "auto", verified: true });
  });

  it("health reporta backup local y externo > 24 h como advertencia", async () => {
    const oldTime = "2026-12-15T10:00:00.000Z";
    const { client, externalDir } = createFileClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONFIG_CONTEXT,
        key: "backups.external_path",
        category: "backups",
        value: externalDir,
      }),
    );
    runAutomaticBackup(client, { now: oldTime });
    await runExternalBackupCopyWithRetry(client, {
      retryDelaysMs: [],
      wait: async () => undefined,
      now: oldTime,
    });

    const health = collectSystemHealth(client);
    expect(health.backups.stale).toBe(true);
    expect(health.backups.ageMinutes).not.toBeNull();
    expect(health.backups.ageMinutes!).toBeGreaterThan(24 * 60);
    expect(health.backups.auto).toMatchObject({ stale: true });
    expect(health.backups.external).toMatchObject({ configured: true, stale: true });
    expect(health.backups.external.lastBackupAt).toBe(oldTime);
    const codes = health.warnings.map(warning => warning.code);
    expect(codes).toContain("BACKUP_STALE");
    expect(codes).toContain("BACKUP_EXTERNAL_STALE");

    const report = getBackupHealth(client, Date.parse("2026-12-18T11:00:00.000Z"));
    expect(report.stale).toBe(true);
    expect(report.external.stale).toBe(true);
  });

  it("al arrancar, el scheduler detecta respaldo pendiente y lo ejecuta sin esperar el intervalo", async () => {
    const { client, backupDir } = createFileClient();
    const scheduler = startAutomaticBackupScheduler(client, {
      intervalMs: 60 * 60_000,
      runPendingOnStart: true,
      wait: async () => undefined,
      logger: () => undefined,
    });
    try {
      await scheduler.whenIdle();
      const backups = listBackups(client, { backupDir });
      expect(backups).toHaveLength(1);
      expect(backups[0]?.fileId).toMatch(/^auto-.*\.db$/);
    } finally {
      scheduler.stop();
    }
  });

  it("reintenta con backoff cuando el respaldo falla y registra el error del job", async () => {
    const { client } = createFileClient();
    client.close();
    const delays: number[] = [];
    const logs: string[] = [];
    const result = await runAutomaticBackupWithRetry(client, {
      retryDelaysMs: [10, 25],
      wait: async ms => {
        delays.push(ms);
      },
      logger: message => logs.push(message),
    });

    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(3);
    expect(delays).toEqual([10, 25]);
    expect(logs).toHaveLength(3);
    expect(result.error).toMatch(/CONFLICT/);
    expect(getBackupSchedulerState(client).lastAutoError).toMatch(/CONFLICT/);
  });

  it("copia externa directa sin external_path devuelve skipped sin marcar error", () => {
    const { client } = createFileClient();
    const outcome = copyLatestBackupToExternal(client);
    expect(outcome).toMatchObject({
      ok: false,
      skipped: true,
      reason: "EXTERNAL_PATH_NOT_CONFIGURED",
    });
    expect(getBackupPolicy(client).externalPath).toBeNull();
    expect(getBackupSchedulerState(client).lastExternalError).toBeNull();
  });
});
