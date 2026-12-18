import { describe, expect, it } from "vitest";
import { PrintEvents, type PrintEvent } from "./events";
import { PrintJobsRepo } from "./repo";
import {
  createMockSocketFactory,
  createTestDatabase,
  deferred,
  delay,
  waitUntil,
} from "./test-helpers";
import type { PrinterConfig } from "./types";
import { PrintWorker, type PrinterRegistry } from "./worker";
import { createInMemoryPrinterRegistry } from "./service";

const NOW = new Date("2026-12-18T20:00:00.000Z");

function printer(id: string, ip: string, overrides: Partial<PrinterConfig> = {}): PrinterConfig {
  return {
    id,
    name: id,
    ip,
    port: 9100,
    station: "kitchen",
    paperWidthMm: 80,
    codepage: "PC858",
    supportsDleEot: true,
    isDefaultFallback: false,
    active: true,
    ...overrides,
  };
}

function setup(printers: PrinterConfig[], connect: ReturnType<typeof createMockSocketFactory>["factory"], backoffMs = [0, 0, 0, 0]) {
  const repo = new PrintJobsRepo(createTestDatabase(), () => NOW);
  repo.ensureSchema();
  const registry: PrinterRegistry = createInMemoryPrinterRegistry(printers);
  const events: PrintEvent[] = [];
  const eventBus = new PrintEvents((event) => events.push(event));
  const worker = new PrintWorker({
    repo,
    printers: registry,
    events: eventBus,
    connect,
    clock: () => NOW,
    backoffMs,
  });
  return { repo, registry, events, worker };
}

function enqueue(
  repo: PrintJobsRepo,
  printerId: string,
  commandId: string,
  preview = "ticket",
  nowIso = NOW.toISOString(),
) {
  return repo.enqueue(
    {
      printerId,
      documentType: "order_delta",
      documentId: "ord-1",
      commandId,
      payload: { bytesBase64: Buffer.from(preview).toString("base64"), textPreview: preview },
    },
    nowIso,
  );
}

describe("PrintWorker serializado por IP", () => {
  it("nunca abre dos sockets simultáneos para la misma IP", async () => {
    const gate = deferred();
    const mock = createMockSocketFactory(async (_data, index) => {
      if (index === 0) await gate.promise;
    });
    const { repo, worker } = setup([printer("prn-1", "10.0.0.1")], mock.factory);
    enqueue(repo, "prn-1", "cmd-1", "uno");
    enqueue(repo, "prn-1", "cmd-2", "dos");

    worker.processPending();
    await waitUntil(() => mock.connections.length === 1);
    worker.processPending();
    await delay(20);

    expect(mock.connections.length).toBe(1);
    expect(mock.maxActive).toBe(1);

    gate.resolve();
    await worker.drain();
    expect(mock.connections.length).toBe(2);
    expect(mock.maxActive).toBe(1);
  });

  it("paraleliza IPs distintas", async () => {
    const gate = deferred();
    const mock = createMockSocketFactory(async (_data, index) => {
      if (index === 0) await gate.promise;
    });
    const { repo, worker } = setup([printer("prn-1", "10.0.0.1"), printer("prn-2", "10.0.0.2")], mock.factory);
    enqueue(repo, "prn-1", "cmd-1");
    enqueue(repo, "prn-2", "cmd-2");

    worker.processPending();
    await waitUntil(() => mock.connections.length === 2);
    expect(mock.maxActive).toBe(2);
    gate.resolve();
    await worker.drain();
  });

  it("ordena por created_at y luego id", async () => {
    const mock = createMockSocketFactory();
    const { repo, worker } = setup([printer("prn-1", "10.0.0.1")], mock.factory);
    const first = enqueue(repo, "prn-1", "cmd-1", "primero", "2026-12-18T19:59:59.000Z");
    const second = enqueue(repo, "prn-1", "cmd-2", "segundo", NOW.toISOString());
    worker.processPending();
    await worker.drain();
    const written = mock.connections.map((connection) => connection.written[0].toString("latin1"));
    expect(written[0]).toContain("primero");
    expect(written[1]).toContain("segundo");
    expect(repo.getById(first)?.status).toBe("done");
    expect(repo.getById(second)?.status).toBe("done");
  });
});

describe("PrintWorker reintentos y fallback", () => {
  it("reintenta con backoff, pasa a dead_letter al 5.º intento y hace fallback", async () => {
    const failing = printer("prn-a", "10.0.0.10", { name: "Cocina" });
    const fallback = printer("prn-b", "10.0.0.11", { name: "Caja", isDefaultFallback: true });
    const mock = createMockSocketFactory(async (_data, index) => {
      if (mock.connections[index].host === failing.ip) throw new Error("ECONNREFUSED");
    });
    const { repo, worker, events } = setup([failing, fallback], mock.factory);

    const jobId = enqueue(repo, "prn-a", "cmd-1", "comanda original");
    worker.processPending();
    await worker.drain();

    const row = repo.getById(jobId);
    expect(row?.status).toBe("dead_letter");
    expect(row?.attempts).toBe(5);

    const fallbackJobs = repo.listByPrinter("prn-b");
    expect(fallbackJobs).toHaveLength(1);
    expect(fallbackJobs[0].status).toBe("done");
    expect(fallbackJobs[0].payload.textPreview).toContain("FALLBACK");
    expect(fallbackJobs[0].payload.textPreview).toContain("Cocina");
    expect(fallbackJobs[0].payload.meta?.fallbackOf).toBe("prn-a");

    const statuses = events.flatMap((event) =>
      event.type === "print:jobUpdated" ? [event.payload.status] : [],
    );
    expect(statuses).toEqual(["retry", "retry", "retry", "retry", "dead_letter", "queued", "done"]);
  });

  it("crea un único job de fallback con banner y bytes originales", async () => {
    const primary = printer("prn-a", "10.0.0.10", { name: "Cocina" });
    const fallback = printer("prn-b", "10.0.0.11", { name: "Caja", isDefaultFallback: true });
    const mock = createMockSocketFactory(async (_data, index) => {
      if (mock.connections[index].host === primary.ip) throw new Error("ECONNREFUSED");
    });
    const { repo, worker } = setup([primary, fallback], mock.factory);

    enqueue(repo, "prn-a", "cmd-1", "comanda original");
    worker.processPending();
    await worker.drain();

    const fallbackJobs = repo.listByPrinter("prn-b");
    expect(fallbackJobs).toHaveLength(1);
    expect(fallbackJobs[0].status).toBe("done");
    expect(fallbackJobs[0].payload.textPreview.startsWith("⚠ FALLBACK: Cocina")).toBe(true);

    const sent = mock.connections.filter((connection) => connection.host === fallback.ip);
    expect(sent).toHaveLength(1);
    const written = Buffer.concat(sent[0].written).toString("latin1");
    expect(written).toContain("! FALLBACK: Cocina");
    expect(written).toContain("comanda original");
    expect(written.indexOf("FALLBACK")).toBeLessThan(written.indexOf("comanda original"));
  });

  it("no encadena fallback de fallback", async () => {
    const primary = printer("prn-a", "10.0.0.10");
    const fallback = printer("prn-b", "10.0.0.11", { isDefaultFallback: true });
    const mock = createMockSocketFactory(async () => {
      throw new Error("ECONNREFUSED");
    });
    const { repo, worker } = setup([primary, fallback], mock.factory);

    const jobId = enqueue(repo, "prn-a", "cmd-1");
    worker.processPending();
    await worker.drain();
    await worker.drain();

    expect(repo.getById(jobId)?.status).toBe("dead_letter");
    const fallbackJobs = repo.listByPrinter("prn-b");
    expect(fallbackJobs).toHaveLength(1);
    expect(fallbackJobs[0].status).toBe("dead_letter");
    expect(repo.listByPrinter("prn-b")).toHaveLength(1);
  });

  it("deja retry con next_attempt_at según backoff por defecto", async () => {
    const failing = printer("prn-a", "10.0.0.10");
    const mock = createMockSocketFactory(async () => {
      throw new Error("ECONNREFUSED");
    });
    const repo = new PrintJobsRepo(createTestDatabase(), () => NOW);
    repo.ensureSchema();
    const worker = new PrintWorker({
      repo,
      printers: createInMemoryPrinterRegistry([failing]),
      events: new PrintEvents(),
      connect: mock.factory,
      clock: () => NOW,
    });
    const jobId = enqueue(repo, "prn-a", "cmd-1");
    worker.processPending();
    await worker.drain();

    const row = repo.getById(jobId);
    expect(row?.status).toBe("retry");
    expect(row?.attempts).toBe(1);
    expect(row?.nextAttemptAt).toBe(new Date(NOW.getTime() + 5_000).toISOString());
  });

  it("respeta la secuencia exacta de backoff 5/15/60/300 s", async () => {
    let now = new Date(NOW);
    const failing = printer("prn-a", "10.0.0.10");
    const mock = createMockSocketFactory(async () => {
      throw new Error("ECONNREFUSED");
    });
    const repo = new PrintJobsRepo(createTestDatabase(), () => now);
    repo.ensureSchema();
    const worker = new PrintWorker({
      repo,
      printers: createInMemoryPrinterRegistry([failing]),
      events: new PrintEvents(),
      connect: mock.factory,
      clock: () => now,
    });
    const jobId = enqueue(repo, "prn-a", "cmd-1", "ticket", now.toISOString());

    for (const delayMs of [5_000, 15_000, 60_000, 300_000]) {
      worker.processPending();
      await worker.drain();
      const row = repo.getById(jobId);
      expect(row?.status).toBe("retry");
      expect(row?.nextAttemptAt).toBe(new Date(now.getTime() + delayMs).toISOString());
      now = new Date(now.getTime() + delayMs);
    }

    worker.processPending();
    await worker.drain();
    expect(repo.getById(jobId)?.status).toBe("dead_letter");
    expect(repo.getById(jobId)?.attempts).toBe(5);
  });
});
