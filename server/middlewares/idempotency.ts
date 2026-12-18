/**
 * Idempotencia de comandos (`RT-05`, `RN-DAT-04`, F0-05).
 *
 * Todo comando con efecto financiero, de stock o de configuración crítica
 * porta un `commandId` UUID. La primera ejecución reserva el id en
 * `processed_commands` dentro de la misma transacción de su efecto y guarda el
 * resultado; un replay devuelve el resultado previo sin volver a ejecutar el
 * handler.
 */

import type { PosDbClient, PosTransaction } from "../db/client";
import { PROCESSED_COMMANDS_DDL } from "../db/schema";
import type { SqliteDb } from "../db/sqlite";

export type ProcessedCommandRow = {
  command_id: string;
  module: string;
  result_json: string;
  created_at: string;
};

export type IdempotentCommand = {
  commandId: string;
  module: string;
};

export type IdempotentResult<T> = {
  result: T;
  /** `true` cuando el comando ya se había ejecutado y se devolvió su resultado. */
  replayed: boolean;
};

const RESULT_PLACEHOLDER = "null";

export function ensureProcessedCommandsSchema(db: SqliteDb): void {
  db.exec(PROCESSED_COMMANDS_DDL);
}

export function findProcessedCommand(
  db: SqliteDb,
  commandId: string,
): ProcessedCommandRow | undefined {
  return db
    .prepare(
      "SELECT command_id, module, result_json, created_at FROM processed_commands WHERE command_id = ?",
    )
    .get(commandId) as ProcessedCommandRow | undefined;
}

function isUniqueCommandViolation(error: unknown): boolean {
  return (
    error instanceof Error &&
    /UNIQUE constraint failed: processed_commands\.command_id/i.test(error.message)
  );
}

function parseResult<T>(row: ProcessedCommandRow): T {
  return JSON.parse(row.result_json) as T;
}

/**
 * Ejecuta un comando idempotente dentro de una transacción ya abierta.
 *
 * El llamador es responsable del `COMMIT`/`ROLLBACK`; si el handler lanza, la
 * reserva del `commandId` se revierte junto con el resto de la transacción.
 */
export function runIdempotentInTransaction<T>(
  tx: PosTransaction,
  command: IdempotentCommand,
  handler: () => T,
): IdempotentResult<T> {
  const existing = findProcessedCommand(tx.connection, command.commandId);
  if (existing) return { result: parseResult<T>(existing), replayed: true };

  try {
    tx.connection
      .prepare(
        "INSERT INTO processed_commands (command_id, module, result_json, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(command.commandId, command.module, RESULT_PLACEHOLDER, new Date().toISOString());
  } catch (error) {
    if (isUniqueCommandViolation(error)) {
      const raced = findProcessedCommand(tx.connection, command.commandId);
      if (raced) return { result: parseResult<T>(raced), replayed: true };
    }
    throw error;
  }

  const result = handler();
  tx.connection
    .prepare("UPDATE processed_commands SET result_json = ? WHERE command_id = ?")
    .run(JSON.stringify(result ?? null), command.commandId);
  return { result, replayed: false };
}

/**
 * Ejecuta un comando idempotente abriendo su propia transacción `BEGIN
 * IMMEDIATE`. Un replay no abre transacción ni vuelve a ejecutar el handler.
 */
export function runIdempotentCommand<T>(
  client: PosDbClient,
  command: IdempotentCommand,
  handler: (tx: PosTransaction) => T,
): IdempotentResult<T> {
  ensureProcessedCommandsSchema(client.connection);
  const existing = findProcessedCommand(client.connection, command.commandId);
  if (existing) return { result: parseResult<T>(existing), replayed: true };

  return client.withTransaction(tx =>
    runIdempotentInTransaction(tx, command, () => handler(tx)),
  );
}
