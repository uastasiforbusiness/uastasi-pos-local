/**
 * API pública del módulo Impresión (`docs/modulo-impresion.md` §7).
 *
 * Es un ejecutor tonto (`RT-15`): recibe jobs ya resueltos, los persiste en
 * `print_jobs` dentro de la transacción del llamador y deja que el worker los
 * entregue. No decide ruteo ni calcula dinero.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  getPrinter as getConfigPrinter,
  listPrinters as listConfigPrinters,
  touchPrinterLastSeen,
  type PrinterEntry,
} from "../configuracion/service";
import { encodeDocument, columnsForWidth, docToText } from "./escpos/encoder";
import { drawerPulse, init } from "./escpos/commands";
import { PrintEvents } from "./events";
import { PrinterHealthMonitor } from "./health";
import { PrintJobsRepo, type Clock } from "./repo";
import { PRINT_JOBS_DDL, PRINT_JOBS_INDEXES } from "./schema";
import { render, renderTestPrint, type OrderDeltaData, type TestPrintData } from "./templates";
export type { ExpoTicketData, OrderDeltaData } from "./templates";
import type {
  Codepage,
  DocumentType,
  PrintDoc,
  PrinterConfig,
  PrinterStation,
  PrinterStatus,
  PrinterStatusValue,
} from "./types";
import type { PrintWorker, PrinterRegistry } from "./worker";

export type PrintErrorCode =
  | "PRINTER_OFFLINE"
  | "PRINTER_UNREACHABLE"
  | "PRINT_FAILED"
  | "NOT_FOUND"
  | "PERMISSION_DENIED"
  | "INVALID_INPUT"
  | "MISSING_PRINTER"
  | "CONFLICT";

export class PrintError extends Error {
  constructor(
    readonly code: PrintErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "PrintError";
  }
}

export type AuditEntry = {
  module: string;
  action: string;
  actorId: string;
  commandId: string;
  reason?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
};

/** Puerto hacia Auditoría (`RT-17`): este módulo no escribe `audit_log` directo. */
export type AuditWriter = { write(entry: AuditEntry): void };

export type EnqueueJobInput = {
  printerId: string;
  documentType: DocumentType;
  documentId: string;
  /** Se renderiza con el codepage y ancho de la impresora destino. */
  doc: PrintDoc;
  meta?: Record<string, unknown>;
};

export type PrintServiceOptions = {
  repo: PrintJobsRepo;
  printers: PrinterRegistry;
  events?: PrintEvents;
  worker?: PrintWorker;
  health?: PrinterHealthMonitor;
  audit?: AuditWriter;
  clock?: Clock;
};

export type TestPrintResult = { ok: true; durationMs: number; status: PrinterStatus };

export type PrintService = {
  enqueueJobs(commandId: string, jobs: EnqueueJobInput[]): string[];
  testPrint(input: { printerId: string; commandId: string; openDrawer?: boolean }): Promise<TestPrintResult>;
  getStatus(printerId: string): Promise<PrinterStatus>;
  retryJob(input: { jobId: string; commandId: string; actorId: string; reason?: string }): { newJobId: string };
  openDrawer(input: { commandId: string; actorId: string; reason: string }): Promise<{ ok: true }>;
  processPending(): void;
  start(): void;
  stop(): void;
};

/** Crea el esquema del módulo (usado por el runner de migraciones). */
export function ensurePrintJobsSchema(db: SqliteDb): void {
  db.exec(PRINT_JOBS_DDL);
  for (const index of PRINT_JOBS_INDEXES) db.exec(index);
}

/** Registro de impresoras en memoria (pruebas / arranque sin Configuración). */
export function createInMemoryPrinterRegistry(printers: PrinterConfig[]): PrinterRegistry {
  const byId = new Map(printers.map((printer) => [printer.id, { ...printer }]));
  return {
    getPrinter: (id) => {
      const printer = byId.get(id);
      return printer ? { ...printer } : undefined;
    },
    listPrinters: () => Array.from(byId.values()).map((printer) => ({ ...printer })),
    updateLastSeen: (printerId, atIso) => {
      const printer = byId.get(printerId);
      if (printer) printer.lastSeenAt = atIso;
    },
  };
}

/**
 * Adaptador SQLite del puerto `PrinterRegistry`: proyecta `printers`
 * (propiedad de Configuración) a `PrinterConfig` y delega `last_seen_at` al
 * servicio dueño de la tabla (`RT-11`).
 */
export function createSqlitePrinterRegistry(db: SqliteDb): PrinterRegistry {
  const toPrinterConfig = (printer: PrinterEntry): PrinterConfig => ({
    id: printer.id,
    name: printer.name,
    ip: printer.ip,
    port: printer.port,
    station: printer.station as PrinterStation,
    paperWidthMm: printer.paperWidthMm,
    codepage: printer.codepage as Codepage,
    supportsDleEot: printer.supportsDleEot,
    isDefaultFallback: printer.isDefaultFallback,
    active: printer.active,
    lastSeenAt: printer.lastSeenAt,
  });

  return {
    getPrinter(id) {
      const printer = getConfigPrinter(db, id);
      return printer ? toPrinterConfig(printer) : undefined;
    },
    listPrinters() {
      return listConfigPrinters(db).map(toPrinterConfig);
    },
    updateLastSeen(printerId, atIso) {
      touchPrinterLastSeen(db, printerId, atIso);
    },
  };
}

export function createPrintService(options: PrintServiceOptions): PrintService {
  const events = options.events ?? new PrintEvents();
  const clock = options.clock ?? (() => new Date());
  const { repo, printers } = options;

  const requirePrinter = (printerId: string): PrinterConfig => {
    const printer = printers.getPrinter(printerId);
    if (!printer) throw new PrintError("NOT_FOUND", `Impresora ${printerId} inexistente`);
    return printer;
  };

  const renderPayload = (printer: PrinterConfig, input: EnqueueJobInput) => {
    const bytes = encodeDocument(input.doc, {
      codepage: printer.codepage,
      paperWidthMm: printer.paperWidthMm,
      cutMode: "partial",
    });
    return {
      bytesBase64: bytes.toString("base64"),
      textPreview: docToText(input.doc),
      meta: input.meta,
    };
  };

  return {
    enqueueJobs(commandId, jobs) {
      const ids: string[] = [];
      for (const job of jobs) {
        const printer = requirePrinter(job.printerId);
        ids.push(
          repo.enqueue(
            {
              printerId: printer.id,
              documentType: job.documentType,
              documentId: job.documentId,
              payload: renderPayload(printer, job),
              commandId,
            },
            clock().toISOString(),
          ),
        );
      }
      options.worker?.processPending();
      return ids;
    },

    async testPrint({ printerId, commandId, openDrawer }) {
      const printer = requirePrinter(printerId);
      if (!options.worker) throw new PrintError("PRINT_FAILED", "Worker de impresión no configurado");

      const startedAt = clock().getTime();
      const data: TestPrintData = {
        printerName: printer.name,
        ip: printer.ip,
        port: printer.port,
        station: printer.station,
        paperWidthMm: printer.paperWidthMm,
        codepage: printer.codepage,
        date: clock(),
        columns: columnsForWidth(printer.paperWidthMm),
        supportsDleEot: printer.supportsDleEot,
        dleStatus: options.health?.getCached(printer.id)?.status,
        openDrawer,
      };
      const jobId = repo.enqueue(
        {
          printerId: printer.id,
          documentType: "test_print",
          documentId: "test",
          payload: renderPayload(printer, {
            printerId: printer.id,
            documentType: "test_print",
            documentId: "test",
            doc: renderTestPrint(data, columnsForWidth(printer.paperWidthMm)),
          }),
          commandId,
        },
        clock().toISOString(),
      );

      options.worker.processPending();
      let outcome;
      try {
        outcome = await options.worker.waitForJob(jobId);
      } catch (error) {
        throw new PrintError("PRINT_FAILED", error instanceof Error ? error.message : String(error));
      }
      if (outcome.status !== "done") {
        const error = outcome.error ?? "";
        if (/ECONNREFUSED|offline|inactiva/i.test(error)) {
          throw new PrintError("PRINTER_OFFLINE", error);
        }
        if (/timeout/i.test(error)) {
          throw new PrintError("PRINTER_UNREACHABLE", error);
        }
        throw new PrintError("PRINT_FAILED", error);
      }
      return {
        ok: true,
        durationMs: clock().getTime() - startedAt,
        status: await this.getStatus(printerId),
      };
    },

    async getStatus(printerId) {
      const printer = requirePrinter(printerId);
      if (!options.health) throw new PrintError("INVALID_INPUT", "Monitor de salud no configurado");
      const previous: PrinterStatusValue | undefined = options.health.getCached(printerId)?.status;
      const status = await options.health.getStatus(printer);
      if (previous !== status.status) {
        events.printerStatusChanged({ printerId, status: status.status, error: status.error });
      }
      return status;
    },

    retryJob({ jobId, commandId, actorId, reason }) {
      const job = repo.getById(jobId);
      if (!job) throw new PrintError("NOT_FOUND", `Job ${jobId} inexistente`);
      if (job.status !== "dead_letter" && job.status !== "failed") {
        throw new PrintError("INVALID_INPUT", "Solo se reimprimen jobs dead_letter o failed");
      }
      const printer = requirePrinter(job.printerId);

      const banner = encodeDocument(
        { blocks: [{ text: "*** REIMPRESIÓN / COPIA ***", align: "center", bold: true, doubleHeight: true }], cut: "none" },
        { codepage: printer.codepage, paperWidthMm: printer.paperWidthMm },
      );
      const bytes = Buffer.concat([banner, Buffer.from(job.payload.bytesBase64, "base64")]);

      const newJobId = repo.enqueue(
        {
          printerId: printer.id,
          documentType: job.documentType,
          documentId: job.documentId,
          commandId,
          payload: {
            bytesBase64: bytes.toString("base64"),
            textPreview: `*** REIMPRESIÓN / COPIA ***\n${job.payload.textPreview}`,
            meta: { ...job.payload.meta, reprintOf: job.id },
          },
        },
        clock().toISOString(),
      );

      options.audit?.write({
        module: "impresion",
        action: "reprint",
        actorId,
        commandId,
        reason,
        entityId: newJobId,
        metadata: { originalJobId: job.id },
      });
      options.worker?.processPending();
      return { newJobId };
    },

    async openDrawer({ commandId, actorId, reason }) {
      const cashier = printers.listPrinters().find((printer) => printer.active && printer.station === "cashier");
      if (!cashier) throw new PrintError("NOT_FOUND", "No hay impresora de caja activa");
      if (!options.worker) throw new PrintError("PRINT_FAILED", "Worker de impresión no configurado");

      await options.worker.sendRaw(cashier.id, Buffer.concat([init(), drawerPulse(2)]));
      options.audit?.write({
        module: "impresion",
        action: "open_drawer",
        actorId,
        commandId,
        reason,
        entityId: cashier.id,
      });
      return { ok: true };
    },

    processPending() {
      options.worker?.processPending();
    },

    start() {
      options.worker?.start();
    },

    stop() {
      options.worker?.stop();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers públicos para Comandas (F1-05 / F3-03)                             */
/* -------------------------------------------------------------------------- */

export type OrderDeltaJobInput = {
  commandId: string;
  printerId: string;
  orderId: string;
  data: OrderDeltaData;
  meta?: Record<string, unknown>;
};

/**
 * F3-05: confirma si existe al menos un `test_print` terminado con éxito en
 * `print_jobs` (ítem 7 del onboarding). Lee `print_jobs` por su repo dueño.
 */
export function hasSuccessfulTestPrint(
  db: SqliteDb,
  options: { printerId?: string } = {},
): boolean {
  const repo = new PrintJobsRepo(
    db as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
  );
  try {
    return repo
      .listByStatus("done")
      .some(
        job =>
          job.documentType === "test_print" &&
          (!options.printerId || job.printerId === options.printerId),
      );
  } catch {
    return false;
  }
}

/**
 * Encola un `order_delta` ya ruteado por Comandas usando la API pública de
 * Impresión. Mantiene la llave idempotente
 * `(command_id, printer_id, document_type)`: el fallback KDS y el ticket
 * normal de la misma comanda comparten job y no duplican impresiones.
 */
export function enqueueOrderDelta(
  db: SqliteDb,
  input: OrderDeltaJobInput,
  options: { clock?: Clock } = {},
): string[] {
  ensurePrintJobsSchema(db);
  const service = createPrintService({
    repo: new PrintJobsRepo(
      db as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
      options.clock,
    ),
    printers: createSqlitePrinterRegistry(db),
    clock: options.clock,
  });
  return service.enqueueJobs(input.commandId, [
    {
      printerId: input.printerId,
      documentType: "order_delta",
      documentId: input.orderId,
      doc: render("order_delta", input.data),
      ...(input.meta ? { meta: input.meta } : {}),
    },
  ]);
}

export type ExpoTicketJobInput = {
  commandId: string;
  printerId: string;
  groupId: string;
  data: import("./templates").ExpoTicketData;
  meta?: Record<string, unknown>;
};

/**
 * Encola el ticket consolidado de expo (`expo_ticket`) que Comandas ya decidió
 * según `expo.enabled` + `settings.print.expo_always`. Usa la misma llave
 * idempotente `(command_id, printer_id, document_type)`.
 */
export function enqueueExpoTicket(
  db: SqliteDb,
  input: ExpoTicketJobInput,
  options: { clock?: Clock } = {},
): string[] {
  ensurePrintJobsSchema(db);
  const service = createPrintService({
    repo: new PrintJobsRepo(
      db as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
      options.clock,
    ),
    printers: createSqlitePrinterRegistry(db),
    clock: options.clock,
  });
  return service.enqueueJobs(input.commandId, [
    {
      printerId: input.printerId,
      documentType: "expo_ticket",
      documentId: input.groupId,
      doc: render("expo_ticket", input.data),
      ...(input.meta ? { meta: input.meta } : {}),
    },
  ]);
}
