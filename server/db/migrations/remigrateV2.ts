/**
 * Protocolo de cutover v1→v2 (`docs/esquema-v2.md` §3, F2-12).
 *
 * Se ejecuta con el servidor DETENIDO cuando `migrateV1ToV2` detecta divergencia:
 * el blob `pos_state` cambió después de migrar y las tablas v2 quedaron congeladas.
 *
 * Pasos:
 * 1. Precheck de solo lectura: si el blob ya migró con el mismo hash → no-op
 *    (sin tocar nada ni duplicar stock/pagos). Si hay divergencia o un seed
 *    `not_ready`, se exige `--force` explícito para continuar.
 * 2. Respaldo verificado `backups/remigrate-<timestamp>.bak` antes de borrar nada.
 * 3. Limpia las tablas de dominio v2 en orden seguro por FKs (hijos primero),
 *    registrando filas afectadas por tabla.
 * 4. Borra `migration.v2_completed_at` y `migration.v2_payload_sha256`.
 * 5. Re-ejecuta `migrateV1ToV2`, que crea su propio respaldo previo, valida
 *    totales/stock aditivo/pagos y vuelve a marcar la migración.
 */

import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import type { PosDbClient } from "../client";
import { migrateV1ToV2, sha256Hex, type MigrationResult } from "./v2Migration";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => NodeDatabaseSync;
};

/** Tablas de dominio escrito por la migración, en orden seguro por llaves foráneas. */
const DOMAIN_TABLES_IN_DELETE_ORDER = [
  "printer_routes",
  "sale_payments",
  "order_items",
  "inventory_movements",
  "cash_movements",
  "orders",
  "sales",
  "shifts",
  "attendance",
  "deliveries",
  "recipes",
  "tables",
  "zones",
  "products",
  "categories",
  "employees",
] as const;

export type RemigrateStatus = "noop" | "remigrated";

export type RemigrateResult = {
  status: RemigrateStatus;
  cleanedRows: Record<string, number>;
  migration: MigrationResult;
  backupPath?: string;
  hashBefore: string;
  hashAfter: string;
};

export type RemigrateOptions = {
  /** Permite continuar sobre una base `diverged` o `not_ready`. */
  force?: boolean;
  /** Destino de trazas del protocolo (por defecto consola). */
  log?: (line: string) => void;
};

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
  if (!tableExists(client, "settings")) return null;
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

function timestampForFile(timestamp: string): string {
  return timestamp.replace(/[:.]/g, "-");
}

function backupDirectory(dbPath: string): string {
  return dbPath === ":memory:"
    ? resolve(process.cwd(), "backups")
    : resolve(dirname(dbPath), "backups");
}

function verifyBackup(path: string, expectedPayload: string): void {
  const database = new DatabaseSync(path);
  try {
    const row = database
      .prepare("SELECT payload FROM pos_state WHERE id = 1")
      .get() as { payload?: unknown } | undefined;
    if (typeof row?.payload !== "string") {
      throw new Error("El respaldo no contiene el blob pos_state(id=1).");
    }
    if (row.payload !== expectedPayload) {
      throw new Error("El blob pos_state del respaldo no coincide con el original.");
    }
  } finally {
    database.close();
  }
}

function createRemigrateBackup(
  client: PosDbClient,
  payload: string,
  timestamp: string,
): string {
  const directory = backupDirectory(client.path);
  const backupPath = resolve(directory, `remigrate-${timestampForFile(timestamp)}.bak`);
  try {
    mkdirSync(directory, { recursive: true });
    if (client.path === ":memory:") {
      const escapedPath = backupPath.replace(/'/g, "''");
      client.connection.exec(`VACUUM INTO '${escapedPath}'`);
    } else {
      client.connection.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      copyFileSync(client.path, backupPath);
    }
    verifyBackup(backupPath, payload);
    return backupPath;
  } catch (error) {
    rmSync(backupPath, { force: true });
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`No se pudo crear o verificar el respaldo .bak previo: ${detail}`);
  }
}

function rowsInTable(client: PosDbClient, table: string): number {
  if (!tableExists(client, table)) return 0;
  const row = client.connection
    .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count?: number } | undefined;
  return Number(row?.count ?? 0);
}

type Precheck = {
  status: "already_completed" | "diverged" | "not_ready" | "ready";
  hashBefore: string;
};

function precheck(
  client: PosDbClient,
  payload: string,
  options: { force: boolean; log: (line: string) => void },
): Precheck {
  const hashBefore = sha256Hex(payload);
  const completedAt = readJsonSetting(client, "migration.v2_completed_at");
  const migratedShaRaw = readJsonSetting(client, "migration.v2_payload_sha256");
  const migratedSha =
    typeof migratedShaRaw === "string" && /^[0-9a-f]{64}$/.test(migratedShaRaw)
      ? migratedShaRaw
      : null;

  if (typeof completedAt === "string" && completedAt.length > 0) {
    if (migratedSha && migratedSha === hashBefore) {
      return { status: "already_completed", hashBefore };
    }
    if (!options.force) {
      throw new Error(
        `Base divergente: el blob pos_state cambió después de migrar ` +
          `(hash_migrado=${migratedSha ?? "ausente"}, hash_actual=${hashBefore}). ` +
          "No se borró nada. Ejecuta de nuevo con --force para re-migrar con respaldo.",
      );
    }
    options.log(
      `[remigrate-v2] precheck status=diverged force=true hash_before=${hashBefore} hash_migrated=${migratedSha ?? "ausente"}`,
    );
    return { status: "diverged", hashBefore };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error(
      "El blob pos_state no es JSON válido; no se limpió nada. Restaura un respaldo antes de continuar.",
    );
  }
  const setupCompleted =
    typeof parsed === "object" &&
    parsed !== null &&
    "settings" in parsed &&
    typeof (parsed as { settings?: unknown }).settings === "object" &&
    (parsed as { settings?: { setupCompleted?: unknown } }).settings !== null
      ? (parsed as { settings: { setupCompleted?: unknown } }).settings.setupCompleted
      : undefined;
  if (setupCompleted === false) {
    if (!options.force) {
      throw new Error(
        "La base está en estado not_ready (instalación demo sin activar). " +
          "No se borró nada. Ejecuta de nuevo con --force para migrar explícitamente.",
      );
    }
    options.log(`[remigrate-v2] precheck status=not_ready force=true hash_before=${hashBefore}`);
    return { status: "not_ready", hashBefore };
  }
  options.log(`[remigrate-v2] precheck status=ready hash_before=${hashBefore}`);
  return { status: "ready", hashBefore };
}

export function remigrateV1ToV2(
  client: PosDbClient,
  options: RemigrateOptions = {},
): RemigrateResult {
  const log = options.log ?? ((line: string) => console.log(line));
  const force = options.force === true;

  // 1. Precheck de solo lectura antes de tocar la base.
  const payload = readLegacyPayload(client);
  if (payload === null) {
    throw new Error(
      "No existe el blob pos_state(id=1). No hay estado v1 que re-migrar; restaura un respaldo antes de continuar.",
    );
  }
  const check = precheck(client, payload, { force, log });
  if (check.status === "already_completed") {
    log(
      `[remigrate-v2] precheck status=already_completed hash_before=${check.hashBefore} hash_after=${check.hashBefore}`,
    );
    log("[remigrate-v2] no-op: la base ya está migrada con el mismo hash; no se tocó nada.");
    return {
      status: "noop",
      cleanedRows: {},
      migration: { status: "already_completed" },
      hashBefore: check.hashBefore,
      hashAfter: check.hashBefore,
    };
  }

  // 2. Respaldo .bak verificado antes de borrar tablas.
  const timestamp = new Date().toISOString();
  const backupPath = createRemigrateBackup(client, payload, timestamp);
  log(`[remigrate-v2] backup path=${backupPath} hash=${check.hashBefore}`);

  // 3. Limpieza de tablas v2 y marcadores de migración.
  const cleanedRows: Record<string, number> = {};
  client.withTransaction(tx => {
    for (const table of DOMAIN_TABLES_IN_DELETE_ORDER) {
      if (!tableExists(client, table)) continue;
      const result = tx.connection.prepare(`DELETE FROM ${table}`).run();
      const removed = Number(result.changes);
      cleanedRows[table] = removed;
      log(`[remigrate-v2] cleanup table=${table} rows_removed=${removed}`);
    }
    if (tableExists(client, "audit_log")) {
      const result = tx.connection
        .prepare("DELETE FROM audit_log WHERE module IN ('legacy', 'migration')")
        .run();
      cleanedRows.audit_log = Number(result.changes);
      log(`[remigrate-v2] cleanup table=audit_log rows_removed=${Number(result.changes)}`);
    }
    for (const table of ["event_outbox", "kds_acks", "processed_commands"] as const) {
      if (!tableExists(client, table)) continue;
      const result = tx.connection.prepare(`DELETE FROM ${table}`).run();
      cleanedRows[table] = Number(result.changes);
      log(`[remigrate-v2] cleanup table=${table} rows_removed=${Number(result.changes)}`);
    }
    if (tableExists(client, "settings")) {
      const result = tx.connection
        .prepare(
          "DELETE FROM settings WHERE key IN ('migration.v2_completed_at', 'migration.v2_payload_sha256')",
        )
        .run();
      cleanedRows.settings = Number(result.changes);
      log(`[remigrate-v2] cleanup table=settings rows_removed=${Number(result.changes)}`);
    }
  });

  // 4. Re-ejecutar la migración completa (con su propio respaldo previo).
  const migration = migrateV1ToV2(client, {
    forceNotReady: check.status === "not_ready" && force,
  });
  if (migration.status !== "migrated") {
    throw new Error(
      `La re-migración no se completó (status=${migration.status}). Revisa el blob y el log del servidor.`,
    );
  }

  // 5. Trazabilidad de filas resultantes y hash final.
  for (const table of [...DOMAIN_TABLES_IN_DELETE_ORDER].reverse()) {
    log(`[remigrate-v2] populate table=${table} rows=${rowsInTable(client, table)}`);
  }
  const currentPayload = readLegacyPayload(client) ?? payload;
  const hashAfter = sha256Hex(currentPayload);
  log(
    `[remigrate-v2] done status=migrated hash_before=${check.hashBefore} hash_after=${hashAfter} backup=${backupPath}`,
  );
  return {
    status: "remigrated",
    cleanedRows,
    migration,
    backupPath,
    hashBefore: check.hashBefore,
    hashAfter,
  };
}
