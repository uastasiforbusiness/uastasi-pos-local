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
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import type { SqliteDb } from "../../db/sqlite";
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
  BACKUP_DIRECTORY_NAME,
  BACKUP_FILE_EXTENSION,
  BACKUP_FILE_PREFIX,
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

export type CreateBackupOptions = {
  /** Sobrescribe `settings.backups.external_path` (pruebas/composición). */
  backupDir?: string;
  events?: RespaldosEventEmitter;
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
};

export type RestoreBackupResult = {
  restored: true;
  fileId: string;
  meta: BackupMeta;
  invalidatedSessions: number;
  /** Nueva conexión abierta sobre la base restaurada; la anterior quedó cerrada. */
  client: PosDbClient;
};

const BACKUP_FILE_NAME_PATTERN =
  /^uastasi-pos-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-\d+)?\.db$/;

function timestampForFile(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    throw new RespaldosError("INVALID_INPUT", `Timestamp inválido: ${iso}`);
  }
  return new Date(parsed).toISOString().replace(/[:.]/g, "-");
}

function createdAtFromFileId(fileId: string): string | null {
  const match = BACKUP_FILE_NAME_PATTERN.exec(fileId);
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
  const baseName = `${BACKUP_FILE_PREFIX}${timestampForFile(createdAt)}`;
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
      newValue: { fileId, sizeBytes, durationMs, verified: true },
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
  input: { fileId: string },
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
  const snapshotPath = `${dbPath}.restore-rollback-${randomUUID()}.tmp`;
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
    const invalidatedSessions = restoredClient.withTransaction(tx => {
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
        newValue: { fileId, invalidatedSessions: result.revoked },
        commandId: context.commandId,
        createdAt: context.updatedAt,
      });
      return result.revoked;
    });

    const createdAt = requireContextTimestamp(context);
    const meta: BackupMeta = {
      fileId,
      sizeBytes: statSync(dbPath).size,
      createdAt,
      verified: true,
    };
    rmSync(snapshotPath, { force: true });
    rmSync(restoreTempPath, { force: true });
    return { restored: true, fileId, meta, invalidatedSessions, client: restoredClient };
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
