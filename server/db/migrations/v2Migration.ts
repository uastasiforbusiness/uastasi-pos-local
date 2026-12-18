/**
 * Migración automática e idempotente `pos_state` v1 → esquema relacional v2
 * (`docs/esquema-v2.md` §3, `docs/modulo-configuracion.md` §6.5, `RN-BAK-04`).
 *
 * Secuencia: detectar → respaldo previo verificado → mapear y verificar en una
 * transacción → cuarentenar el blob → marcar `migration.v2_completed_at`.
 * Cualquier fallo revierte la transacción, restaura el respaldo y detiene el
 * arranque con `MIGRATION_FAILED`.
 */

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import type { SqliteDb } from "../sqlite";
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
  | "corrupt"
  | "not_ready"
  | "diverged";

export type MigrationResult = {
  status: MigrationStatus;
  backupPath?: string;
  quarantinePath?: string;
  completedAt?: string;
  payloadSha256?: string;
  migratedSha256?: string;
};

export type MigrationHealth = {
  status: MigrationStatus;
  diverged: boolean;
  payloadSha256: string | null;
  migratedSha256: string | null;
  detectedAt: string | null;
};

/** Último estado de migración observado por el proceso (lo expone `system.health`). */
let currentMigrationHealth: MigrationHealth = {
  status: "no_legacy_state",
  diverged: false,
  payloadSha256: null,
  migratedSha256: null,
  detectedAt: null,
};

export function getMigrationHealth(): MigrationHealth {
  return { ...currentMigrationHealth };
}

function recordMigrationHealth(status: MigrationStatus, extra: Partial<MigrationHealth> = {}): void {
  currentMigrationHealth = {
    status,
    diverged: status === "diverged",
    payloadSha256: extra.payloadSha256 ?? null,
    migratedSha256: extra.migratedSha256 ?? null,
    detectedAt: extra.detectedAt ?? null,
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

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

function readJsonSetting(client: PosDbClient, key: string): unknown {
  const row = client.connection
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(key) as { value?: string } | undefined;
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as unknown;
  } catch {
    return null;
  }
}

function readCompletedAt(client: PosDbClient): string | null {
  const parsed = readJsonSetting(client, "migration.v2_completed_at");
  return typeof parsed === "string" && parsed.length > 0 ? parsed : null;
}

function readPayloadHash(client: PosDbClient): string | null {
  const parsed = readJsonSetting(client, "migration.v2_payload_sha256");
  return typeof parsed === "string" && /^[0-9a-f]{64}$/.test(parsed) ? parsed : null;
}

function upsertMigrationSetting(
  db: SqliteDb,
  key: string,
  value: unknown,
  timestamp: string,
): void {
  db.prepare(
    `INSERT INTO settings (key, value, category, updated_by, updated_at)
     VALUES (?, ?, 'migration', 'legacy', ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       category = excluded.category,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), timestamp);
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
 *
 * - Si ya existe `migration.v2_completed_at`, compara el SHA-256 del blob actual con
 *   el registrado en `migration.v2_payload_sha256`. Si difiere devuelve `diverged`
 *   sin borrar ni re-migrar: el cutover se hace con `scripts/remigrate-v2.mjs`.
 * - Si el blob es una instalación demo sin activar (`settings.setupCompleted=false`)
 *   devuelve `not_ready` sin respaldo, sin marcador y sin poblar v2.
 */
export function migrateV1ToV2(
  client: PosDbClient,
  options: { forceNotReady?: boolean } = {},
): MigrationResult {
  applyCoreSchema(client.connection);

  const payload = readLegacyPayload(client);
  const completedAt = readCompletedAt(client);
  if (completedAt) {
    const migratedSha = readPayloadHash(client);
    if (payload !== null && migratedSha) {
      const currentSha = sha256Hex(payload);
      if (currentSha !== migratedSha) {
        const detectedAt = new Date().toISOString();
        recordMigrationHealth("diverged", {
          payloadSha256: currentSha,
          migratedSha256: migratedSha,
          detectedAt,
        });
        console.warn(
          `[migración v1→v2] DIVERGENCIA detectada: el blob pos_state cambió después de migrar ` +
            `(migrado=${migratedSha}, actual=${currentSha}). Las tablas v2 están congeladas y no ` +
            `reflejan las mutaciones nuevas. Detén el servidor y ejecuta scripts/remigrate-v2.mjs ` +
            `para hacer el cutover. No se borró nada automáticamente.`,
        );
        try {
          const last = client.connection
            .prepare(
              "SELECT detail FROM audit_log WHERE action = 'migration_diverged' ORDER BY rowid DESC LIMIT 1",
            )
            .get() as { detail?: string | null } | undefined;
          if (!last?.detail?.includes(currentSha)) {
            createAuditService(client.connection, {
              actorId: "system",
              actorName: "Migración v1→v2",
            }).record({
              module: "migration",
              entity: "pos_state",
              entityId: "1",
              action: "migration_diverged",
              detail:
                `Divergencia v1/v2: blob actual ${currentSha} distinto al migrado ${migratedSha}. ` +
                "No se borró ni re-migró; se requiere cutover con scripts/remigrate-v2.mjs.",
              createdAt: detectedAt,
            });
          }
        } catch {
          // La auditoría de divergencia nunca debe impedir el arranque del restaurante.
        }
        return {
          status: "diverged",
          payloadSha256: currentSha,
          migratedSha256: migratedSha,
          completedAt,
        };
      }
    }
    recordMigrationHealth("already_completed", {
      payloadSha256: payload !== null ? sha256Hex(payload) : null,
      migratedSha256: migratedSha,
      detectedAt: completedAt,
    });
    return { status: "already_completed" };
  }

  if (payload === null) {
    recordMigrationHealth("no_legacy_state");
    return { status: "no_legacy_state" };
  }

  const timestamp = new Date().toISOString();
  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(payload);
  } catch {
    recordMigrationHealth("corrupt");
    return quarantineCorruptState(client, payload, timestamp);
  }

  const validation = LegacyStateSchema.safeParse(parsedPayload);
  if (!validation.success) {
    recordMigrationHealth("corrupt");
    return quarantineCorruptState(client, payload, timestamp);
  }
  const state = validation.data;

  // Instalación fresca/demo sin activación: no congelar el seed demo en v2
  // (salvo override explícito de `remigrate-v2 --force`).
  if (state.settings.setupCompleted === false && !options.forceNotReady) {
    recordMigrationHealth("not_ready", { payloadSha256: sha256Hex(payload) });
    return { status: "not_ready", payloadSha256: sha256Hex(payload) };
  }

  const payloadSha = sha256Hex(payload);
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

      upsertMigrationSetting(tx.connection, "migration.v2_completed_at", timestamp, timestamp);
      upsertMigrationSetting(tx.connection, "migration.v2_payload_sha256", payloadSha, timestamp);

      const metadata = mapper.getAuditMetadata();
      createAuditService(tx.connection, {
        actorId: "legacy",
        actorName: "Migración v1→v2",
      }).record({
        module: "migration",
        entity: "pos_state",
        entityId: "1",
        action: "migrate_v1_v2",
        detail:
          "Migración v1→v2 completada con respaldo previo verificado. " +
          `hourly_rate_original=${JSON.stringify(metadata.hourlyRates)}. ` +
          `created_by_unresolved=${metadata.unresolvedCreatedBy}. ` +
          `created_by_ambiguous=${metadata.ambiguousCreatedBy}. ` +
          `payload_sha256=${payloadSha}. ` +
          "Notas: tax_rate_pct histórico usa la tasa vigente al migrar (v1 no guarda tasa por comanda); " +
          "service_fee_cents=0 porque el fee va dentro del subtotal en v1.",
        createdAt: timestamp,
      });
    });
  } catch (error) {
    restoreBackupAndFail(client, backupPath, quarantinePath, quarantineWritten, error);
  }

  recordMigrationHealth("migrated", {
    payloadSha256: payloadSha,
    migratedSha256: payloadSha,
    detectedAt: timestamp,
  });
  return {
    status: "migrated",
    backupPath,
    quarantinePath,
    completedAt: timestamp,
    payloadSha256: payloadSha,
  };
}

export { LegacyStateSchema } from "./legacyV1Schema";
export { verifyMigratedData } from "./v2MigrationMapping";
