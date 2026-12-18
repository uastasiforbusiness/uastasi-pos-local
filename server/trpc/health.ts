/**
 * Estado de salud real del proceso (F2-10 / F3-04, `system.health` y `network.health`).
 *
 * - DB ping con latencia (`SELECT 1`).
 * - Profundidad de la cola de impresión por estado (`print_jobs` vía runtime).
 * - Antigüedad del último respaldo local/automático y de la copia externa
 *   (servicio Respaldos); >24 h o fallo externo se reportan como advertencia.
 * - Última migración v2 completada (`settings.migration.v2_completed_at`).
 * - Conteo de sockets conectados (gateway Tiempo Real).
 * - Bandera de divergencia de migración v1→v2.
 */

import type { PosDbClient } from "../db/client";
import { getMigrationHealth, type MigrationHealth } from "../db/migrations/v2Migration";
import { getSetting } from "../modules/configuracion/service";
import {
  getBackupHealth,
  type BackupHealthReport,
} from "../modules/respaldos/service";
import { getConnectedSocketCount } from "../modules/tiempo-real/service";
import { getPrintRuntime } from "./printRuntime";

export type DbHealth = {
  ok: boolean;
  latencyMs: number;
  error?: string;
};

export type PrintQueueHealth = {
  depth: number;
  queued: number;
  printing: number;
  retry: number;
  failed: number;
  deadLetter: number;
  done: number;
};

export type BackupHealth = BackupHealthReport;

export type HealthWarning = {
  code: string;
  message: string;
  severity: "warning";
};

export type MigrationHealthReport = MigrationHealth & {
  /** `settings.migration.v2_completed_at` (última migración v2 completada). */
  completedAt: string | null;
};

export type SystemHealth = {
  ok: boolean;
  timestamp: string;
  db: DbHealth;
  printQueue: PrintQueueHealth;
  backups: BackupHealth;
  sockets: { connected: number };
  migration: MigrationHealthReport;
  warnings: HealthWarning[];
};

function dbHealth(client: PosDbClient): DbHealth {
  const startedAt = performance.now();
  try {
    const row = client.connection.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
    const ok = Number(row?.ok) === 1;
    const latencyMs = Math.max(0, Math.round((performance.now() - startedAt) * 1000) / 1000);
    return ok ? { ok: true, latencyMs } : { ok: false, latencyMs, error: "SELECT 1 no devolvió 1." };
  } catch (error) {
    const latencyMs = Math.max(0, Math.round((performance.now() - startedAt) * 1000) / 1000);
    return {
      ok: false,
      latencyMs,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function printQueueHealth(client: PosDbClient): PrintQueueHealth {
  const counts: PrintQueueHealth = {
    depth: 0,
    queued: 0,
    printing: 0,
    retry: 0,
    failed: 0,
    deadLetter: 0,
    done: 0,
  };
  try {
    const jobs = getPrintRuntime(client).listJobs();
    for (const job of jobs) {
      switch (job.status) {
        case "queued":
          counts.queued += 1;
          break;
        case "printing":
          counts.printing += 1;
          break;
        case "retry":
          counts.retry += 1;
          break;
        case "failed":
          counts.failed += 1;
          break;
        case "dead_letter":
          counts.deadLetter += 1;
          break;
        case "done":
          counts.done += 1;
          break;
      }
    }
    counts.depth =
      counts.queued + counts.printing + counts.retry + counts.failed + counts.deadLetter;
  } catch {
    // Una cola ilegible no debe tumbar el healthcheck; queda en cero.
  }
  return counts;
}

function migrationCompletedAt(client: PosDbClient): string | null {
  try {
    const value = getSetting(client.connection, "migration.v2_completed_at")?.value;
    return typeof value === "string" && value.trim() ? value : null;
  } catch {
    return null;
  }
}

function buildWarnings(
  backups: BackupHealth,
  printQueue: PrintQueueHealth,
): HealthWarning[] {
  const warnings: HealthWarning[] = [];
  if (backups.stale) {
    warnings.push({
      code: "BACKUP_STALE",
      message: backups.lastBackupAt
        ? "El último respaldo local tiene más de 24 h."
        : "No hay respaldos locales registrados.",
      severity: "warning",
    });
  }
  if (!backups.external.configured) {
    warnings.push({
      code: "BACKUP_EXTERNAL_NOT_CONFIGURED",
      message: "No hay destino externo configurado para la copia diaria.",
      severity: "warning",
    });
  } else {
    if (backups.external.lastError) {
      warnings.push({
        code: "BACKUP_EXTERNAL_FAILED",
        message: `La última copia externa falló: ${backups.external.lastError}`,
        severity: "warning",
      });
    }
    if (backups.external.stale) {
      warnings.push({
        code: "BACKUP_EXTERNAL_STALE",
        message: backups.external.lastBackupAt
          ? "La última copia externa tiene más de 24 h."
          : "No hay copia externa registrada en el destino configurado.",
        severity: "warning",
      });
    }
  }
  if (printQueue.deadLetter > 0) {
    warnings.push({
      code: "PRINT_QUEUE_DEAD_LETTER",
      message: `La cola de impresión tiene ${printQueue.deadLetter} trabajo(s) en dead_letter.`,
      severity: "warning",
    });
  }
  return warnings;
}

export function collectSystemHealth(client: PosDbClient): SystemHealth {
  const nowMs = Date.now();
  const db = dbHealth(client);
  const baseMigration = getMigrationHealth();
  const migration: MigrationHealthReport = {
    ...baseMigration,
    completedAt: migrationCompletedAt(client),
  };
  const printQueue = printQueueHealth(client);
  const backups = getBackupHealth(client, nowMs);
  return {
    ok: db.ok && !migration.diverged,
    timestamp: new Date(nowMs).toISOString(),
    db,
    printQueue,
    backups,
    sockets: { connected: getConnectedSocketCount() },
    migration,
    warnings: buildWarnings(backups, printQueue),
  };
}
