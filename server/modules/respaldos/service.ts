/**
 * Módulo Respaldos — API pública (RT-12).
 *
 * Crea copias verificables de la base SQLite (`PRAGMA wal_checkpoint(TRUNCATE)`
 * + copia), lista su metadata, verifica integridad y restaura de forma atómica
 * con rollback ante fallo. Al restaurar invalida todas las sesiones por Acceso
 * (`RN-BAK-03`) sin cerrar fichajes abiertos (`RN-PER-02`). Lee la política y
 * destino de `settings.backups.*` por el servicio de Configuración.
 *
 * TODO(F2-07): envolver los comandos en idempotencia cuando se aplique en el
 * módulo; hoy `commandId` viaja al evento y a la auditoría.
 */

import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import type { SqliteDb } from "../../db/sqlite";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import type { BackupMeta } from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import type { AccesoEventEmitter } from "../acceso/events";
import { invalidateAllSessions } from "../acceso/service";
import { getSetting } from "../configuracion/service";
import { RespaldosEventEmitter } from "./events";
import {
  backupFileExists,
  backupFileSize,
  inspectSqliteFile,
  isSafeBackupFileId,
  listBackupFiles,
  nextEventSeq,
  snapshotDatabase,
} from "./repo";
import {
  BACKUP_AUTO_PREFIX,
  BACKUP_DIRECTORY_NAME,
  BACKUP_FILE_EXTENSION,
  BACKUP_FILE_PREFIX,
  BACKUP_POST_CLOSE_PREFIX,
  BACKUP_PRE_CLOSE_PREFIX,
  BACKUP_STATUS_FILE,
  BACKUP_STALE_MS,
  EXTERNAL_COPY_INTERVAL_MS,
} from "./schema";

export type RespaldosErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "BACKUP_RESTORE_FAILED";

export class RespaldosError extends Error {
  constructor(
    readonly code: RespaldosErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "RespaldosError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type RespaldosMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
};

export type BackupKind = "manual" | "auto" | "pre_close" | "post_close";

export type CreateBackupOptions = {
  /** Sobrescribe `settings.backups.external_path` (pruebas/composición). */
  backupDir?: string;
  events?: RespaldosEventEmitter;
  /** Nombre base sin extensión (p. ej. `auto-2026-…`); conserva sufijo -2 si ya existe. */
  fileNamePrefix?: string;
  /** Origen del respaldo para auditoría; default `manual`. */
  kind?: BackupKind;
};

export type ListBackupsOptions = {
  backupDir?: string;
};

export type VerifyBackupResult = {
  fileId: string;
  valid: boolean;
  sizeBytes: number;
  hasPosTables: boolean;
  message?: string;
};

export type RestoreBackupOptions = {
  backupDir?: string;
  /** Se ejecuta tras reemplazar el archivo live; costura de prueba para rollback. */
  afterSwap?: () => void;
  /** Reabre la base restaurada (inyectable en pruebas/composición). */
  reopen?: (dbPath: string) => PosDbClient;
  accesoEvents?: AccesoEventEmitter;
  events?: RespaldosEventEmitter;
};

export type RestoreBackupResult = {
  restored: true;
  fileId: string;
  meta: BackupMeta;
  invalidatedSessions: number;
  /** Copia `.bak` de la base anterior preservada antes del swap. */
  preservedBackupPath: string;
  /** Nueva conexión abierta sobre la base restaurada; la anterior quedó cerrada. */
  client: PosDbClient;
};

const BACKUP_FILE_TIMESTAMP_PATTERN = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/;

function timestampForFile(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    throw new RespaldosError("INVALID_INPUT", `Timestamp inválido: ${iso}`);
  }
  return new Date(parsed).toISOString().replace(/[:.]/g, "-");
}

function sanitizeFileStem(value: string): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 140);
}

function createdAtFromFileId(fileId: string): string | null {
  const match = BACKUP_FILE_TIMESTAMP_PATTERN.exec(fileId);
  if (!match) return null;
  const [, date, hours, minutes, seconds, millis] = match;
  return `${date}T${hours}:${minutes}:${seconds}.${millis}Z`;
}

function resolveBackupDirectory(
  db: SqliteDb,
  dbPath: string,
  explicitDir?: string,
): string {
  if (explicitDir?.trim()) return resolve(explicitDir.trim());
  try {
    const configured = getSetting(db, "backups.external_path")?.value;
    if (typeof configured === "string" && configured.trim()) return resolve(configured.trim());
  } catch {
    // Sin tabla de settings: se usa el directorio junto a la base.
  }
  if (dbPath === ":memory:") return resolve(process.cwd(), BACKUP_DIRECTORY_NAME);
  return resolve(dirname(dbPath), BACKUP_DIRECTORY_NAME);
}

function requireContextTimestamp(context: RespaldosMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

/** Crea un respaldo verificado y emite `backup:completed`. */
export function createBackup(
  client: PosDbClient,
  context: RespaldosMutationContext,
  options: CreateBackupOptions = {},
): BackupMeta {
  if (client.isClosed) {
    throw new RespaldosError("CONFLICT", "La base local está cerrada.");
  }
  const backupDir = resolveBackupDirectory(client.connection, client.path, options.backupDir);
  mkdirSync(backupDir, { recursive: true });
  const createdAt = requireContextTimestamp(context);
  const customStem = options.fileNamePrefix ? sanitizeFileStem(options.fileNamePrefix) : "";
  const baseName = customStem
    ? customStem
    : `${BACKUP_FILE_PREFIX}${timestampForFile(createdAt)}`;
  let fileId = `${baseName}${BACKUP_FILE_EXTENSION}`;
  let suffix = 2;
  while (backupFileExists(backupDir, fileId)) {
    fileId = `${baseName}-${suffix}${BACKUP_FILE_EXTENSION}`;
    suffix += 1;
  }
  const targetPath = resolve(backupDir, fileId);
  const startedAt = Date.now();
  try {
    snapshotDatabase(client.connection, client.path, targetPath);
  } catch (error) {
    rmSync(targetPath, { force: true });
    throw new RespaldosError(
      "BACKUP_RESTORE_FAILED",
      `No se pudo crear el respaldo: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const inspection = inspectSqliteFile(targetPath);
  if (!inspection.valid || !inspection.hasPosTables) {
    rmSync(targetPath, { force: true });
    throw new RespaldosError(
      "BACKUP_RESTORE_FAILED",
      `El respaldo no pasó la verificación: ${inspection.message ?? "sin tablas de Uastasi POS"}.`,
    );
  }

  const sizeBytes = backupFileSize(targetPath);
  const durationMs = Math.max(0, Date.now() - startedAt);
  const seq = client.withTransaction(tx => {
    createAuditService(tx.connection, {
      actorId: context.actorId,
      actorName: context.actorName,
      deviceId: context.deviceId,
      ip: context.ip,
    }).record({
      module: "respaldos",
      entity: "backup",
      entityId: fileId,
      action: "create",
      detail: `Creó el respaldo ${fileId}.`,
      newValue: { fileId, sizeBytes, durationMs, verified: true, kind: options.kind ?? "manual" },
      commandId: context.commandId,
      createdAt,
    });
    return nextEventSeq(tx.connection);
  });

  (options.events ?? new RespaldosEventEmitter()).backupCompleted({
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: createdAt,
    seq,
    fileId,
    size: sizeBytes,
    durationMs,
  });

  return { fileId, sizeBytes, createdAt, durationMs, verified: true };
}

/** Lista los respaldos con metadata (sin abrir cada archivo). */
export function listBackups(
  client: PosDbClient,
  options: ListBackupsOptions = {},
): BackupMeta[] {
  const backupDir = resolveBackupDirectory(client.connection, client.path, options.backupDir);
  return listBackupFiles(backupDir)
    .map(fileId => {
      const filePath = resolve(backupDir, fileId);
      const info = statSync(filePath);
      return {
        fileId,
        sizeBytes: info.size,
        createdAt: createdAtFromFileId(fileId) ?? info.mtime.toISOString(),
      } satisfies BackupMeta;
    })
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) || right.fileId.localeCompare(left.fileId),
    );
}

/** Verifica integridad y origen POS de una copia sin modificarla. */
export function verifyBackup(
  client: PosDbClient,
  fileId: string,
  options: ListBackupsOptions = {},
): VerifyBackupResult {
  if (!isSafeBackupFileId(fileId)) {
    throw new RespaldosError("INVALID_INPUT", "El respaldo seleccionado no es válido.");
  }
  const backupDir = resolveBackupDirectory(client.connection, client.path, options.backupDir);
  const filePath = resolve(backupDir, fileId);
  if (!existsSync(filePath)) {
    throw new RespaldosError("NOT_FOUND", `El respaldo ${fileId} ya no está disponible.`);
  }
  const report = inspectSqliteFile(filePath);
  const valid = report.valid && report.hasPosTables;
  return {
    fileId,
    valid,
    sizeBytes: statSync(filePath).size,
    hasPosTables: report.hasPosTables,
    ...(valid ? {} : { message: report.message ?? "El respaldo no es verificable." }),
  };
}

/**
 * Restaura una copia de forma atómica:
 * 1. Verifica la copia (integridad + tablas POS) antes de tocar nada.
 * 2. Toma una copia de seguridad de la base actual y cierra la conexión.
 * 3. Reemplaza el archivo, reabre, aplica esquema idempotente e invalida
 *    todas las sesiones por Acceso (`RN-BAK-03`) en la misma transacción que
 *    audita la restauración.
 * 4. Si cualquier paso posterior falla, revierte el archivo desde la copia de
 *    seguridad y lanza `BACKUP_RESTORE_FAILED`.
 *
 * En éxito devuelve una conexión nueva (`result.client`); la recibida queda
 * cerrada. En fallo posterior al reemplazo, la base anterior se restaura y la
 * conexión recibida permanece cerrada (el llamador debe reabrir con
 * `openDatabase`/`openSharedDatabase`).
 */
export function restoreBackup(
  client: PosDbClient,
  context: RespaldosMutationContext,
  input: { fileId: string; reason?: string },
  options: RestoreBackupOptions = {},
): RestoreBackupResult {
  if (client.path === ":memory:") {
    throw new RespaldosError(
      "INVALID_INPUT",
      "No se puede restaurar un respaldo sobre una base en memoria.",
    );
  }
  if (client.isClosed) {
    throw new RespaldosError("CONFLICT", "La base local está cerrada.");
  }
  const fileId = input.fileId?.trim() ?? "";
  if (!isSafeBackupFileId(fileId)) {
    throw new RespaldosError("INVALID_INPUT", "El respaldo seleccionado no es válido.");
  }
  const backupDir = resolveBackupDirectory(client.connection, client.path, options.backupDir);
  const sourcePath = resolve(backupDir, fileId);
  if (!existsSync(sourcePath)) {
    throw new RespaldosError("NOT_FOUND", `El respaldo ${fileId} ya no está disponible.`);
  }
  const preflight = inspectSqliteFile(sourcePath);
  if (!preflight.valid || !preflight.hasPosTables) {
    throw new RespaldosError(
      "BACKUP_RESTORE_FAILED",
      `El respaldo ${fileId} no es verificable: ${preflight.message ?? "sin tablas de Uastasi POS"}.`,
    );
  }

  const dbPath = client.path;
  // Copia de la base actual preservada como `.bak` antes del swap (rollback y respaldo previo).
  const snapshotPath = `${dbPath}.bak`;
  const restoreTempPath = `${dbPath}.restore-new-${randomUUID()}.tmp`;
  let snapshotCreated = false;
  let newClient: PosDbClient | null = null;

  try {
    snapshotDatabase(client.connection, dbPath, snapshotPath);
    snapshotCreated = true;
    client.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
    copyFileSync(sourcePath, restoreTempPath);
    rmSync(dbPath, { force: true });
    renameSync(restoreTempPath, dbPath);

    options.afterSwap?.();

    const reopen = options.reopen ?? openDatabase;
    newClient = reopen(dbPath);
    const integrityRows = newClient.connection.prepare("PRAGMA integrity_check").all() as Array<
      Record<string, unknown>
    >;
    const firstIntegrity = integrityRows[0];
    const integrity = firstIntegrity
      ? String(Object.values(firstIntegrity)[0] ?? "").toLowerCase()
      : "";
    if (integrity !== "ok") {
      throw new Error(`integrity_check del respaldo restaurado: ${integrity || "vacío"}`);
    }
    applyCoreSchema(newClient.connection);

    const restoredClient = newClient;
    const restored = restoredClient.withTransaction(tx => {
      const result = invalidateAllSessions(
        tx,
        {
          actorId: context.actorId,
          actorName: context.actorName,
          deviceId: context.deviceId,
          ip: context.ip,
          updatedAt: context.updatedAt,
          commandId: context.commandId,
        },
        {
          reason: "backup_restore",
          message: `Respaldo ${fileId} restaurado; inicia sesión nuevamente.`,
        },
        { events: options.accesoEvents },
      );
      createAuditService(tx.connection, {
        actorId: context.actorId,
        actorName: context.actorName,
        deviceId: context.deviceId,
        ip: context.ip,
      }).record({
        module: "respaldos",
        entity: "backup",
        entityId: fileId,
        action: "restore",
        detail: `Restauró el respaldo ${fileId}.`,
        reason: input.reason?.trim() || "Restauración manual desde Administración.",
        newValue: { fileId, invalidatedSessions: result.revoked },
        commandId: context.commandId,
        createdAt: context.updatedAt,
      });
      return { invalidatedSessions: result.revoked, seq: nextEventSeq(tx.connection) };
    });
    const invalidatedSessions = restored.invalidatedSessions;

    const createdAt = requireContextTimestamp(context);
    const sizeBytes = statSync(dbPath).size;
    const meta: BackupMeta = {
      fileId,
      sizeBytes,
      createdAt,
      verified: true,
    };
    rmSync(restoreTempPath, { force: true });
    (options.events ?? new RespaldosEventEmitter()).restoreCompleted({
      eventId: randomUUID(),
      commandId: context.commandId ?? null,
      deviceId: context.deviceId ?? "server",
      actor: context.actorId,
      timestamp: createdAt,
      seq: restored.seq,
      fileId,
      invalidatedSessions,
      size: sizeBytes,
    });
    return {
      restored: true,
      fileId,
      meta,
      invalidatedSessions,
      preservedBackupPath: snapshotPath,
      client: restoredClient,
    };
  } catch (error) {
    try {
      if (newClient && !newClient.isClosed) newClient.close();
    } catch {
      // Cierre best-effort antes de revertir el archivo.
    }
    rmSync(restoreTempPath, { force: true });

    if (snapshotCreated) {
      try {
        rmSync(dbPath, { force: true });
        for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
        renameSync(snapshotPath, dbPath);
        for (const suffix of ["-wal", "-shm"]) rmSync(`${snapshotPath}${suffix}`, { force: true });
        const probeFactory = options.reopen ?? openDatabase;
        const probe = probeFactory(dbPath);
        probe.close();
      } catch (rollbackError) {
        const detail = error instanceof Error ? error.message : String(error);
        const rollbackDetail =
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new RespaldosError(
          "BACKUP_RESTORE_FAILED",
          `No se pudo restaurar ${fileId} (${detail}) ni revertir la base anterior (${rollbackDetail}).`,
        );
      }
    }

    const detail = error instanceof Error ? error.message : String(error);
    throw new RespaldosError(
      "BACKUP_RESTORE_FAILED",
      `No se pudo restaurar el respaldo ${fileId}: ${detail}. Se conservó la base anterior.`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* F3-04: respaldos automáticos, copia externa, cierre de turno y health      */
/* -------------------------------------------------------------------------- */

export type BackupPolicy = {
  intervalMinutes: number;
  externalPath: string | null;
  closeOfShift: boolean;
  /** RN-BAK-01 / ESP-CFG-94: el respaldo automático no es desactivable. */
  autoEnabled: boolean;
  /** Copia externa diaria habilitada (RN-BAK-02). */
  dailyExternal: boolean;
};

/** Directorio local de respaldos: `backups/` junto a la base (fuera de la DB activa). */
export function resolveLocalBackupDirectory(client: PosDbClient): string {
  if (client.path === ":memory:") return resolve(process.cwd(), BACKUP_DIRECTORY_NAME);
  return resolve(dirname(client.path), BACKUP_DIRECTORY_NAME);
}

/** Lee la política de `settings.backups.*` por el servicio de Configuración. */
export function getBackupPolicy(client: PosDbClient): BackupPolicy {
  const defaults = DEFAULT_SETTINGS.backups;
  const read = <T>(key: string, fallback: T): T => {
    try {
      const value = getSetting(client.connection, key)?.value;
      return (value as T | undefined) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const intervalRaw = read<unknown>("backups.interval_minutes", defaults.interval_minutes);
  const intervalMinutes =
    typeof intervalRaw === "number" && Number.isFinite(intervalRaw) && intervalRaw >= 1
      ? Math.floor(intervalRaw)
      : defaults.interval_minutes;
  const externalRaw = read<unknown>("backups.external_path", defaults.external_path);
  const externalPath =
    typeof externalRaw === "string" && externalRaw.trim() ? externalRaw.trim() : null;
  const closeRaw = read<unknown>("backups.close_of_shift", defaults.close_of_shift);
  const autoRaw = read<unknown>("backups.auto_enabled", true);
  const dailyRaw = read<unknown>("backups.daily_external", true);
  return {
    intervalMinutes,
    externalPath,
    closeOfShift: closeRaw !== false,
    // RN-BAK-01 / ESP-CFG-94: el respaldo periódico no es desactivable.
    autoEnabled: autoRaw !== false,
    dailyExternal: dailyRaw !== false,
  };
}

export type BackupSchedulerState = {
  lastAutoAt: string | null;
  lastAutoFileId: string | null;
  lastAutoAttemptAt: string | null;
  lastAutoError: string | null;
  lastExternalAt: string | null;
  lastExternalFileId: string | null;
  lastExternalAttemptAt: string | null;
  lastExternalError: string | null;
  lastExternalRetryCount: number;
};

const EMPTY_SCHEDULER_STATE: BackupSchedulerState = {
  lastAutoAt: null,
  lastAutoFileId: null,
  lastAutoAttemptAt: null,
  lastAutoError: null,
  lastExternalAt: null,
  lastExternalFileId: null,
  lastExternalAttemptAt: null,
  lastExternalError: null,
  lastExternalRetryCount: 0,
};

/** Estado en memoria para bases `:memory:` (pruebas); en archivo vive junto a los respaldos. */
const memorySchedulerStates = new WeakMap<SqliteDb, BackupSchedulerState>();

function schedulerStatePath(client: PosDbClient): string {
  return resolve(resolveLocalBackupDirectory(client), BACKUP_STATUS_FILE);
}

function cloneSchedulerState(state: BackupSchedulerState): BackupSchedulerState {
  return { ...EMPTY_SCHEDULER_STATE, ...state };
}

export function getBackupSchedulerState(client: PosDbClient): BackupSchedulerState {
  if (client.path === ":memory:") {
    const stored = memorySchedulerStates.get(client.connection);
    return cloneSchedulerState(stored ?? EMPTY_SCHEDULER_STATE);
  }
  try {
    const raw = readFileSync(schedulerStatePath(client), "utf8");
    const parsed = JSON.parse(raw) as Partial<BackupSchedulerState>;
    return cloneSchedulerState(parsed as BackupSchedulerState);
  } catch {
    return cloneSchedulerState(EMPTY_SCHEDULER_STATE);
  }
}

function persistSchedulerState(client: PosDbClient, state: BackupSchedulerState): void {
  const next = cloneSchedulerState(state);
  if (client.path === ":memory:") {
    memorySchedulerStates.set(client.connection, next);
    return;
  }
  try {
    const path = schedulerStatePath(client);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    rmSync(path, { force: true });
    renameSync(tmp, path);
  } catch {
    // El estado es best-effort: un fallo de escritura no invalida el respaldo ya creado.
  }
}

function nowIsoFrom(value?: string | (() => string)): string {
  if (typeof value === "function") return value();
  return value ?? new Date().toISOString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultWait(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref?.();
  });
}

export type AutomaticBackupOptions = {
  backupDir?: string;
  events?: RespaldosEventEmitter;
  now?: string | (() => string);
};

/** Ejecuta un respaldo automático en `backups/auto-<timestamp>.db` (sin reintentos). */
export function runAutomaticBackup(
  client: PosDbClient,
  options: AutomaticBackupOptions = {},
): BackupMeta {
  const createdAt = nowIsoFrom(options.now);
  const backupDir = options.backupDir ?? resolveLocalBackupDirectory(client);
  return createBackup(
    client,
    {
      actorId: "system",
      actorName: "Sistema",
      updatedAt: createdAt,
      commandId: null,
      deviceId: "server",
      ip: null,
    },
    {
      backupDir,
      events: options.events,
      kind: "auto",
      fileNamePrefix: `${BACKUP_AUTO_PREFIX}-${timestampForFile(createdAt)}`,
    },
  );
}

export type BackupJobResult = {
  ok: boolean;
  meta?: BackupMeta;
  attempts: number;
  error?: string;
};

export type AutomaticBackupRunOptions = AutomaticBackupOptions & {
  /** Esperas entre reintentos; default [1s, 5s, 15s]. */
  retryDelaysMs?: number[];
  wait?: (ms: number) => Promise<void>;
  logger?: (message: string) => void;
};

/** Job de respaldo automático con reintentos y backoff; nunca lanza al llamador. */
export async function runAutomaticBackupWithRetry(
  client: PosDbClient,
  options: AutomaticBackupRunOptions = {},
): Promise<BackupJobResult> {
  const retryDelays = options.retryDelaysMs ?? [1_000, 5_000, 15_000];
  const wait = options.wait ?? defaultWait;
  const log = options.logger ?? ((message: string) => console.error(message));
  const state = getBackupSchedulerState(client);
  let attempt = 0;
  while (attempt <= retryDelays.length) {
    attempt += 1;
    const at = nowIsoFrom(options.now);
    state.lastAutoAttemptAt = at;
    try {
      const meta = runAutomaticBackup(client, { ...options, now: at });
      state.lastAutoAt = meta.createdAt;
      state.lastAutoFileId = meta.fileId;
      state.lastAutoError = null;
      persistSchedulerState(client, state);
      return { ok: true, meta, attempts: attempt };
    } catch (error) {
      const message = errorMessage(error);
      state.lastAutoError = message;
      persistSchedulerState(client, state);
      log(`[backup-auto] intento ${attempt} falló: ${message}`);
      if (attempt > retryDelays.length) {
        return { ok: false, attempts: attempt, error: message };
      }
      await wait(retryDelays[attempt - 1] ?? 0);
    }
  }
  return { ok: false, attempts: attempt, error: "Respaldo automático sin resultado." };
}

export type ExternalCopyOutcome = {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  fileId?: string;
  externalPath?: string;
  targetPath?: string;
  sizeBytes?: number;
  durationMs?: number;
  error?: string;
};

export type ExternalCopyOptions = {
  backupDir?: string;
  /** Sobrescribe `settings.backups.external_path` (pruebas/composición). */
  externalDir?: string;
  now?: string | (() => string);
};

/**
 * Copia el respaldo local más reciente al destino externo configurado de
 * forma atómica (temporal + rename) y verifica su integridad. Registra el
 * resultado en el estado de backups y en auditoría; los errores quedan como
 * advertencia en health.
 */
export function copyLatestBackupToExternal(
  client: PosDbClient,
  options: ExternalCopyOptions = {},
): ExternalCopyOutcome {
  const at = nowIsoFrom(options.now);
  const state = getBackupSchedulerState(client);
  const localDir = options.backupDir ?? resolveLocalBackupDirectory(client);
  const policy = getBackupPolicy(client);
  const externalDirRaw = options.externalDir ?? policy.externalPath;
  if (!externalDirRaw || !externalDirRaw.trim()) {
    return { ok: false, skipped: true, reason: "EXTERNAL_PATH_NOT_CONFIGURED" };
  }
  const externalDir = resolve(externalDirRaw.trim());
  const startedAt = Date.now();
  let tempPath: string | null = null;
  try {
    const backups = listBackups(client, { backupDir: localDir });
    const latest = backups[0];
    if (!latest) {
      throw new Error("No hay respaldo local para copiar al medio externo.");
    }
    const sourcePath = resolve(localDir, latest.fileId);
    mkdirSync(externalDir, { recursive: true });
    const targetPath = resolve(externalDir, latest.fileId);
    tempPath = `${targetPath}.${randomUUID()}.tmp`;
    copyFileSync(sourcePath, tempPath);
    const inspection = inspectSqliteFile(tempPath);
    if (!inspection.valid || !inspection.hasPosTables) {
      throw new Error(
        `La copia externa no pasó la verificación: ${inspection.message ?? "sin tablas de Uastasi POS"}.`,
      );
    }
    rmSync(targetPath, { force: true });
    renameSync(tempPath, targetPath);
    tempPath = null;
    const sizeBytes = statSync(targetPath).size;
    const durationMs = Math.max(0, Date.now() - startedAt);
    try {
      client.withTransaction(tx => {
        createAuditService(tx.connection, {
          actorId: "system",
          actorName: "Sistema",
          deviceId: "server",
          ip: null,
        }).record({
          module: "respaldos",
          entity: "backup",
          entityId: latest.fileId,
          action: "external_copy",
          detail: `Copió el respaldo ${latest.fileId} al medio externo.`,
          newValue: { fileId: latest.fileId, externalPath: externalDir, sizeBytes, durationMs, verified: true },
          commandId: null,
          createdAt: at,
        });
      });
    } catch {
      // La copia externa ya quedó verificada; un fallo de auditoría no la invalida.
    }
    state.lastExternalAt = at;
    state.lastExternalFileId = latest.fileId;
    state.lastExternalAttemptAt = at;
    state.lastExternalError = null;
    state.lastExternalRetryCount = 0;
    persistSchedulerState(client, state);
    return {
      ok: true,
      fileId: latest.fileId,
      externalPath: externalDir,
      targetPath,
      sizeBytes,
      durationMs,
    };
  } catch (error) {
    if (tempPath) rmSync(tempPath, { force: true });
    const message = errorMessage(error);
    state.lastExternalAttemptAt = at;
    state.lastExternalError = message;
    state.lastExternalRetryCount = (state.lastExternalRetryCount ?? 0) + 1;
    persistSchedulerState(client, state);
    return { ok: false, error: message };
  }
}

export type ExternalCopyResult = ExternalCopyOutcome & {
  attempts: number;
};

/** Copia externa con reintentos y backoff; no lanza al llamador. */
export async function runExternalBackupCopyWithRetry(
  client: PosDbClient,
  options: ExternalCopyOptions & {
    retryDelaysMs?: number[];
    wait?: (ms: number) => Promise<void>;
    logger?: (message: string) => void;
  } = {},
): Promise<ExternalCopyResult> {
  const retryDelays = options.retryDelaysMs ?? [5_000, 15_000, 60_000];
  const wait = options.wait ?? defaultWait;
  const log = options.logger ?? ((message: string) => console.error(message));
  let attempt = 0;
  while (attempt <= retryDelays.length) {
    attempt += 1;
    const outcome = copyLatestBackupToExternal(client, options);
    if (outcome.ok || outcome.skipped) return { ...outcome, attempts: attempt };
    log(`[backup-external] intento ${attempt} falló: ${outcome.error ?? "error desconocido"}`);
    if (attempt > retryDelays.length) return { ...outcome, attempts: attempt };
    await wait(retryDelays[attempt - 1] ?? 0);
  }
  return { ok: false, attempts: attempt, error: "Copia externa sin resultado." };
}

/** ¿Toca intentar la copia diaria a medio externo? (cada 24 h o si nunca hubo). */
export function isExternalCopyDue(
  client: PosDbClient,
  nowMs: number = Date.now(),
  intervalMs: number = EXTERNAL_COPY_INTERVAL_MS,
): boolean {
  const policy = getBackupPolicy(client);
  if (!policy.externalPath) return false;
  const state = getBackupSchedulerState(client);
  const candidates: number[] = [];
  if (state.lastExternalAt) {
    const parsed = Date.parse(state.lastExternalAt);
    if (!Number.isNaN(parsed)) candidates.push(parsed);
  }
  try {
    const external = listBackups(client, { backupDir: policy.externalPath });
    if (external[0]) {
      const parsed = Date.parse(external[0].createdAt);
      if (!Number.isNaN(parsed)) candidates.push(parsed);
    }
  } catch {
    // Un destino inaccesible se considera vencido y el intento reportará el error.
  }
  if (candidates.length === 0) return true;
  const newest = Math.max(...candidates);
  return nowMs - newest >= intervalMs;
}

export async function runDailyExternalCopyIfDue(
  client: PosDbClient,
  options: ExternalCopyOptions & {
    nowMs?: () => number;
    intervalMs?: number;
    retryDelaysMs?: number[];
    wait?: (ms: number) => Promise<void>;
    logger?: (message: string) => void;
  } = {},
): Promise<ExternalCopyResult> {
  const nowMs = options.nowMs ? options.nowMs() : Date.now();
  if (!isExternalCopyDue(client, nowMs, options.intervalMs)) {
    return { ok: true, skipped: true, reason: "NOT_DUE", attempts: 0 };
  }
  return runExternalBackupCopyWithRetry(client, {
    ...options,
    now: options.now ?? new Date(nowMs).toISOString(),
  });
}

export type AutomaticBackupSchedulerOptions = {
  /** Default: `settings.backups.interval_minutes` × 60 000 (15 min). */
  intervalMs?: number;
  events?: RespaldosEventEmitter;
  retryDelaysMs?: number[];
  externalRetryDelaysMs?: number[];
  wait?: (ms: number) => Promise<void>;
  nowMs?: () => number;
  logger?: (message: string) => void;
  /** Verifica al arrancar si hay respaldo pendiente y lo ejecuta (default true). */
  runPendingOnStart?: boolean;
  externalIntervalMs?: number;
};

export type AutomaticBackupScheduler = {
  readonly intervalMs: number;
  stop(): void;
  runNow(): Promise<BackupJobResult>;
  runExternalNow(): Promise<ExternalCopyResult>;
  whenIdle(): Promise<void>;
};

/**
 * Arranca el job de respaldos automáticos (RN-BAK-01/02): cada
 * `backups.interval_minutes` ejecuta `wal_checkpoint(TRUNCATE)` + copia a
 * `backups/auto-<timestamp>.db` y, si toca, la copia externa diaria. El timer
 * es `unref` y el trabajo corre async con reintentos; si el servidor arranca
 * con respaldo pendiente, lo ejecuta de inmediato.
 */
export function startAutomaticBackupScheduler(
  client: PosDbClient,
  options: AutomaticBackupSchedulerOptions = {},
): AutomaticBackupScheduler {
  const policy = getBackupPolicy(client);
  const intervalMs = Math.max(1, options.intervalMs ?? policy.intervalMinutes * 60_000);
  const nowMs = options.nowMs ?? (() => Date.now());
  const log = options.logger ?? ((message: string) => console.error(message));
  let stopped = false;
  let autoInFlight: Promise<BackupJobResult> | null = null;
  let externalInFlight: Promise<ExternalCopyResult> | null = null;

  const runNow = (): Promise<BackupJobResult> => {
    if (autoInFlight) return autoInFlight;
    const promise = runAutomaticBackupWithRetry(client, {
      events: options.events,
      retryDelaysMs: options.retryDelaysMs,
      wait: options.wait,
      logger: options.logger,
      now: () => new Date(nowMs()).toISOString(),
    }).finally(() => {
      if (autoInFlight === promise) autoInFlight = null;
    });
    autoInFlight = promise;
    return promise;
  };

  const runExternalNow = (): Promise<ExternalCopyResult> => {
    if (externalInFlight) return externalInFlight;
    const promise = runDailyExternalCopyIfDue(client, {
      retryDelaysMs: options.externalRetryDelaysMs,
      wait: options.wait,
      logger: options.logger,
      nowMs,
      intervalMs: options.externalIntervalMs,
    }).finally(() => {
      if (externalInFlight === promise) externalInFlight = null;
    });
    externalInFlight = promise;
    return promise;
  };

  const runCycle = (): void => {
    if (stopped) return;
    const policyNow = getBackupPolicy(client);
    if (!policyNow.autoEnabled) return;
    runNow()
      .then(() =>
        policyNow.dailyExternal
          ? runExternalNow()
          : Promise.resolve<ExternalCopyResult>({
              ok: true,
              skipped: true,
              reason: "DAILY_EXTERNAL_DISABLED",
              attempts: 0,
            }),
      )
      .then(result => {
        if (!result.ok && !result.skipped) {
          log(`[backup-external] copia diaria no completada: ${result.error ?? "error desconocido"}`);
        }
      })
      .catch(error => {
        log(`[backup-auto] job falló: ${errorMessage(error)}`);
      });
  };

  const hasPendingBackup = (): boolean => {
    try {
      const backups = listBackups(client, { backupDir: resolveLocalBackupDirectory(client) });
      const newest = backups[0]?.createdAt;
      if (!newest) return true;
      const newestMs = Date.parse(newest);
      if (Number.isNaN(newestMs)) return true;
      return nowMs() - newestMs >= intervalMs;
    } catch {
      return true;
    }
  };

  const timer = setInterval(() => runCycle(), intervalMs);
  timer.unref?.();

  if (options.runPendingOnStart !== false) {
    if (hasPendingBackup()) {
      runCycle();
    } else {
      void runExternalNow();
    }
  }

  return {
    intervalMs,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
    runNow,
    runExternalNow,
    async whenIdle() {
      while (autoInFlight || externalInFlight) {
        const pending: Array<Promise<unknown>> = [];
        if (autoInFlight) pending.push(autoInFlight);
        if (externalInFlight) pending.push(externalInFlight);
        await Promise.allSettled(pending);
      }
    },
  };
}

export type ShiftCloseBackupOptions = {
  backupDir?: string;
  events?: RespaldosEventEmitter;
  now?: string;
};

function sanitizeShiftId(shiftId: string): string {
  return sanitizeFileStem(shiftId) || "shift";
}

/** Respaldo pre-cierre `backups/pre-close-<shift_id>.db` si `backups.close_of_shift` está activo. */
export function createPreCloseBackup(
  client: PosDbClient,
  context: RespaldosMutationContext,
  shiftId: string,
  options: ShiftCloseBackupOptions = {},
): BackupMeta | null {
  if (!shiftId || !shiftId.trim()) return null;
  if (!getBackupPolicy(client).closeOfShift) return null;
  const createdAt = options.now ?? context.updatedAt ?? new Date().toISOString();
  return createBackup(
    client,
    { ...context, updatedAt: createdAt },
    {
      backupDir: options.backupDir ?? resolveLocalBackupDirectory(client),
      events: options.events,
      kind: "pre_close",
      fileNamePrefix: `${BACKUP_PRE_CLOSE_PREFIX}-${sanitizeShiftId(shiftId)}`,
    },
  );
}

/** Respaldo post-cierre `backups/post-close-<shift_id>.db` si `backups.close_of_shift` está activo. */
export function createPostCloseBackup(
  client: PosDbClient,
  context: RespaldosMutationContext,
  shiftId: string,
  options: ShiftCloseBackupOptions = {},
): BackupMeta | null {
  if (!shiftId || !shiftId.trim()) return null;
  if (!getBackupPolicy(client).closeOfShift) return null;
  const createdAt = options.now ?? context.updatedAt ?? new Date().toISOString();
  return createBackup(
    client,
    { ...context, updatedAt: createdAt },
    {
      backupDir: options.backupDir ?? resolveLocalBackupDirectory(client),
      events: options.events,
      kind: "post_close",
      fileNamePrefix: `${BACKUP_POST_CLOSE_PREFIX}-${sanitizeShiftId(shiftId)}`,
    },
  );
}

export type BackupHealthReport = {
  count: number;
  lastBackupAt: string | null;
  ageMinutes: number | null;
  stale: boolean;
  auto: {
    lastBackupAt: string | null;
    ageMinutes: number | null;
    stale: boolean;
    lastError: string | null;
  };
  external: {
    configured: boolean;
    path: string | null;
    lastBackupAt: string | null;
    ageMinutes: number | null;
    stale: boolean;
    lastError: string | null;
  };
};

function ageMinutesOf(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, Math.round(((nowMs - parsed) / 60_000) * 100) / 100);
}

function isStaleAt(iso: string | null, nowMs: number): boolean {
  if (!iso) return true;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > BACKUP_STALE_MS;
}

/** Estado de respaldos para health check (local auto/manual y copia externa). */
export function getBackupHealth(
  client: PosDbClient,
  nowMs: number = Date.now(),
  options: { backupDir?: string; externalDir?: string } = {},
): BackupHealthReport {
  const state = getBackupSchedulerState(client);
  const localDir = options.backupDir ?? resolveLocalBackupDirectory(client);
  let localBackups: BackupMeta[] = [];
  try {
    localBackups = listBackups(client, { backupDir: localDir });
  } catch {
    localBackups = [];
  }
  const lastLocal = localBackups[0] ?? null;
  const lastLocalAt = lastLocal?.createdAt ?? null;
  const autoFile = localBackups.find(entry => entry.fileId.startsWith(`${BACKUP_AUTO_PREFIX}-`));
  const autoCandidates = [autoFile?.createdAt ?? null, state.lastAutoAt].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const autoLastAt = autoCandidates.length
    ? autoCandidates.sort((left, right) => right.localeCompare(left))[0] ?? null
    : null;

  const policy = getBackupPolicy(client);
  const externalPathRaw = options.externalDir ?? policy.externalPath;
  const configured = Boolean(externalPathRaw && externalPathRaw.trim());
  let externalLastAt: string | null = null;
  let externalLastError: string | null = state.lastExternalError;
  if (configured) {
    try {
      const externalBackups = listBackups(client, { backupDir: externalPathRaw!.trim() });
      const lastExternal = externalBackups[0] ?? null;
      externalLastAt = lastExternal?.createdAt ?? null;
      const candidates = [externalLastAt, state.lastExternalAt].filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      );
      if (candidates.length) {
        externalLastAt = candidates.sort((left, right) => right.localeCompare(left))[0] ?? null;
      }
    } catch (error) {
      externalLastError = errorMessage(error);
    }
  } else {
    externalLastError = null;
  }

  return {
    count: localBackups.length,
    lastBackupAt: lastLocalAt,
    ageMinutes: ageMinutesOf(lastLocalAt, nowMs),
    stale: isStaleAt(lastLocalAt, nowMs),
    auto: {
      lastBackupAt: autoLastAt,
      ageMinutes: ageMinutesOf(autoLastAt, nowMs),
      stale: isStaleAt(autoLastAt, nowMs),
      lastError: state.lastAutoError,
    },
    external: {
      configured,
      path: configured ? resolve(externalPathRaw!.trim()) : null,
      lastBackupAt: externalLastAt,
      ageMinutes: ageMinutesOf(externalLastAt, nowMs),
      stale: !configured || isStaleAt(externalLastAt, nowMs),
      lastError: externalLastError,
    },
  };
}
