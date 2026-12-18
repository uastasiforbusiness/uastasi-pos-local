import { beforeEach, describe, expect, it } from "vitest";
import { PrintJobsRepo } from "./repo";
import { createTestDatabase } from "./test-helpers";

const NOW = "2026-12-18T20:00:00.000Z";

function payload(preview = "ticket") {
  return { bytesBase64: Buffer.from("bytes").toString("base64"), textPreview: preview };
}

describe("PrintJobsRepo", () => {
  let repo: PrintJobsRepo;

  beforeEach(() => {
    repo = new PrintJobsRepo(createTestDatabase(), () => new Date(NOW));
    repo.ensureSchema();
  });

  it("es idempotente por (command_id, printer_id, document_type)", () => {
    const base = { documentType: "order_delta" as const, documentId: "ord-1", payload: payload(), commandId: "cmd-1" };
    const first = repo.enqueue({ ...base, printerId: "prn-kitchen" });
    const replay = repo.enqueue({ ...base, printerId: "prn-kitchen" });
    expect(replay).toBe(first);
    expect(repo.listByPrinter("prn-kitchen")).toHaveLength(1);

    // Mismo comando en otra impresora sí crea fila.
    const other = repo.enqueue({ ...base, printerId: "prn-bar" });
    expect(other).not.toBe(first);
    expect(repo.listByPrinter("prn-bar")).toHaveLength(1);
    expect(repo.listByPrinter("prn-kitchen")).toHaveLength(1);
  });

  it("distingue document_type para el mismo comando e impresora", () => {
    const base = { printerId: "prn-1", documentId: "ord-1", payload: payload(), commandId: "cmd-1" };
    const delta = repo.enqueue({ ...base, documentType: "order_delta" });
    const expo = repo.enqueue({ ...base, documentType: "expo_ticket" });
    expect(expo).not.toBe(delta);
  });

  it("reclama el job más antiguo y lo pasa a printing con attempts+1", () => {
    const first = repo.enqueue(
      {
        printerId: "prn-1",
        documentType: "order_delta",
        documentId: "ord-1",
        payload: payload("primero"),
        commandId: "cmd-1",
      },
      "2026-12-18T19:59:59.000Z",
    );
    repo.enqueue(
      {
        printerId: "prn-1",
        documentType: "order_delta",
        documentId: "ord-2",
        payload: payload("segundo"),
        commandId: "cmd-2",
      },
      NOW,
    );

    const claimed = repo.claimNextDue(["prn-1"], NOW);
    expect(claimed?.id).toBe(first);
    expect(claimed?.status).toBe("printing");
    expect(claimed?.attempts).toBe(1);
    expect(repo.claimNextDue(["prn-1"], NOW)?.id).not.toBe(first);
  });

  it("respeta next_attempt_at del backoff", () => {
    const id = repo.enqueue({
      printerId: "prn-1",
      documentType: "sale_ticket",
      documentId: "sale-1",
      payload: payload(),
      commandId: "cmd-1",
    });
    repo.claimNextDue(["prn-1"], NOW);
    repo.markRetry(id, "2026-12-18T20:00:05.000Z", "ECONNREFUSED", NOW);
    expect(repo.claimNextDue(["prn-1"], NOW)).toBeNull();
    expect(repo.claimNextDue(["prn-1"], "2026-12-18T20:00:05.000Z")?.id).toBe(id);
  });

  it("recupera jobs printing huérfanos como retry con attempts incrementado", () => {
    const id = repo.enqueue({
      printerId: "prn-1",
      documentType: "sale_ticket",
      documentId: "sale-1",
      payload: payload(),
      commandId: "cmd-1",
    });
    repo.claimNextDue(["prn-1"], NOW);
    expect(repo.recoverOrphaned(NOW)).toBe(1);
    const row = repo.getById(id);
    expect(row?.status).toBe("retry");
    expect(row?.attempts).toBe(2);
    expect(row?.nextAttemptAt).toBe(NOW);
  });

  it("marca done limpiando error y next_attempt_at", () => {
    const id = repo.enqueue({
      printerId: "prn-1",
      documentType: "sale_ticket",
      documentId: "sale-1",
      payload: payload(),
      commandId: "cmd-1",
    });
    repo.claimNextDue(["prn-1"], NOW);
    repo.markRetry(id, "2026-12-18T20:01:00.000Z", "boom", NOW);
    repo.markDone(id, NOW);
    const row = repo.getById(id);
    expect(row?.status).toBe("done");
    expect(row?.lastError).toBeNull();
    expect(row?.nextAttemptAt).toBeNull();
  });

  it("expone el siguiente reintento pendiente", () => {
    const id = repo.enqueue({
      printerId: "prn-1",
      documentType: "sale_ticket",
      documentId: "sale-1",
      payload: payload(),
      commandId: "cmd-1",
    });
    repo.claimNextDue(["prn-1"], NOW);
    repo.markRetry(id, "2026-12-18T20:00:15.000Z", "boom", NOW);
    expect(repo.nextRetryAt()).toBe("2026-12-18T20:00:15.000Z");
  });
});
