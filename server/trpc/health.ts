/**
 * Estado de salud real del proceso (F2-10, `system.health` y `network.health`).
 *
 * - DB ping con latencia (`SELECT 1`).
 * - Profundidad de la cola de impresión por estado (`print_jobs` vía runtime).
 * - Antigüedad del último respaldo (`backups/` vía servicio Respaldos).
 * - Conteo de sockets conectados (gateway Tiempo Real).
 * - Bandera de divergencia de migración v1→v2.
 */

import type { PosDbClient } from "../db/client";
import { getMigrationHealth, type MigrationHealth } from "../db/migrations/v2Migration";
import { listBackups } from "../modules/respaldos/service";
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

export type BackupHealth = {
  count: number;
  lastBackupAt: string | null;
  ageMinutes: number | null;
  stale: boolean;
};

export type SystemHealth = {
  ok: boolean;
  timestamp: string;
  db: DbHealth;
  printQueue: PrintQueueHealth;
  backups: BackupHealth;
  sockets: { connected: number };
  migration: MigrationHealth;
};

const BACKUP_STALE_MINUTES = 24 * 60;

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

function backupHealth(client: PosDbClient, nowMs: number): BackupHealth {
  try {
    const backups = listBackups(client);
    const lastBackupAt = backups[0]?.createdAt ?? null;
    const lastMs = lastBackupAt ? Date.parse(lastBackupAt) : Number.NaN;
    const ageMinutes = Number.isNaN(lastMs)
      ? null
      : Math.max(0, Math.round(((nowMs - lastMs) / 60_000) * 100) / 100);
    return {
      count: backups.length,
      lastBackupAt,
      ageMinutes,
      stale: ageMinutes === null || ageMinutes > BACKUP_STALE_MINUTES,
    };
  } catch {
    return { count: 0, lastBackupAt: null, ageMinutes: null, stale: true };
  }
}

export function collectSystemHealth(client: PosDbClient): SystemHealth {
  const nowMs = Date.now();
  const db = dbHealth(client);
  const migration = getMigrationHealth();
  return {
    ok: db.ok && !migration.diverged,
    timestamp: new Date(nowMs).toISOString(),
    db,
    printQueue: printQueueHealth(client),
    backups: backupHealth(client, nowMs),
    sockets: { connected: getConnectedSocketCount() },
    migration,
  };
}
