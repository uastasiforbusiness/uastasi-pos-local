/**
 * Protocolo de cutover v1→v2 (`docs/esquema-v2.md` §3, F2-12).
 *
 * Se ejecuta con el servidor DETENIDO cuando `migrateV1ToV2` detecta divergencia:
 * el blob `pos_state` cambió después de migrar y las tablas v2 quedaron congeladas.
 *
 * Pasos:
 * 1. Exige que exista el blob `pos_state(id=1)` (si no, no hay nada que migrar).
 * 2. Limpia las tablas de dominio v2 en orden seguro por FKs (hijos primero).
 * 3. Borra `migration.v2_completed_at` y `migration.v2_payload_sha256`.
 * 4. Re-ejecuta `migrateV1ToV2`, que crea y verifica su propio respaldo previo,
 *    valida totales/stock aditivo/pagos y vuelve a marcar la migración.
 */

import type { PosDbClient } from "../client";
import { migrateV1ToV2, type MigrationResult } from "./v2Migration";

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

export type RemigrateResult = {
  cleanedRows: Record<string, number>;
  migration: MigrationResult;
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

export function remigrateV1ToV2(client: PosDbClient): RemigrateResult {
  const payload = readLegacyPayload(client);
  if (payload === null) {
    throw new Error(
      "No existe el blob pos_state(id=1). No hay estado v1 que re-migrar; restaura un respaldo antes de continuar.",
    );
  }

  const cleanedRows: Record<string, number> = {};
  client.withTransaction(tx => {
    for (const table of DOMAIN_TABLES_IN_DELETE_ORDER) {
      if (!tableExists(client, table)) continue;
      const result = tx.connection.prepare(`DELETE FROM ${table}`).run();
      cleanedRows[table] = Number(result.changes);
    }
    if (tableExists(client, "audit_log")) {
      tx.connection
        .prepare("DELETE FROM audit_log WHERE module IN ('legacy', 'migration')")
        .run();
    }
    if (tableExists(client, "event_outbox")) tx.connection.prepare("DELETE FROM event_outbox").run();
    if (tableExists(client, "kds_acks")) tx.connection.prepare("DELETE FROM kds_acks").run();
    if (tableExists(client, "processed_commands")) {
      tx.connection.prepare("DELETE FROM processed_commands").run();
    }
    if (tableExists(client, "settings")) {
      tx.connection
        .prepare(
          "DELETE FROM settings WHERE key IN ('migration.v2_completed_at', 'migration.v2_payload_sha256')",
        )
        .run();
    }
  });

  const migration = migrateV1ToV2(client);
  if (migration.status !== "migrated") {
    throw new Error(
      `La re-migración no se completó (status=${migration.status}). Revisa el blob y el log del servidor.`,
    );
  }
  return { cleanedRows, migration };
}
