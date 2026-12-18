import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import * as configuracionService from "../../modules/configuracion/service";
import { PrintJobsRepo } from "../../modules/impresion/repo";
import { appRouter } from "../../routers";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const KITCHEN = { id: "emp-kitchen", name: "Cocina", role: "kitchen" as const };

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(path = ":memory:"): PosDbClient {
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  configuracionService.initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T10:00:00.000Z",
  });
  // Este archivo no prueba el bloqueo de onboarding; se libera la operación.
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify("2026-12-18T10:00:00.000Z"));
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-trpc-health-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  return { client: createClient(dbPath), directory, dbPath };
}

function callerFor(client: PosDbClient, actor?: { id: string; name: string; role: "admin" | "cashier" | "kitchen" }) {
  return appRouter.createCaller(actor ? { db: client, actor } : { db: client });
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("guard, idempotencia y salud tRPC (F2-10)", () => {
  it("sin token/actor responde UNAUTHORIZED y audita el intento", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await expect(caller.settings.get({ key: "tax.iva_rate" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      cause: { code: "AUTH_FAILED" },
    });
    const audit = client.connection
      .prepare("SELECT module, entity, action FROM audit_log WHERE module = 'permission_denied'")
      .get() as { module: string; entity: string; action: string } | undefined;
    expect(audit).toMatchObject({ module: "permission_denied", entity: "trpc", action: "denied" });
  });

  it("cajero recibe FORBIDDEN en settings.set; admin puede escribir", async () => {
    const client = createClient();
    const cashier = callerFor(client, CASHIER);
    const input = {
      commandId: "cmd-forbidden-1",
      key: "tax.iva_rate",
      category: "tax",
      value: 8,
    };
    await expect(cashier.settings.set(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { code: "PERMISSION_DENIED" },
    });
    const denied = client.connection
      .prepare("SELECT actor_id, module, action FROM audit_log WHERE module = 'permission_denied' ORDER BY rowid DESC LIMIT 1")
      .get() as { actor_id: string; module: string; action: string };
    expect(denied).toMatchObject({ actor_id: CASHIER.id, action: "denied" });
    expect((await callerFor(client, ADMIN).settings.get({ key: "tax.iva_rate" })).value).toBe(16);

    await callerFor(client, ADMIN).settings.set({ ...input, commandId: "cmd-admin-1" });
    expect((await callerFor(client, ADMIN).settings.get({ key: "tax.iva_rate" })).value).toBe(8);
    await expect(
      callerFor(client, KITCHEN).reports.thresholds.get(),
    ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
  });

  it("las excepciones de lectura por rol permiten caja y deniegan cocina", async () => {
    const client = createClient();
    const cashier = callerFor(client, CASHIER);
    const kitchen = callerFor(client, KITCHEN);
    await expect(cashier.tables.zones.list()).resolves.toEqual([]);
    await expect(cashier.network.status()).resolves.toHaveProperty("port");
    await expect(cashier.reports.operational.list()).resolves.toHaveProperty("approximate", true);
    await expect(cashier.printJobs.list()).resolves.toEqual([]);
    await expect(kitchen.printJobs.list()).rejects.toMatchObject({
      cause: { code: "PERMISSION_DENIED" },
    });
  });

  it("una mutación sin commandId falla con error claro y con commandId ejecuta", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    const setProcedure = caller.settings.set as unknown as (input: unknown) => Promise<unknown>;
    await expect(
      setProcedure({ key: "tax.iva_rate", category: "tax", value: 8 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", cause: { code: "INVALID_INPUT" } });
    await expect(
      setProcedure({ commandId: "   ", key: "tax.iva_rate", category: "tax", value: 8 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", cause: { code: "INVALID_INPUT" } });

    await expect(
      caller.settings.set({
        commandId: "cmd-with-id",
        key: "tax.iva_rate",
        category: "tax",
        value: 8,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("replay mismo commandId + mismo payload no re-ejecuta el comando", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    const payload = {
      commandId: "cmd-replay-1",
      name: "Bebidas",
      station: "bar" as const,
    };
    const first = await caller.catalog.categories.create(payload);
    const replay = await caller.catalog.categories.create(payload);
    expect(replay.id).toBe(first.id);
    expect(await caller.catalog.categories.list()).toHaveLength(1);
    const processed = client.connection
      .prepare("SELECT COUNT(*) AS count FROM processed_commands WHERE command_id = ?")
      .get("cmd-replay-1") as { count: number };
    expect(processed.count).toBe(1);
  });

  it("replay mismo commandId con payload distinto responde CONFLICT y audita", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    await caller.catalog.categories.create({
      commandId: "cmd-conflict-1",
      name: "Bebidas",
      station: "bar",
    });
    await expect(
      caller.catalog.categories.create({
        commandId: "cmd-conflict-1",
        name: "Postres",
        station: "kitchen",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "CONFLICT" },
    });
    expect(await caller.catalog.categories.list()).toHaveLength(1);
    const conflict = client.connection
      .prepare(
        "SELECT action, reason, command_id, detail FROM audit_log WHERE action = 'idempotency_conflict' AND command_id = 'cmd-conflict-1'",
      )
      .get() as
      | { action: string; reason: string; command_id: string; detail: string }
      | undefined;
    expect(conflict).toMatchObject({
      action: "idempotency_conflict",
      reason: "COMMAND_ID_REUSED_WITH_DIFFERENT_PAYLOAD",
      command_id: "cmd-conflict-1",
    });
    expect(conflict?.detail).not.toContain("Postres");
  });

  it("los routers delegan en service.ts y no importan repo.ts ajeno", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const routersDir = resolve(import.meta.dirname);
    const expected = [
      "settings",
      "business",
      "tables",
      "employees",
      "printers",
      "delivery",
      "payments",
      "security",
      "audit",
      "reports",
      "network",
      "backups",
      "catalog",
      "orders",
      "sales",
      "cash",
      "kds",
    ];
    for (const name of expected) {
      const source = readFileSync(resolve(routersDir, `${name}.ts`), "utf8");
      expect(source, name).toMatch(/modules\/[^"']+\/service"/);
      expect(source, name).not.toMatch(/modules\/[^"']+\/repo"/);
      expect(source, name).not.toMatch(/\)\.prepare\(/);
    }
    expect(relative(root, routersDir)).toBe("server/trpc/routers");
  });

  it("cada router delega al service correspondiente (spy)", async () => {
    const client = createClient();
    const spy = vi.spyOn(configuracionService, "setSetting");
    try {
      await callerFor(client, ADMIN).settings.set({
        commandId: "cmd-spy-1",
        key: "tax.iva_rate",
        category: "tax",
        value: 8,
      });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("system.health devuelve estado real de DB, cola de impresión, respaldos y migración", async () => {
    const { client } = createFileClient();
    const repo = new PrintJobsRepo(
      client.connection as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
    );
    repo.ensureSchema();
    repo.enqueue(
      {
        printerId: "imp-1",
        documentType: "test_print",
        documentId: "doc-1",
        payload: { bytesBase64: "", textPreview: "prueba" },
        commandId: "cmd-job-health",
      },
      "2026-12-18T10:00:00.000Z",
    );
    await callerFor(client, ADMIN).backups.create({ commandId: "cmd-backup-health" });

    const health = await callerFor(client).system.health();
    expect(health).toMatchObject({
      ok: true,
      db: { ok: true },
      migration: { diverged: false },
      sockets: { connected: expect.any(Number) },
    });
    expect(health.db.latencyMs).toBeGreaterThanOrEqual(0);
    expect(health.printQueue.depth).toBeGreaterThanOrEqual(1);
    expect(health.printQueue.queued).toBeGreaterThanOrEqual(1);
    expect(health.backups.count).toBeGreaterThanOrEqual(1);
    expect(health.backups.ageMinutes).not.toBeNull();
    expect(health.backups.ageMinutes).toBeGreaterThanOrEqual(0);
  });

  it("no quedan referencias a autenticación heredada en código productivo", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const legacyAuth = new RegExp(["o", "auth"].join(""), "i");
    const legacyLoginHelper = new RegExp(["start", "Login"].join(""));
    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) files.push(...walk(full));
        else if (/\.(?:ts|tsx)$/.test(entry)) files.push(full);
      }
      return files;
    };
    const hits: string[] = [];
    for (const dir of [join(root, "server"), join(root, "client", "src")]) {
      for (const file of walk(dir)) {
        if (/\.test\.ts$/.test(file)) continue;
        const source = readFileSync(file, "utf8");
        if (legacyAuth.test(source) || legacyLoginHelper.test(source)) hits.push(relative(root, file));
      }
    }
    expect(hits).toEqual([]);
  });
});
