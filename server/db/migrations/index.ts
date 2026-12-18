/**
 * Runner del esquema núcleo v2 (`F2-01`).
 *
 * Compone el DDL que cada dueño expone por su API pública (`RT-11`, `RT-12`):
 * Configuración (`settings`, `business_profile`, `feature_flags`, `printers`,
 * `printer_routes`), Auditoría (`audit_log`), idempotencia de plataforma
 * (`processed_commands`), Impresión (`print_jobs`) y el resto de tablas v2
 * (`server/db/schema.ts`). Las sentencias usan `IF NOT EXISTS`, por lo que el
 * runner es idempotente y puede ejecutarse en cada arranque.
 */

import type { SqliteDb } from "../sqlite";
import { ensureProcessedCommandsSchema } from "../../middlewares/idempotency";
import { ensureAuditSchema } from "../../modules/auditoria/service";
import { ensureConfigurationSchema } from "../../modules/configuracion/service";
import { ensurePrintJobsSchema } from "../../modules/impresion/service";
import { applyV2Schema } from "../schema";

export function applyCoreSchema(db: SqliteDb): void {
  ensureConfigurationSchema(db);
  ensureAuditSchema(db);
  ensureProcessedCommandsSchema(db);
  ensurePrintJobsSchema(db);
  applyV2Schema(db);
}
