/**
 * Esquema de la tabla de plataforma `processed_commands` (`RT-05`, `RN-DAT-04`,
 * `docs/esquema-v2.md` §1.8).
 *
 * Es la bitácora de idempotencia: cada `commandId` con efecto financiero, de
 * stock o configuración crítica se registra en la misma transacción de su
 * efecto y guarda el resultado serializado para devolverlo ante un replay.
 */

export const PROCESSED_COMMANDS_TABLE = "processed_commands";

export const PROCESSED_COMMANDS_DDL = `
CREATE TABLE IF NOT EXISTS processed_commands (
  command_id   TEXT PRIMARY KEY,
  module       TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
)`;

export const PROCESSED_COMMANDS_COLUMNS = [
  "command_id",
  "module",
  "result_json",
  "created_at",
] as const;
