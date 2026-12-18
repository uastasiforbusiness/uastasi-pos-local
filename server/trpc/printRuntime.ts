/**
 * Runtime de impresión para los adaptadores tRPC (F1-06).
 *
 * Compone las piezas públicas/internas del módulo Impresión sobre la conexión
 * SQLite compartida y mantiene el worker/health en memoria por base. Los
 * routers solo llaman a `service.ts` de Configuración e Impresión; este archivo
 * es el punto de composición, no un nuevo dueño de tabla.
 */

import net from "node:net";
import type { PosDbClient } from "../db/client";
import type { SqliteDb } from "../db/sqlite";
import { createAuditService, ensureAuditSchema } from "../modules/auditoria/service";
import {
  createSqlitePrinterRegistry,
  createPrintService,
  PrintError,
  type AuditWriter,
  type PrintService,
} from "../modules/impresion/service";
import { PrintEvents } from "../modules/impresion/events";
import { PrinterHealthMonitor } from "../modules/impresion/health";
import { PrintJobsRepo, type Clock } from "../modules/impresion/repo";
import { createTcpSocketFactory, type SocketFactory } from "../modules/impresion/tcp";
import {
  JOB_STATUSES,
  type JobStatus,
  type PrintJob,
  type PrinterConfig,
  type PrinterStatus,
} from "../modules/impresion/types";
import { PrintWorker } from "../modules/impresion/worker";

export type RuntimeActor = {
  id: string;
  name: string;
  deviceId?: string | null;
  ip?: string | null;
};

export type PrintRuntime = {
  db: SqliteDb;
  repo: PrintJobsRepo;
  health: PrinterHealthMonitor;
  worker: PrintWorker;
  serviceFor(actor: RuntimeActor): PrintService;
  listJobs(filter?: { status?: JobStatus; printerId?: string }): PrintJob[];
  getPrinter(printerId: string): PrinterConfig | undefined;
  probeTcp(ip: string, port: number, timeoutMs?: number): Promise<boolean>;
};

/** Inyectables de composición/pruebas; en producción se usan los defaults. */
export type PrintRuntimeOptions = {
  events?: PrintEvents;
  connect?: SocketFactory;
  clock?: Clock;
  backoffMs?: number[];
};

const runtimes = new WeakMap<SqliteDb, PrintRuntime>();

/** Comprueba TCP:9100 con timeout corto; no envía bytes de documento. */
export function probeTcpReachable(ip: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: ip, port });
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(reachable);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
    socket.setTimeout(timeoutMs);
  });
}

export function getPrintRuntime(
  client: PosDbClient,
  options: PrintRuntimeOptions = {},
): PrintRuntime {
  const db = client.connection;
  const cached = runtimes.get(db);
  if (cached) return cached;

  ensureAuditSchema(db);
  const repo = new PrintJobsRepo(
    db as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
    options.clock,
  );
  repo.ensureSchema();

  const printers = createSqlitePrinterRegistry(db);
  const events = options.events ?? new PrintEvents();
  const connect = options.connect ?? createTcpSocketFactory();
  const health = new PrinterHealthMonitor({ connect });
  const worker = new PrintWorker({
    repo,
    printers,
    events,
    connect,
    clock: options.clock,
    backoffMs: options.backoffMs,
  });

  const serviceFor = (actor: RuntimeActor): PrintService => {
    const audit: AuditWriter = {
      write(entry) {
        createAuditService(db, {
          actorId: entry.actorId,
          actorName: actor.name,
          deviceId: actor.deviceId,
          ip: actor.ip,
        }).record({
          module: entry.module,
          entity: "print_jobs",
          entityId: entry.entityId ?? null,
          action: entry.action,
          detail: entry.reason ?? null,
          newValue: entry.metadata ?? null,
          reason: entry.reason ?? null,
          commandId: entry.commandId,
        });
      },
    };
    return createPrintService({ repo, printers, events, worker, health, audit });
  };

  const listJobs: PrintRuntime["listJobs"] = (filter = {}) => {
    const collected = new Map<string, PrintJob>();
    if (filter.printerId) {
      for (const job of repo.listByPrinter(filter.printerId)) collected.set(job.id, job);
    } else if (filter.status) {
      for (const job of repo.listByStatus(filter.status)) collected.set(job.id, job);
    } else {
      for (const status of JOB_STATUSES) {
        for (const job of repo.listByStatus(status)) collected.set(job.id, job);
      }
    }
    let jobs = Array.from(collected.values());
    if (filter.status) jobs = jobs.filter((job) => job.status === filter.status);
    if (filter.printerId) jobs = jobs.filter((job) => job.printerId === filter.printerId);
    return jobs.sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
  };

  const runtime: PrintRuntime = {
    db,
    repo,
    health,
    worker,
    serviceFor,
    listJobs,
    getPrinter(printerId) {
      return printers.getPrinter(printerId);
    },
    probeTcp: probeTcpReachable,
  };
  runtimes.set(db, runtime);
  // En pruebas con SQLite en memoria no se arranca el temporizador del worker
  // (evita ticks después de cerrar la base); en runtime real sí procesa reintentos.
  if (client.path !== ":memory:") worker.start();
  return runtime;
}

export function disposePrintRuntime(client: PosDbClient): void {
  const runtime = runtimes.get(client.connection);
  if (!runtime) return;
  runtime.worker.stop();
  runtimes.delete(client.connection);
}

export function assertPrinterReachable(config: PrinterConfig, reachable: boolean): void {
  if (!reachable) {
    throw new PrintError(
      "PRINTER_OFFLINE",
      `La impresora ${config.name} (${config.ip}:${config.port}) no responde en TCP:9100.`,
    );
  }
}

export function statusOrThrow(service: PrintService, printerId: string): Promise<PrinterStatus> {
  return service.getStatus(printerId);
}
