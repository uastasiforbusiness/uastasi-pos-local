/**
 * Runner mínimo del esquema núcleo v2 para los tickets F0-05/F0-07.
 *
 * Compone el DDL que cada dueño expone por su API pública (`RT-11`, `RT-12`):
 * Configuración (`settings`, `business_profile`, `feature_flags`, `printers`,
 * `printer_routes`), Auditoría
 * (`audit_log`) y la idempotencia de plataforma (`processed_commands`).
 * Las sentencias usan `IF NOT EXISTS`, por lo que es idempotente.
 */

import type { SqliteDb } from "../sqlite";
import { ensureProcessedCommandsSchema } from "../../middlewares/idempotency";
import { ensureAuditSchema } from "../../modules/auditoria/service";
import { ensureConfigurationSchema } from "../../modules/configuracion/service";

export function applyCoreSchema(db: SqliteDb): void {
  ensureConfigurationSchema(db);
  ensureAuditSchema(db);
  ensureProcessedCommandsSchema(db);
}
