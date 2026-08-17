import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigurationService } from "./configuration";
import { SqliteConfigurationRepository } from "./configurationRepository";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => { exec: (sql: string) => void; prepare: (sql: string) => { get: (...params: unknown[]) => unknown; all?: (...params: unknown[]) => unknown[]; run: (...params: unknown[]) => unknown }; close: () => void } };
const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

describe("SqliteConfigurationRepository", () => {
  it("crea la revisión inicial de forma idempotente y conserva namespaces", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-config-repository-"));
    const db = new DatabaseSync(join(directory, "config.db"));
    cleanup.push(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
    const repository = new SqliteConfigurationRepository(db, { now: () => "2026-08-17T00:00:00.000Z" });
    repository.ensureSchema();

    const first = repository.ensureInitialRevision({ namespace: "business", values: { businessName: "Casa", taxRate: 0.16 }, actorId: "system", reason: "seed", createdAt: "2026-08-17T00:00:00.000Z" });
    const second = repository.ensureInitialRevision({ namespace: "business", values: { businessName: "Otra", taxRate: 0.2 }, actorId: "system", reason: "seed again", createdAt: "2026-08-17T00:00:01.000Z" });

    expect(first.revisionNumber).toBe(1);
    expect(second.revisionNumber).toBe(1);
    expect(repository.listRevisions("business")).toHaveLength(1);
  });

  it("publica, registra outbox, marca el evento y permite rollback como nueva revisión", () => {
    const directory = mkdtempSync(join(tmpdir(), "uastasi-config-publish-"));
    const db = new DatabaseSync(join(directory, "config.db"));
    cleanup.push(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
    const repository = new SqliteConfigurationRepository(db, { now: () => "2026-08-17T00:00:00.000Z" });
    const published: unknown[] = [];
    const service = new ConfigurationService(repository, { append() {} }, { publish: event => published.push(event) }, () => "2026-08-17T00:00:00.000Z");
    service.initialize();
    service.initializeNamespace("business", { businessName: "Casa", taxRate: 0.16 }, { id: "system", role: "system" });
    const first = service.publish({ namespace: "business", values: { businessName: "Casa Nueva" }, expectedRevision: 1, reason: "Cambio controlado" }, { id: "admin", role: "admin" });
    const pendingAfterPublish = repository.listPendingEvents();

    expect(first.revisionNumber).toBe(2);
    expect(pendingAfterPublish).toHaveLength(0);
    expect(published).toHaveLength(1);
    const rollback = service.rollback("business", 1, { id: "admin", role: "admin" }, "Revertir cambio");

    expect(rollback.revisionNumber).toBe(3);
    expect(rollback.values.businessName).toBe("Casa");
    expect(repository.listRevisions("business")).toHaveLength(3);
  });
});
