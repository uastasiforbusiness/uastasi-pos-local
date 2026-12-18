/**
 * Idempotencia de comandos (`RT-05`, `RN-DAT-04`, F0-05).
 *
 * Todo comando con efecto financiero, de stock o de configuración crítica
 * porta un `commandId` UUID. La primera ejecución reserva el id en
 * `processed_commands` dentro de la misma transacción de su efecto y guarda el
 * resultado; un replay devuelve el resultado previo sin volver a ejecutar el
 * handler.
 *
 * El resultado guardado incluye además el hash canónico del payload del
 * comando. Si un `commandId` se reutiliza con un payload distinto se rechaza
 * con `CONFLICT` (409-like) y se audita el intento, sin re-ejecutar nada.
 */

import { createHash } from "node:crypto";
import type { PosDbClient, PosTransaction } from "../db/client";
import { PROCESSED_COMMANDS_DDL } from "../db/schema";
import type { SqliteDb } from "../db/sqlite";
import { createAuditService } from "../modules/auditoria/service";

export type ProcessedCommandRow = {
  command_id: string;
  module: string;
  result_json: string;
  created_at: string;
};

export type IdempotentCommand = {
  commandId: string;
  module: string;
  /** Payload lógico del comando; se hashea para detectar reutilización con otro cuerpo. */
  payload?: unknown;
  /** Contexto opcional de auditoría para conflictos de idempotencia. */
  actorId?: string;
  actorName?: string;
  deviceId?: string | null;
  ip?: string | null;
  entity?: string;
  entityId?: string;
};

export type IdempotentResult<T> = {
  result: T;
  /** `true` cuando el comando ya se había ejecutado y se devolvió su resultado. */
  replayed: boolean;
};

type StoredEnvelope = {
  __uastasiIdempotency: 1;
  payloadHash: string | null;
  result: unknown;
};

export class IdempotencyConflictError extends Error {
  readonly code = "CONFLICT" as const;

  constructor(
    readonly commandId: string,
    readonly previousPayloadHash: string | null,
    readonly receivedPayloadHash: string | null,
  ) {
    super(
      `CONFLICT: el commandId "${commandId}" ya se utilizó con un payload distinto ` +
        `(hash_previo=${previousPayloadHash ?? "sin_payload"}, ` +
        `hash_recibido=${receivedPayloadHash ?? "sin_payload"}). No se re-ejecutó el comando.`,
    );
    this.name = "IdempotencyConflictError";
  }
}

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

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter(key => record[key] !== undefined)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

/** Hash SHA-256 determinista del payload lógico (insensible al orden de llaves). */
export function hashCommandPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

function payloadHashOf(command: IdempotentCommand): string | null {
  return command.payload === undefined ? null : hashCommandPayload(command.payload);
}

function isStoredEnvelope(value: unknown): value is StoredEnvelope {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { __uastasiIdempotency?: unknown }).__uastasiIdempotency === 1 &&
    "result" in value
  );
}

function parseRawResult(row: ProcessedCommandRow): unknown {
  try {
    return JSON.parse(row.result_json) as unknown;
  } catch {
    return null;
  }
}

/** Extrae el resultado de un comando, aceptando filas legacy sin sobre. */
export function parseProcessedCommandResult<T>(row: Pick<ProcessedCommandRow, "result_json">): T {
  const parsed = parseRawResult(row as ProcessedCommandRow);
  if (isStoredEnvelope(parsed)) return parsed.result as T;
  return parsed as T;
}

function parseResult<T>(row: ProcessedCommandRow): T {
  return parseProcessedCommandResult<T>(row);
}

function serializeEnvelope(payloadHash: string | null, result: unknown): string {
  const envelope: StoredEnvelope = {
    __uastasiIdempotency: 1,
    payloadHash,
    result: result ?? null,
  };
  return JSON.stringify(envelope);
}

function storedPayloadHash(row: ProcessedCommandRow): {
  hasEnvelope: boolean;
  payloadHash: string | null;
} {
  const parsed = parseRawResult(row);
  if (isStoredEnvelope(parsed)) {
    return {
      hasEnvelope: true,
      payloadHash: typeof parsed.payloadHash === "string" ? parsed.payloadHash : null,
    };
  }
  return { hasEnvelope: false, payloadHash: null };
}

function conflictFor(
  command: IdempotentCommand,
  row: ProcessedCommandRow,
): IdempotencyConflictError | null {
  const stored = storedPayloadHash(row);
  // Filas legacy anteriores al hash de payload: replay compatible sin comparar.
  if (!stored.hasEnvelope) return null;
  const received = payloadHashOf(command);
  if (received === stored.payloadHash) return null;
  return new IdempotencyConflictError(command.commandId, stored.payloadHash, received);
}

function auditConflict(db: SqliteDb, command: IdempotentCommand, error: IdempotencyConflictError): void {
  try {
    createAuditService(db, {
      actorId: command.actorId ?? "system",
      actorName: command.actorName ?? "Idempotencia",
      deviceId: command.deviceId ?? null,
      ip: command.ip ?? null,
    }).record({
      module: command.module,
      entity: command.entity ?? "processed_commands",
      entityId: command.entityId ?? command.commandId,
      action: "idempotency_conflict",
      detail:
        `commandId reutilizado con payload distinto: ` +
        `hash_previo=${error.previousPayloadHash ?? "sin_payload"}, ` +
        `hash_recibido=${error.receivedPayloadHash ?? "sin_payload"}. ` +
        "No se re-ejecutó el comando.",
      previousValue: { payloadHash: error.previousPayloadHash },
      newValue: { payloadHash: error.receivedPayloadHash },
      reason: "COMMAND_ID_REUSED_WITH_DIFFERENT_PAYLOAD",
      commandId: command.commandId,
    });
  } catch {
    // La auditoría no debe enmascarar el conflicto de idempotencia.
  }
}

/**
 * Busca un comando ya procesado. Devuelve `null` si no existe; si existe con
 * el mismo payload devuelve el resultado previo; si el payload difiere audita
 * y lanza `IdempotencyConflictError` (`CONFLICT`).
 */
export function replayProcessedCommand<T>(
  db: SqliteDb,
  command: IdempotentCommand,
): IdempotentResult<T> | null {
  const existing = findProcessedCommand(db, command.commandId);
  if (!existing) return null;
  const conflict = conflictFor(command, existing);
  if (conflict) {
    auditConflict(db, command, conflict);
    throw conflict;
  }
  return { result: parseResult<T>(existing), replayed: true };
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
  const payloadHash = payloadHashOf(command);
  const existing = findProcessedCommand(tx.connection, command.commandId);
  if (existing) {
    const conflict = conflictFor(command, existing);
    if (conflict) {
      auditConflict(tx.connection, command, conflict);
      throw conflict;
    }
    return { result: parseResult<T>(existing), replayed: true };
  }

  try {
    tx.connection
      .prepare(
        "INSERT INTO processed_commands (command_id, module, result_json, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(command.commandId, command.module, serializeEnvelope(payloadHash, null), new Date().toISOString());
  } catch (error) {
    if (isUniqueCommandViolation(error)) {
      const raced = findProcessedCommand(tx.connection, command.commandId);
      if (raced) {
        const conflict = conflictFor(command, raced);
        if (conflict) {
          auditConflict(tx.connection, command, conflict);
          throw conflict;
        }
        return { result: parseResult<T>(raced), replayed: true };
      }
    }
    throw error;
  }

  const result = handler();
  tx.connection
    .prepare("UPDATE processed_commands SET result_json = ? WHERE command_id = ?")
    .run(serializeEnvelope(payloadHash, result), command.commandId);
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
  const replay = replayProcessedCommand<T>(client.connection, command);
  if (replay) return replay;

  try {
    return client.withTransaction(tx =>
      runIdempotentInTransaction(tx, command, () => handler(tx)),
    );
  } catch (error) {
    if (error instanceof IdempotencyConflictError) {
      // La transacción ya hizo rollback: la auditoría del conflicto debe persistir.
      auditConflict(client.connection, command, error);
    }
    throw error;
  }
}
