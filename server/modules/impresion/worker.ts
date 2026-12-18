/**
 * Worker de impresión serializado por IP (`docs/modulo-impresion.md` §3).
 *
 * - Un único socket TCP activo por IP de impresora: la cola se indexa por IP.
 * - Reintentos con backoff exponencial y paso a `dead_letter`.
 * - Fallback de un solo nivel a la impresora `is_default_fallback` con banner ⚠.
 * - Recuperación de jobs `printing` huérfanos al arrancar.
 */

import { encodeText } from "./escpos/codepage";
import type { Clock, PrintJobsRepo } from "./repo";
import type { PrintEvents } from "./events";
import type { SocketFactory } from "./tcp";
import type { PrintJob, PrinterConfig } from "./types";

export type PrinterRegistry = {
  getPrinter(id: string): PrinterConfig | undefined;
  listPrinters(): PrinterConfig[];
  updateLastSeen?(printerId: string, atIso: string): void;
};

export type JobOutcome = {
  jobId: string;
  status: "done" | "dead_letter" | "failed";
  error?: string;
};

export type PrintWorkerOptions = {
  repo: PrintJobsRepo;
  printers: PrinterRegistry;
  events: PrintEvents;
  connect: SocketFactory;
  clock?: Clock;
  /** Retrasos por intento ya incrementado: 5s, 15s, 60s, 300s. */
  backoffMs?: number[];
  maxAttempts?: number;
  connectTimeoutMs?: number;
  writeTimeoutMs?: number;
  retryTickMs?: number;
};

const DEFAULT_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_CONNECT_TIMEOUT_MS = 3_000;
const DEFAULT_WRITE_TIMEOUT_MS = 5_000;
const DEFAULT_RETRY_TICK_MS = 1_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export class PrintWorker {
  private readonly repo: PrintJobsRepo;
  private readonly printers: PrinterRegistry;
  private readonly events: PrintEvents;
  private readonly connect: SocketFactory;
  private readonly clock: Clock;
  private readonly backoffMs: number[];
  private readonly maxAttempts: number;
  private readonly connectTimeoutMs: number;
  private readonly writeTimeoutMs: number;
  private readonly retryTickMs: number;

  /** Cola por IP: la promesa encadenada garantiza un job a la vez. */
  private readonly queues = new Map<string, Promise<void>>();
  private readonly scheduled = new Set<string>();
  private readonly waiters = new Map<string, (outcome: JobOutcome) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: PrintWorkerOptions) {
    this.repo = options.repo;
    this.printers = options.printers;
    this.events = options.events;
    this.connect = options.connect;
    this.clock = options.clock ?? (() => new Date());
    this.backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.writeTimeoutMs = options.writeTimeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS;
    this.retryTickMs = options.retryTickMs ?? DEFAULT_RETRY_TICK_MS;
  }

  start(): void {
    this.repo.recoverOrphaned(this.nowIso());
    this.processPending();
    if (this.timer) return;
    this.timer = setInterval(() => this.processPending(), this.retryTickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Despierta al worker: agrupa impresoras activas por IP y encola su drenaje. */
  processPending(): void {
    const byIp = new Map<string, PrinterConfig[]>();
    for (const printer of this.printers.listPrinters()) {
      if (!printer.active) continue;
      const list = byIp.get(printer.ip) ?? [];
      list.push(printer);
      byIp.set(printer.ip, list);
    }
    for (const ip of Array.from(byIp.keys())) this.scheduleIp(ip);
  }

  /** Espera a que las colas en curso terminen (útil en pruebas y apagado). */
  async drain(): Promise<void> {
    while (this.queues.size > 0) {
      await Promise.all(Array.from(this.queues.values()));
    }
  }

  /**
   * Envía bytes crudos por la cola de una IP (pulso de cajón, prueba).
   * No crea `print_jobs`.
   */
  async sendRaw(printerId: string, bytes: Buffer): Promise<void> {
    const printer = this.printers.getPrinter(printerId);
    if (!printer) throw new Error("NOT_FOUND: impresora inexistente");
    await this.enqueue(printer.ip, async () => {
      const socket = await this.connect({
        host: printer.ip,
        port: printer.port,
        timeoutMs: this.connectTimeoutMs,
      });
      try {
        await withTimeout(socket.write(bytes), this.writeTimeoutMs, "Timeout de escritura ESC/POS");
        await withTimeout(socket.end(), this.writeTimeoutMs, "Timeout al cerrar socket");
      } catch (error) {
        socket.destroy();
        throw error;
      }
    });
  }

  /** Espera el desenlace de un job (para `testPrint`). */
  waitForJob(jobId: string, timeoutMs = 5_000): Promise<JobOutcome> {
    const current = this.repo.getById(jobId);
    if (current && (current.status === "done" || current.status === "dead_letter" || current.status === "failed")) {
      return Promise.resolve({
        jobId,
        status: current.status,
        error: current.lastError ?? undefined,
      });
    }
    return new Promise<JobOutcome>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(jobId);
        reject(new Error("PRINT_FAILED: timeout esperando el job"));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.set(jobId, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private scheduleIp(ip: string): void {
    if (this.scheduled.has(ip)) return;
    this.scheduled.add(ip);
    void this.enqueue(ip, async () => {
      try {
        await this.drainIp(ip);
      } finally {
        this.scheduled.delete(ip);
      }
    }).catch(() => undefined);
  }

  private enqueue(ip: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(ip) ?? Promise.resolve();
    const run = previous.then(task, task);
    let tracked: Promise<void>;
    tracked = run
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(ip) === tracked) this.queues.delete(ip);
      });
    this.queues.set(ip, tracked);
    return run;
  }

  private async drainIp(ip: string): Promise<void> {
    for (;;) {
      const printerIds = this.printers
        .listPrinters()
        .filter((printer) => printer.active && printer.ip === ip)
        .map((printer) => printer.id);
      if (printerIds.length === 0) return;

      const job = this.repo.claimNextDue(printerIds, this.nowIso());
      if (!job) return;
      await this.processJob(job);
    }
  }

  private async processJob(job: PrintJob): Promise<void> {
    const printer = this.printers.getPrinter(job.printerId);
    if (!printer || !printer.active) {
      const error = "Impresora inexistente o inactiva";
      this.repo.markDeadLetter(job.id, error, this.nowIso());
      this.events.jobUpdated({ jobId: job.id, printerId: job.printerId, status: "dead_letter", error, commandId: job.commandId });
      this.resolveWaiter(job.id, { jobId: job.id, status: "dead_letter", error });
      this.createFallback(job, printer);
      return;
    }

    try {
      const bytes = Buffer.from(job.payload.bytesBase64, "base64");
      const socket = await this.connect({
        host: printer.ip,
        port: printer.port,
        timeoutMs: this.connectTimeoutMs,
      });
      try {
        await withTimeout(socket.write(bytes), this.writeTimeoutMs, "Timeout de escritura ESC/POS");
        await withTimeout(socket.end(), this.writeTimeoutMs, "Timeout al cerrar socket");
      } catch (error) {
        socket.destroy();
        throw error;
      }

      const now = this.nowIso();
      this.repo.markDone(job.id, now);
      this.printers.updateLastSeen?.(printer.id, now);
      this.events.jobUpdated({ jobId: job.id, printerId: printer.id, status: "done", commandId: job.commandId });
      this.resolveWaiter(job.id, { jobId: job.id, status: "done" });
    } catch (error) {
      this.handleFailure(job, printer, error);
    }
  }

  private handleFailure(job: PrintJob, printer: PrinterConfig, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const now = this.nowIso();

    if (job.attempts >= this.maxAttempts) {
      this.repo.markDeadLetter(job.id, message, now);
      this.events.jobUpdated({ jobId: job.id, printerId: printer.id, status: "dead_letter", error: message, commandId: job.commandId });
      this.resolveWaiter(job.id, { jobId: job.id, status: "dead_letter", error: message });
      this.createFallback(job, printer);
      return;
    }

    const delay = this.backoffMs[Math.min(job.attempts - 1, this.backoffMs.length - 1)];
    const nextAttemptAt = new Date(this.clock().getTime() + delay).toISOString();
    this.repo.markRetry(job.id, nextAttemptAt, message, now);
    this.events.jobUpdated({ jobId: job.id, printerId: printer.id, status: "retry", error: message, commandId: job.commandId });
  }

  /** Fallback sin pérdida, un solo nivel (RN-IMP-05). */
  private createFallback(job: PrintJob, target?: PrinterConfig): void {
    if (job.payload.meta?.fallbackOf) return;
    const fallback = this.printers
      .listPrinters()
      .find((printer) => printer.active && printer.isDefaultFallback);
    if (!fallback) return;
    if (target && fallback.id === target.id) return;

    const originName = target?.name ?? job.printerId;
    const bannerText = `⚠ FALLBACK: ${originName}\n\n`;
    const banner = encodeText(bannerText, fallback.codepage);
    const bytes = Buffer.concat([banner, Buffer.from(job.payload.bytesBase64, "base64")]);

    const newJobId = this.repo.enqueue(
      {
        printerId: fallback.id,
        documentType: job.documentType,
        documentId: job.documentId,
        commandId: job.commandId,
        payload: {
          bytesBase64: bytes.toString("base64"),
          textPreview: `${bannerText}${job.payload.textPreview}`,
          meta: { ...job.payload.meta, fallbackOf: target?.id ?? job.printerId },
        },
      },
      this.nowIso(),
    );

    this.events.jobUpdated({ jobId: newJobId, printerId: fallback.id, status: "queued", commandId: job.commandId });
    this.scheduleIp(fallback.ip);
  }

  private resolveWaiter(jobId: string, outcome: JobOutcome): void {
    const waiter = this.waiters.get(jobId);
    if (!waiter) return;
    this.waiters.delete(jobId);
    waiter(outcome);
  }
}
