/**
 * Repositorio privado del módulo Respaldos (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Respaldos no posee
 * tablas: su persistencia son archivos `.db` en disco. Aquí viven las
 * operaciones de archivo, checkpoint WAL y verificación de integridad SQLite.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import type { SqliteDb } from "../../db/sqlite";
import {
  BACKUP_FILE_EXTENSION,
  RECOGNIZABLE_POS_TABLES,
} from "./schema";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => NodeDatabaseSync;
};

export type SqliteInspection = {
  valid: boolean;
  hasPosTables: boolean;
  message?: string;
};

/** `busy > 0` significa que otra conexión impidió truncar el WAL. */
function checkpointTruncate(db: SqliteDb): void {
  const row = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
    | { busy?: number }
    | undefined;
  if (row && Number(row.busy) > 0) {
    throw new Error("No se pudo truncar el WAL: otra conexión está escribiendo.");
  }
}

function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Copia consistente de la base hacia `targetPath`:
 * - En archivo: `PRAGMA wal_checkpoint(TRUNCATE)` y copia del `.db`.
 * - En memoria: `VACUUM INTO` (no hay archivo fuente que copiar).
 */
export function snapshotDatabase(db: SqliteDb, dbPath: string, targetPath: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  if (dbPath === ":memory:") {
    db.exec(`VACUUM INTO ${quoteSqlString(targetPath)}`);
    return;
  }
  checkpointTruncate(db);
  copyFileSync(dbPath, targetPath);
}

/** Verifica integridad SQLite y que la copia contenga tablas de Uastasi POS. */
export function inspectSqliteFile(filePath: string): SqliteInspection {
  let db: NodeDatabaseSync | null = null;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    const integrityRows = db.prepare("PRAGMA integrity_check").all() as Array<
      Record<string, unknown>
    >;
    const first = integrityRows[0];
    const status = first ? String(Object.values(first)[0] ?? "").toLowerCase() : "";
    if (status !== "ok") {
      return {
        valid: false,
        hasPosTables: false,
        message: status ? `integrity_check: ${status}` : "integrity_check no devolvió resultado.",
      };
    }
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name?: string }>;
    const names = new Set(tables.map(row => row.name ?? ""));
    const hasPosTables = RECOGNIZABLE_POS_TABLES.some(table => names.has(table));
    return {
      valid: true,
      hasPosTables,
      ...(hasPosTables
        ? {}
        : { message: "El archivo no contiene tablas de Uastasi POS." }),
    };
  } catch (error) {
    return {
      valid: false,
      hasPosTables: false,
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Cierre best-effort de la copia de solo lectura.
    }
  }
}

/** `fileId` seguro: solo basename `.db`, sin rutas (`../` prohibido). */
export function isSafeBackupFileId(fileId: string): boolean {
  return (
    typeof fileId === "string" &&
    fileId.length > 0 &&
    fileId === basename(fileId) &&
    !fileId.includes("/") &&
    !fileId.includes("\\") &&
    fileId.endsWith(BACKUP_FILE_EXTENSION)
  );
}

export function backupFileExists(backupDir: string, fileId: string): boolean {
  return existsSync(resolve(backupDir, fileId));
}

export function backupFileSize(filePath: string): number {
  return statSync(filePath).size;
}

export function listBackupFiles(backupDir: string): string[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir).filter(file => file.endsWith(BACKUP_FILE_EXTENSION));
}

/** Incrementa y devuelve la secuencia global de eventos (`sequences.name='event'`). */
export function nextEventSeq(db: SqliteDb): number {
  db.prepare("INSERT INTO sequences (name, value) VALUES ('event', 0) ON CONFLICT(name) DO NOTHING").run();
  db.prepare("UPDATE sequences SET value = value + 1 WHERE name = 'event'").run();
  const row = db.prepare("SELECT value FROM sequences WHERE name = 'event'").get() as {
    value: number;
  };
  return row.value;
}
