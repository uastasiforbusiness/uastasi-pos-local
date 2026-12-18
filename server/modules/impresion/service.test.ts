import { beforeEach, describe, expect, it } from "vitest";
import { encodeText } from "./escpos/codepage";
import { PrintEvents } from "./events";
import { PrinterHealthMonitor } from "./health";
import { PrintJobsRepo } from "./repo";
import {
  createPrintService,
  createInMemoryPrinterRegistry,
  type AuditEntry,
  type PrintService,
} from "./service";
import { createMockSocketFactory, createTestDatabase, type MockSocketFactory } from "./test-helpers";
import type { PrinterConfig } from "./types";
import { PrintWorker } from "./worker";

const NOW = new Date("2026-12-18T20:00:00.000Z");

const cashier: PrinterConfig = {
  id: "prn-cashier",
  name: "Caja 1",
  ip: "10.0.0.1",
  port: 9100,
  station: "cashier",
  paperWidthMm: 80,
  codepage: "PC858",
  supportsDleEot: true,
  isDefaultFallback: false,
  active: true,
};

const fallback: PrinterConfig = {
  ...cashier,
  id: "prn-fallback",
  name: "Caja 2",
  ip: "10.0.0.2",
  isDefaultFallback: true,
};

const saleDoc = { blocks: [{ text: "1x Limonada" }, { text: "TOTAL $30.00" }] };

const saleJob = {
  printerId: cashier.id,
  documentType: "sale_ticket" as const,
  documentId: "sale-1",
  doc: saleDoc,
};

let repo: PrintJobsRepo;
let mock: MockSocketFactory;
let service: PrintService;
let worker: PrintWorker;
let audits: AuditEntry[];

beforeEach(() => {
  repo = new PrintJobsRepo(createTestDatabase(), () => NOW);
  repo.ensureSchema();
  const printers = createInMemoryPrinterRegistry([cashier, fallback]);
  mock = createMockSocketFactory();
  const events = new PrintEvents();
  worker = new PrintWorker({
    repo,
    printers,
    events,
    connect: mock.factory,
    clock: () => NOW,
    backoffMs: [0, 0, 0, 0],
  });
  const health = new PrinterHealthMonitor({
    connect: mock.factory,
    timeoutMs: 10,
    now: () => NOW.getTime(),
  });
  audits = [];
  service = createPrintService({
    repo,
    printers,
    events,
    worker,
    health,
    clock: () => NOW,
    audit: { write: (entry) => audits.push(entry) },
  });
});

describe("PrintService", () => {
  it("encola de forma idempotente por llave compuesta", async () => {
    const first = service.enqueueJobs("cmd-1", [saleJob]);
    const replay = service.enqueueJobs("cmd-1", [saleJob]);
    expect(replay).toEqual(first);
    expect(repo.listByPrinter(cashier.id)).toHaveLength(1);
    await worker.drain();
    expect(repo.getById(first[0])?.status).toBe("done");
  });

  it("emite printer:statusChanged al consultar estado", async () => {
    const events: string[] = [];
    const printers = createInMemoryPrinterRegistry([cashier]);
    const withEvents = createPrintService({
      repo,
      printers,
      events: new PrintEvents((event) => events.push(event.type)),
      worker,
      health: new PrinterHealthMonitor({ connect: mock.factory, timeoutMs: 10 }),
      clock: () => NOW,
    });
    const status = await withEvents.getStatus(cashier.id);
    expect(status.status).toBe("unknown");
    expect(events).toEqual(["printer:statusChanged"]);
  });

  it("testPrint espera el job y devuelve ok con estado", async () => {
    const result = await service.testPrint({ printerId: cashier.id, commandId: "cmd-test" });
    expect(result.ok).toBe(true);
    expect(result.status.status).toBe("unknown");
    const jobs = repo.listByPrinter(cashier.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].documentType).toBe("test_print");
    expect(jobs[0].payload.textPreview).toContain("TEST DE IMPRESORA");
  });

  it("reimprime un job dead_letter con banner y auditoría", async () => {
    const [jobId] = service.enqueueJobs("cmd-sale", [saleJob]);
    repo.markDeadLetter(jobId, "sin papel", NOW.toISOString());

    const { newJobId } = service.retryJob({
      jobId,
      commandId: "cmd-retry",
      actorId: "emp-1",
      reason: "El cliente pidió copia",
    });

    const job = repo.getById(newJobId);
    expect(job?.status).toBe("queued");
    expect(job?.payload.textPreview).toContain("REIMPRESIÓN / COPIA");
    expect(
      Buffer.from(job!.payload.bytesBase64, "base64").includes(
        encodeText("REIMPRESIÓN / COPIA", "PC858"),
      ),
    ).toBe(true);
    expect(job?.payload.meta?.reprintOf).toBe(jobId);
    expect(audits.at(-1)).toMatchObject({
      module: "impresion",
      action: "reprint",
      actorId: "emp-1",
      commandId: "cmd-retry",
      entityId: newJobId,
      reason: "El cliente pidió copia",
    });
  });

  it("rechaza reimprimir un job que no está dead_letter/failed", () => {
    const [jobId] = service.enqueueJobs("cmd-sale", [saleJob]);
    expect(() =>
      service.retryJob({ jobId, commandId: "cmd-retry", actorId: "emp-1" }),
    ).toThrowError(/INVALID_INPUT/);
  });

  it("abre el cajón por la impresora de caja y audita", async () => {
    await service.openDrawer({ commandId: "cmd-drawer", actorId: "emp-1", reason: "Apertura manual" });
    const connection = mock.connections.at(-1)!;
    expect(connection.host).toBe(cashier.ip);
    const bytes = Buffer.concat(connection.written);
    expect(bytes.includes(Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]))).toBe(true);
    expect(audits.at(-1)).toMatchObject({
      module: "impresion",
      action: "open_drawer",
      actorId: "emp-1",
      commandId: "cmd-drawer",
      reason: "Apertura manual",
    });
  });

  it("falla con NOT_FOUND si la impresora no existe", () => {
    expect(() =>
      service.enqueueJobs("cmd-x", [{ ...saleJob, printerId: "prn-nope" }]),
    ).toThrowError(/NOT_FOUND/);
  });
});
