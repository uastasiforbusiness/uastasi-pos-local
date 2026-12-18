/**
 * Migración automática e idempotente `pos_state` v1 → esquema relacional v2
 * (`docs/esquema-v2.md` §3, `docs/modulo-configuracion.md` §6.5, `RN-BAK-04`).
 *
 * Secuencia: detectar → respaldo previo verificado → mapear y verificar en una
 * transacción → cuarentenar el blob → marcar `migration.v2_completed_at`.
 * Cualquier fallo revierte la transacción, restaura el respaldo y detiene el
 * arranque con `MIGRATION_FAILED`.
 */

import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import { applyCoreSchema } from "../migrations";
import { releaseSharedDatabase, type PosDbClient } from "../client";
import { createAuditService } from "../../modules/auditoria/service";
import { LegacyStateSchema } from "./legacyV1Schema";
import { LegacyV2Mapper, verifyMigratedData } from "./v2MigrationMapping";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => NodeDatabaseSync;
};

export const MIGRATION_ERROR_CODE = "MIGRATION_FAILED" as const;

export type MigrationStatus =
  | "migrated"
  | "already_completed"
  | "no_legacy_state"
  | "corrupt";

export type MigrationResult = {
  status: MigrationStatus;
  backupPath?: string;
  quarantinePath?: string;
  completedAt?: string;
};

export class MigrationError extends Error {
  readonly code = MIGRATION_ERROR_CODE;

  constructor(
    message: string,
    readonly originalError?: unknown,
  ) {
    super(`${MIGRATION_ERROR_CODE}: ${message}`);
    this.name = "MigrationError";
  }
}

function tableExists(client: PosDbClient, table: string): boolean {
  const row = client.connection
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name: string } | undefined;
  return row?.name === table;
}

function readLegacyPayload(client: PosDbClient): string | null {
  if (!tableExists(client, "pos_state")) return null;
  const row = client.connection
    .prepare("SELECT payload FROM pos_state WHERE id = 1")
    .get() as { payload?: unknown } | undefined;
  return typeof row?.payload === "string" ? row.payload : null;
}

function readCompletedAt(client: PosDbClient): string | null {
  const row = client.connection
    .prepare("SELECT value FROM settings WHERE key = 'migration.v2_completed_at'")
    .get() as { value?: string } | undefined;
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return typeof parsed === "string" && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function backupDirectory(dbPath: string): string {
  return dbPath === ":memory:"
    ? resolve(process.cwd(), "backups")
    : resolve(dirname(dbPath), "backups");
}

function timestampForFile(timestamp: string): string {
  return timestamp.replace(/[:.]/g, "-");
}

function verifyDatabaseContainsLegacyState(path: string, expectedPayload?: string): void {
  const database = new DatabaseSync(path);
  try {
    const table = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pos_state'")
      .get() as { name: string } | undefined;
    if (!table) throw new Error("El respaldo no contiene la tabla pos_state.");
    const row = database
      .prepare("SELECT payload FROM pos_state WHERE id = 1")
      .get() as { payload?: unknown } | undefined;
    if (typeof row?.payload !== "string") {
      throw new Error("El respaldo no contiene el blob pos_state(id=1).");
    }
    if (expectedPayload !== undefined && row.payload !== expectedPayload) {
      throw new Error("El blob pos_state del respaldo no coincide con el original.");
    }
  } finally {
    database.close();
  }
}

function createPreMigrationBackup(
  client: PosDbClient,
  payload: string,
  timestamp: string,
): string {
  const directory = backupDirectory(client.path);
  const backupPath = resolve(directory, `pre-migration-${timestampForFile(timestamp)}.db`);
  try {
    mkdirSync(directory, { recursive: true });
    if (client.path === ":memory:") {
      const escapedPath = backupPath.replace(/'/g, "''");
      client.connection.exec(`VACUUM INTO '${escapedPath}'`);
    } else {
      client.connection.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      copyFileSync(client.path, backupPath);
    }
    verifyDatabaseContainsLegacyState(backupPath, payload);
    return backupPath;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationError(`No se pudo crear o verificar el respaldo previo: ${detail}`, error);
  }
}

function restoreBackupAndFail(
  client: PosDbClient,
  backupPath: string,
  quarantinePath: string,
  quarantineWritten: boolean,
  originalError: unknown,
): never {
  const originalMessage =
    originalError instanceof Error ? originalError.message : String(originalError);
  if (quarantineWritten) rmSync(quarantinePath, { force: true });
  // An in-memory DB has no file to overwrite; the transaction rollback is enough.
  if (client.path === ":memory:") {
    throw new MigrationError(
      `Migración fallida; se revirtió la transacción: ${originalMessage}`,
      originalError,
    );
  }
  try {
    releaseSharedDatabase(client);
    if (!client.isClosed) client.close();
    const dbPath = client.path;
    for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
    copyFileSync(backupPath, dbPath);
    verifyDatabaseContainsLegacyState(dbPath);
  } catch (restoreError) {
    const restoreMessage =
      restoreError instanceof Error ? restoreError.message : String(restoreError);
    throw new MigrationError(
      `Migración fallida y no se pudo restaurar el respaldo previo: ${restoreMessage}`,
      originalError,
    );
  }
  throw new MigrationError(
    `Migración fallida; se restauró el respaldo previo: ${originalMessage}`,
    originalError,
  );
}

function quarantineCorruptState(
  client: PosDbClient,
  payload: string,
  timestamp: string,
): MigrationResult {
  const directory = backupDirectory(client.path);
  mkdirSync(directory, { recursive: true });
  const quarantinePath = resolve(
    directory,
    `pos_state-v1-${timestampForFile(timestamp)}.json`,
  );
  writeFileSync(quarantinePath, payload, "utf8");
  return { status: "corrupt", quarantinePath };
}

/**
 * Ejecuta la migración v1→v2 sobre la conexión compartida del servidor.
 * Devuelve sin efectos si la migración ya se completó o no hay blob v1.
 */
export function migrateV1ToV2(client: PosDbClient): MigrationResult {
  applyCoreSchema(client.connection);
  if (readCompletedAt(client)) return { status: "already_completed" };

  const payload = readLegacyPayload(client);
  if (payload === null) return { status: "no_legacy_state" };

  const timestamp = new Date().toISOString();
  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(payload);
  } catch {
    return quarantineCorruptState(client, payload, timestamp);
  }

  const validation = LegacyStateSchema.safeParse(parsedPayload);
  if (!validation.success) {
    return quarantineCorruptState(client, payload, timestamp);
  }
  const state = validation.data;

  const backupPath = createPreMigrationBackup(client, payload, timestamp);
  const directory = backupDirectory(client.path);
  const quarantinePath = resolve(
    directory,
    `pos_state-v1-${timestampForFile(timestamp)}.json`,
  );
  let quarantineWritten = false;

  try {
    client.withTransaction(tx => {
      const mapper = new LegacyV2Mapper(tx, state, timestamp);
      mapper.populate(tx);
      verifyMigratedData(tx.connection, state);

      writeFileSync(quarantinePath, payload, "utf8");
      quarantineWritten = true;

      tx.connection
        .prepare(
          `INSERT INTO settings (key, value, category, updated_by, updated_at)
           VALUES ('migration.v2_completed_at', ?, 'migration', 'legacy', ?)
           ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             category = excluded.category,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`,
        )
        .run(JSON.stringify(timestamp), timestamp);

      createAuditService(tx.connection, {
        actorId: "legacy",
        actorName: "Migración v1→v2",
      }).record({
        module: "migration",
        entity: "pos_state",
        entityId: "1",
        action: "migrate_v1_v2",
        detail: "Migración v1→v2 completada con respaldo previo verificado.",
        createdAt: timestamp,
      });
    });
  } catch (error) {
    restoreBackupAndFail(client, backupPath, quarantinePath, quarantineWritten, error);
  }

  return { status: "migrated", backupPath, quarantinePath, completedAt: timestamp };
}

export { LegacyStateSchema } from "./legacyV1Schema";
export { verifyMigratedData } from "./v2MigrationMapping";
