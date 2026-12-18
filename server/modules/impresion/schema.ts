/**
 * Esquema propiedad del módulo Impresión: `print_jobs`.
 *
 * `printers` y `printer_routes` pertenecen a Configuración (`RT-11`); este
 * módulo solo las lee a través de `PrinterRegistry`. DDL normativo:
 * `docs/esquema-v2.md` §1.9.
 */

export const PRINT_JOBS_TABLE = "print_jobs";

export const PRINT_JOBS_DDL = `
CREATE TABLE IF NOT EXISTS print_jobs (
  id              TEXT PRIMARY KEY,
  printer_id      TEXT NOT NULL,
  document_type   TEXT NOT NULL CHECK (document_type IN ('order_delta', 'void_ticket', 'expo_ticket', 'sale_ticket', 'delivery_ticket', 'test_print')),
  document_id     TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'done', 'failed', 'retry', 'dead_letter')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error      TEXT,
  command_id      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (command_id, printer_id, document_type)
)`;

export const PRINT_JOBS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status)`,
  `CREATE INDEX IF NOT EXISTS idx_print_jobs_printer ON print_jobs(printer_id, status)`,
] as const;

/** Columnas en el orden del contrato de `docs/esquema-v2.md` §1.9. */
export const PRINT_JOBS_COLUMNS = [
  "id",
  "printer_id",
  "document_type",
  "document_id",
  "payload_json",
  "status",
  "attempts",
  "next_attempt_at",
  "last_error",
  "command_id",
  "created_at",
  "updated_at",
] as const;
