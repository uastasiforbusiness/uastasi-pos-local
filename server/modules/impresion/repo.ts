/**
 * Repositorio privado de `print_jobs` (módulo Impresión, `RT-11`).
 *
 * Usa la misma conexión SQLite síncrona (`node:sqlite` `DatabaseSync`) que le
 * entrega el llamador. Al compartir conexión, `enqueue` participa de la
 * transacción abierta por Comandas/Ventas (`RN-IMP-02`).
 */

import { randomUUID } from "node:crypto";
import { PRINT_JOBS_DDL, PRINT_JOBS_INDEXES } from "./schema";
import type { DocumentType, JobStatus, PrintJob, PrintJobPayload } from "./types";

export type SqliteRunResult = { changes: number | bigint; lastInsertRowid: number | bigint };
export type SqliteStatement = {
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => SqliteRunResult;
};
export type SqliteDb = { exec: (sql: string) => void; prepare: (sql: string) => SqliteStatement };
export type Clock = () => Date;

type PrintJobRow = {
  id: string;
  printer_id: string;
  document_type: DocumentType;
  document_id: string;
  payload_json: string;
  status: JobStatus;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  command_id: string;
  created_at: string;
  updated_at: string;
};

export type EnqueueJobRecord = {
  printerId: string;
  documentType: DocumentType;
  documentId: string;
  payload: PrintJobPayload;
  commandId: string;
};

export type ClaimResult = PrintJob;

function iso(date: Date): string {
  return date.toISOString();
}

function parsePayload(raw: string): PrintJobPayload {
  const parsed = JSON.parse(raw) as Partial<PrintJobPayload>;
  return {
    bytesBase64: parsed.bytesBase64 ?? "",
    textPreview: parsed.textPreview ?? "",
    meta: parsed.meta,
  };
}

function mapRow(row: PrintJobRow): PrintJob {
  return {
    id: row.id,
    printerId: row.printer_id,
    documentType: row.document_type,
    documentId: row.document_id,
    payload: parsePayload(row.payload_json),
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    commandId: row.command_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PrintJobsRepo {
  constructor(
    private readonly db: SqliteDb,
    private readonly clock: Clock = () => new Date(),
  ) {}

  ensureSchema(): void {
    this.db.exec(PRINT_JOBS_DDL);
    for (const index of PRINT_JOBS_INDEXES) this.db.exec(index);
  }

  getById(id: string): PrintJob | null {
    const row = this.db.prepare(`SELECT * FROM print_jobs WHERE id = ?`).get(id) as PrintJobRow | undefined;
    return row ? mapRow(row) : null;
  }

  findByKey(commandId: string, printerId: string, documentType: DocumentType): PrintJob | null {
    const row = this.db
      .prepare(`SELECT * FROM print_jobs WHERE command_id = ? AND printer_id = ? AND document_type = ?`)
      .get(commandId, printerId, documentType) as PrintJobRow | undefined;
    return row ? mapRow(row) : null;
  }

  /**
   * Idempotente por `(command_id, printer_id, document_type)` (`RN-IMP-02`):
   * un replay devuelve el id existente sin duplicar efectos.
   */
  enqueue(record: EnqueueJobRecord, nowIso = iso(this.clock())): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO print_jobs (id, printer_id, document_type, document_id, payload_json, status, attempts, next_attempt_at, last_error, command_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', 0, NULL, NULL, ?, ?, ?)
         ON CONFLICT(command_id, printer_id, document_type) DO NOTHING`,
      )
      .run(
        id,
        record.printerId,
        record.documentType,
        record.documentId,
        JSON.stringify(record.payload),
        record.commandId,
        nowIso,
        nowIso,
      );
    const row = this.db
      .prepare(`SELECT id FROM print_jobs WHERE command_id = ? AND printer_id = ? AND document_type = ?`)
      .get(record.commandId, record.printerId, record.documentType) as { id: string };
    return row.id;
  }

  /** Toma el job más antiguo vencido de las impresoras dadas y lo marca `printing`. */
  claimNextDue(printerIds: string[], nowIso: string): ClaimResult | null {
    if (printerIds.length === 0) return null;
    const placeholders = printerIds.map(() => "?").join(",");
    const candidate = this.db
      .prepare(
        `SELECT id FROM print_jobs
         WHERE printer_id IN (${placeholders})
           AND status IN ('queued', 'retry')
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY created_at ASC, id ASC
         LIMIT 1`,
      )
      .get(...printerIds, nowIso) as { id: string } | undefined;
    if (!candidate) return null;

    const result = this.db
      .prepare(
        `UPDATE print_jobs
         SET status = 'printing', attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND status IN ('queued', 'retry')`,
      )
      .run(nowIso, candidate.id);
    if (Number(result.changes) === 0) return this.claimNextDue(printerIds, nowIso);
    return this.getById(candidate.id);
  }

  markDone(id: string, nowIso = iso(this.clock())): void {
    this.db
      .prepare(
        `UPDATE print_jobs SET status = 'done', last_error = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(nowIso, id);
  }

  markRetry(id: string, nextAttemptAt: string, error: string, nowIso = iso(this.clock())): void {
    this.db
      .prepare(
        `UPDATE print_jobs SET status = 'retry', next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(nextAttemptAt, error, nowIso, id);
  }

  markDeadLetter(id: string, error: string, nowIso = iso(this.clock())): void {
    this.db
      .prepare(
        `UPDATE print_jobs SET status = 'dead_letter', next_attempt_at = NULL, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(error, nowIso, id);
  }

  markFailed(id: string, error: string, nowIso = iso(this.clock())): void {
    this.db
      .prepare(`UPDATE print_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
      .run(error, nowIso, id);
  }

  /**
   * Jobs `printing` huérfanos de un proceso anterior → `retry` con `attempts`
   * incrementado (`docs/modulo-impresion.md` §3.1).
   */
  recoverOrphaned(nowIso = iso(this.clock())): number {
    const result = this.db
      .prepare(
        `UPDATE print_jobs
         SET status = 'retry', attempts = attempts + 1, next_attempt_at = ?,
             last_error = COALESCE(last_error, 'Recuperado tras reinicio'), updated_at = ?
         WHERE status = 'printing'`,
      )
      .run(nowIso, nowIso);
    return Number(result.changes);
  }

  listByStatus(status: JobStatus): PrintJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM print_jobs WHERE status = ? ORDER BY created_at ASC, id ASC`)
      .all(status) as PrintJobRow[];
    return rows.map(mapRow);
  }

  listByPrinter(printerId: string): PrintJob[] {
    const rows = this.db
      .prepare(`SELECT * FROM print_jobs WHERE printer_id = ? ORDER BY created_at ASC, id ASC`)
      .all(printerId) as PrintJobRow[];
    return rows.map(mapRow);
  }

  /** Próximo `next_attempt_at` pendiente (para el temporizador del worker). */
  nextRetryAt(): string | null {
    const row = this.db
      .prepare(`SELECT MIN(next_attempt_at) AS next FROM print_jobs WHERE status = 'retry'`)
      .get() as { next: string | null } | undefined;
    return row?.next ?? null;
  }
}
