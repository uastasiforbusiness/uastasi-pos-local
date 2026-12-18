import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { initializeConfiguration } from "../../modules/configuracion/service";
import { appRouter } from "../../routers";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(path = ":memory:"): PosDbClient {
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T10:00:00.000Z",
  });
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-trpc-backup-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  return { client: createClient(dbPath), directory, dbPath };
}

function callerFor(client: PosDbClient, actor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("routers tRPC administrativos (F2-10)", () => {
  it("settings.get/list/set delega en Configuración y audita con command_id", async () => {
    const client = createClient();
    const caller = callerFor(client);

    expect((await caller.settings.get({ key: "tax.iva_rate" })).value).toBe(16);
    await expect(caller.settings.list({ category: "tax" })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "tax.iva_rate", category: "tax" }),
      ]),
    );

    await caller.settings.set({
      commandId: "cmd-setting-1",
      key: "tax.iva_rate",
      category: "tax",
      value: 8,
    });
    expect((await caller.settings.get({ key: "tax.iva_rate" })).value).toBe(8);
    const audit = client.connection
      .prepare("SELECT actor_id, command_id, new_value FROM audit_log WHERE module = 'settings' AND entity_id = 'tax.iva_rate'")
      .get() as { actor_id: string; command_id: string; new_value: string };
    expect(audit.actor_id).toBe(ADMIN.id);
    expect(audit.command_id).toBe("cmd-setting-1");
    expect(JSON.parse(audit.new_value)).toEqual({ value: 8 });

    await expect(
      caller.settings.get({ key: "tax.no_existe" }),
    ).rejects.toMatchObject({ cause: { code: "NOT_FOUND" } });
  });

  it("business.get/update, profile, featureFlags y onboarding delegan en Configuración", async () => {
    const client = createClient();
    const caller = callerFor(client);

    expect((await caller.business.get()).name).toBeTruthy();
    const updated = await caller.business.update({
      commandId: "cmd-biz-1",
      name: "La Recaída Bar",
      ivaRate: 8,
    });
    expect(updated).toMatchObject({ name: "La Recaída Bar", ivaRate: 8 });

    expect((await caller.business.profile.list()).length).toBe(4);
    // P-23: bar y cocina requieren impresora antes de activar el perfil/flag.
    await caller.printers.create({
      commandId: "cmd-print-bar",
      name: "Barra",
      ipAddress: "192.168.1.52",
      station: "bar",
      codepage: "PC858",
    });
    await caller.printers.create({
      commandId: "cmd-print-kitchen",
      name: "Cocina",
      ipAddress: "192.168.1.53",
      station: "kitchen",
      codepage: "PC858",
    });
    await caller.business.profile.set({ commandId: "cmd-profile-1", profileId: "bar" });
    expect((await caller.business.profile.list()).find(profile => profile.active)?.id).toBe("bar");

    const flags = await caller.business.featureFlags.list({ profileId: "bar" });
    expect(flags).toHaveLength(7);
    await caller.business.featureFlags.set({
      commandId: "cmd-flag-1",
      key: "kitchen.enabled",
      profileId: "bar",
      enabled: true,
    });
    expect(
      (await caller.business.featureFlags.list({ profileId: "bar" })).find(
        flag => flag.key === "kitchen.enabled",
      )?.enabled,
    ).toBe(true);
    expect(
      await caller.business.featureFlags.validate({
        key: "no.existe",
        profileId: "bar",
        enabled: true,
      }),
    ).toMatchObject({ valid: false });

    const onboarding = await caller.business.onboarding.status();
    expect(onboarding).toMatchObject({ completed: false, readOnly: false, noPrinterMode: false });
    expect(onboarding.checklist).toHaveLength(7);
    await caller.business.onboarding.completeStep({ commandId: "cmd-step-1", stepId: 1 });
    const afterStep = await caller.business.onboarding.status();
    expect(afterStep.checklist[0]).toMatchObject({ stepId: 1, completed: true });
    expect(afterStep.completed).toBe(false);
    await caller.business.onboarding.enableNoPrinterMode({
      commandId: "cmd-no-printer",
      reason: "Contingencia sin impresora",
    });
    await expect(
      caller.business.onboarding.enableNoPrinterMode({
        commandId: "cmd-no-printer-empty",
        reason: " ",
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
  });

  it("security.idleTimeouts y security.rateLimit leen/escriben settings", async () => {
    const client = createClient();
    const caller = callerFor(client);

    expect(await caller.security.idleTimeouts.get()).toEqual({
      cashier: 10,
      waiter: 10,
      kitchen: 15,
      admin: 10,
    });
    await caller.security.idleTimeouts.set({
      commandId: "cmd-idle-1",
      cashier: 12,
      waiter: 11,
      kitchen: 14,
      admin: 9,
    });
    expect(await caller.security.idleTimeouts.get()).toEqual({
      cashier: 12,
      waiter: 11,
      kitchen: 14,
      admin: 9,
    });
    await expect(
      caller.security.idleTimeouts.set({
        commandId: "cmd-idle-bad",
        cashier: 20,
        waiter: 10,
        kitchen: 15,
        admin: 10,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });

    expect(await caller.security.rateLimit.get()).toEqual({ socket: 5, ip: 20 });
    await caller.security.rateLimit.set({
      commandId: "cmd-rate-1",
      socket: 6,
      ip: 25,
    });
    expect(await caller.security.rateLimit.get()).toEqual({ socket: 6, ip: 25 });
  });

  it("audit.list/export/retention y fraudAlerts son solo lectura y delegan en Auditoría", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.settings.set({
      commandId: "cmd-audit-source",
      key: "tax.iva_rate",
      category: "tax",
      value: 16,
    });

    const entries = await caller.audit.list({ module: "settings", limit: 10 });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0]).toMatchObject({ module: "settings", entityId: "tax.iva_rate" });
    expect(entries[0]).not.toHaveProperty("actor_id");

    const exported = await caller.audit.export({ module: "settings" });
    expect(exported.fileUrl).toMatch(/^data:text\/csv/);
    expect(decodeURIComponent(exported.fileUrl)).toContain("tax.iva_rate");

    expect(await caller.audit.retention.get()).toEqual({ days: 365 });
    await caller.audit.retention.set({ commandId: "cmd-retention-1", days: 400 });
    expect(await caller.audit.retention.get()).toEqual({ days: 400 });
    await expect(
      caller.audit.retention.set({ commandId: "cmd-retention-bad", days: 90 }),
    ).rejects.toMatchObject({ cause: { code: "RETENTION_BELOW_MINIMUM" } });
    expect(await caller.audit.fraudAlerts.list()).toEqual([]);
  });

  it("reports thresholds/operational/audit respetan roles y delegan en Reportes", async () => {
    const client = createClient();
    const caller = callerFor(client);

    expect(await caller.reports.thresholds.get()).toEqual({
      laborTargetMin: 25,
      laborTargetMax: 35,
      lowStockDefault: 5,
    });
    await caller.reports.thresholds.set({
      commandId: "cmd-thresholds-1",
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
    });
    expect(await caller.reports.thresholds.get()).toEqual({
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
    });
    await expect(
      caller.reports.thresholds.set({
        commandId: "cmd-thresholds-bad",
        laborTargetMin: 40,
        laborTargetMax: 30,
        lowStockDefault: 4,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });

    const report = await caller.reports.operational.list({
      now: "2026-12-18T12:00:00.000Z",
    });
    expect(report).toMatchObject({
      approximate: true,
      salesCount: 0,
      revenueCents: 0,
      approximateProfitCents: 0,
      lowStock: [],
    });
    await expect(
      callerFor(client, CASHIER).reports.operational.list(),
    ).resolves.toMatchObject({ approximate: true });
    await expect(
      callerFor(client, CASHIER).reports.thresholds.set({
        commandId: "cmd-cashier-thresholds",
        laborTargetMin: 20,
        laborTargetMax: 30,
        lowStockDefault: 4,
      }),
    ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });

    const auditReport = await caller.reports.audit.list({ module: "settings" });
    expect(auditReport.total).toBeGreaterThan(0);
    expect(auditReport.entries[0]).toHaveProperty("createdAt");
  });

  it("network.status y network.health devuelven estado real", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.settings.set({
      commandId: "cmd-net-1",
      key: "network.host_ip",
      category: "network",
      value: "192.168.1.40",
    });

    const status = await caller.network.status();
    expect(status).toMatchObject({
      ip: "192.168.1.40",
      port: 3000,
      version: expect.any(String),
      build: expect.any(String),
    });
    expect(typeof status.uptime).toBe("number");
    expect(Array.isArray(await caller.network.stations())).toBe(true);

    const health = await caller.network.health();
    expect(health.db.ok).toBe(true);
    expect(health.printQueue).toMatchObject({ depth: 0 });
    expect(health.backups).toMatchObject({ count: 0 });
    await expect(
      callerFor(client, { id: "emp-kitchen", name: "Cocina", role: "kitchen" as const }).network.health(),
    ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
  });

  it("backups.schedule lee/escribe settings y backups.create es idempotente en archivo", async () => {
    const { client } = createFileClient();
    const caller = callerFor(client);

    expect(await caller.backups.schedule.get()).toEqual({
      intervalMinutes: 15,
      externalPath: "",
      closeOfShift: true,
    });
    await caller.backups.schedule.set({
      commandId: "cmd-schedule-1",
      intervalMinutes: 30,
      externalPath: "",
      closeOfShift: false,
    });
    expect(await caller.backups.schedule.get()).toEqual({
      intervalMinutes: 30,
      externalPath: "",
      closeOfShift: false,
    });

    const first = await caller.backups.create({ commandId: "cmd-backup-1" });
    expect(first.fileId).toMatch(/\.db$/);
    const replay = await caller.backups.create({ commandId: "cmd-backup-1" });
    expect(replay.fileId).toBe(first.fileId);
    const listed = await caller.backups.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.fileId).toBe(first.fileId);
  });
});
