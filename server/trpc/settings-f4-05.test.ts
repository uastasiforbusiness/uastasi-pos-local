import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { authenticate, hashSessionToken } from "../modules/acceso/service";
import { initializeConfiguration } from "../modules/configuracion/service";
import { hashPin } from "../modules/personal/service";
import { runAutomaticBackupWithRetry } from "../modules/respaldos/service";
import {
  registerConnectedStation,
  resetConnectedStations,
} from "../modules/tiempo-real/service";
import { appRouter } from "../routers";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };

const clients: PosDbClient[] = [];
const directories: string[] = [];

function createClient(path = ":memory:"): PosDbClient {
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  const insertEmployee = client.connection.prepare(
    `INSERT OR IGNORE INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
  );
  insertEmployee.run(
    ADMIN.id,
    ADMIN.name,
    ADMIN.role,
    hashPin("1234"),
    "2026-12-18T09:00:00.000Z",
    "2026-12-18T09:00:00.000Z",
  );
  insertEmployee.run(
    CASHIER.id,
    CASHIER.name,
    CASHIER.role,
    hashPin("2222"),
    "2026-12-18T09:00:00.000Z",
    "2026-12-18T09:00:00.000Z",
  );
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T09:00:00.000Z",
  });
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify("2026-12-18T09:00:00.000Z"));
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.no_printer_mode'")
    .run(JSON.stringify(true));
  clients.push(client);
  return client;
}

function createFileClient() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-f4-05-"));
  directories.push(directory);
  const dbPath = join(directory, "pos.local.db");
  return { client: createClient(dbPath), directory, dbPath };
}

function callerFor(client: PosDbClient, actor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

function source(relative: string): string {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

afterEach(() => {
  resetConnectedStations();
  for (const client of clients.splice(0)) {
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("F4-05 Settings 15 secciones — APIs tRPC y persistencia", () => {
  it("1. Negocio guarda y persiste identidad, IVA y leyenda", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.business.update({
      commandId: "cmd-biz-1",
      name: "Bar La Prueba",
      rfc: "ABC123456AB1",
      address: "Calle 1",
      phone: "555-0101",
      ticketLegend: "Comprobante operativo no fiscal",
      ivaRate: 8,
      currency: "MXN",
    });
    expect(await caller.business.get()).toMatchObject({
      name: "Bar La Prueba",
      rfc: "ABC123456AB1",
      address: "Calle 1",
      phone: "555-0101",
      ticketLegend: "Comprobante operativo no fiscal",
      ivaRate: 8,
      currency: "MXN",
    });
  });

  it("2. Perfil y feature flags persisten el override por perfil", async () => {
    const client = createClient();
    const caller = callerFor(client);
    const state = await caller.business.profile.state();
    expect(state.profiles).toHaveLength(4);
    await caller.business.featureFlags.set({
      commandId: "cmd-flag-1",
      key: "delivery.enabled",
      profileId: "restaurante",
      enabled: false,
    });
    const flags = await caller.business.featureFlags.list({ profileId: "restaurante" });
    expect(flags.find(flag => flag.key === "delivery.enabled")?.enabled).toBe(false);
  });

  it("5. Personal crea empleado, conserva PIN de sólo escritura y lista asistencia", async () => {
    const client = createClient();
    const caller = callerFor(client);
    const created = await caller.employees.create({
      commandId: "cmd-staff-1",
      name: "Mesero Nuevo",
      role: "waiter",
      pin: "4321",
      rateCentsPerHour: 2500,
      hireDate: "2026-01-15",
    });
    expect(created).toMatchObject({
      name: "Mesero Nuevo",
      role: "waiter",
      rateCentsPerHour: 2500,
      active: true,
    });
    expect(JSON.stringify(created)).not.toMatch(/pin|4321/i);
    await caller.employees.update({
      commandId: "cmd-staff-2",
      id: created.id,
      pin: "9876",
      rateCentsPerHour: 3000,
    });
    const listed = await caller.employees.list({});
    const updated = listed.find(employee => employee.id === created.id);
    expect(updated?.rateCentsPerHour).toBe(3000);
    expect(JSON.stringify(listed)).not.toMatch(/pin_hash|9876|4321/);
    expect(Array.isArray(await caller.employees.attendance.list())).toBe(true);
  });

  it("8. Delivery guarda zonas, fee en centavos y baja lógica", async () => {
    const client = createClient();
    const caller = callerFor(client);
    const zone = await caller.delivery.deliveryZones.create({
      commandId: "cmd-del-1",
      name: "Centro",
      feeCents: 5000,
      promisedMinutes: 30,
    });
    expect(zone).toMatchObject({ name: "Centro", feeCents: 5000, promisedMinutes: 30, active: true });
    await caller.delivery.deliveryZones.update({
      commandId: "cmd-del-2",
      id: zone.id,
      feeCents: 6000,
    });
    await caller.delivery.deliveryZones.deactivate({ commandId: "cmd-del-3", id: zone.id });
    const zones = await caller.delivery.deliveryZones.list();
    expect(zones.find(item => item.id === zone.id)).toMatchObject({
      feeCents: 6000,
      active: false,
    });
  });

  it("9. Pagos actualiza métodos en lote y valida que exista método", async () => {
    const client = createClient();
    client.connection
      .prepare(
        `INSERT OR IGNORE INTO payment_methods (id, code, name, requires_change, opens_drawer, active, updated_by, updated_at)
         VALUES ('pm-cash', 'cash', 'Efectivo', 1, 1, 1, ?, ?)`,
      )
      .run(ADMIN.id, "2026-12-18T09:00:00.000Z");
    const caller = callerFor(client);
    await caller.payments.paymentMethods.save({
      commandId: "cmd-pay-1",
      methods: [{ id: "pm-cash", active: false, opensDrawer: true, requiresChange: false }],
    });
    const methods = await caller.payments.paymentMethods.list();
    expect(methods.find(method => method.id === "pm-cash")).toMatchObject({
      active: false,
      opensDrawer: true,
      requiresChange: false,
    });
    await expect(
      caller.payments.paymentMethods.save({
        commandId: "cmd-pay-2",
        methods: [{ id: "pm-inexistente", active: true }],
      }),
    ).rejects.toMatchObject({ cause: { code: "NOT_FOUND" } });
  });

  it("9b. Apertura manual del cajón exige motivo y falla claro sin impresora de caja", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await expect(
      (caller.printers.openDrawer as unknown as (input: Record<string, unknown>) => Promise<unknown>)({
        commandId: "cmd-drawer-empty",
        reason: "   ",
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.printers.openDrawer({ commandId: "cmd-drawer-no-printer", reason: "Cambio" }),
    ).rejects.toMatchObject({ cause: { code: "NOT_FOUND" } });
  });

  it("10. Seguridad persiste idle por rol, rate limit, revisión de cuentas y revoca sesiones", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.security.idleTimeouts.set({
      commandId: "cmd-sec-1",
      cashier: 7,
      waiter: 8,
      kitchen: 12,
      admin: 9,
    });
    expect(await caller.security.idleTimeouts.get()).toEqual({
      cashier: 7,
      waiter: 8,
      kitchen: 12,
      admin: 9,
    });
    await caller.security.rateLimit.set({ commandId: "cmd-sec-2", socket: 3, ip: 9 });
    expect(await caller.security.rateLimit.get()).toEqual({ socket: 3, ip: 9 });
    await caller.security.accountReview.set({ commandId: "cmd-sec-3", date: "2027-06-30" });
    expect(await caller.security.accountReview.get()).toEqual({ date: "2027-06-30" });

    client.withTransaction(tx =>
      authenticate(
        tx,
        { updatedAt: "2026-12-18T10:00:00.000Z", deviceId: "caja-1", commandId: "cmd-login-1" },
        { pin: "2222" },
      ),
    );
    const sessions = await caller.security.sessions.list();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ employeeName: "Cajera", role: "cashier", deviceId: "caja-1" });
    expect(JSON.stringify(sessions)).not.toMatch(/token_hash|token/i);
    const revoked = await caller.security.sessions.revoke({ commandId: "cmd-revoke-1" });
    expect(revoked.revoked).toBe(1);
    expect(await caller.security.sessions.list()).toHaveLength(0);
    const row = client.connection
      .prepare("SELECT revoked_at, revoked_reason FROM sessions LIMIT 1")
      .get() as { revoked_at: string | null; revoked_reason: string | null };
    expect(row.revoked_at).not.toBeNull();
    expect(row.revoked_reason).toBe("logout");
  });

  it("11. Caja guarda fondo, redondeo y motivos y expone historial de cortes", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.cash.settings.set({
      commandId: "cmd-cash-1",
      minimumOpeningCents: 50000,
      cashRoundingCents: 100,
      movementTypes: ["Retiro", "Depósito"],
    });
    expect(await caller.cash.settings.get()).toEqual({
      minimumOpeningCents: 50000,
      cashRoundingCents: 100,
      movementTypes: ["Retiro", "Depósito"],
    });
    expect(await caller.cash.shifts()).toEqual([]);
  });

  it("12. Auditoría guarda retención, filtra entradas y exporta CSV sin secretos", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.audit.retention.set({ commandId: "cmd-ret-1", days: 400 });
    expect(await caller.audit.retention.get()).toEqual({ days: 400 });
    await caller.employees.create({
      commandId: "cmd-audit-emp",
      name: "Auditado",
      role: "waiter",
      pin: "7654",
    });
    const entries = await caller.audit.list({ module: "personal" });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every(entry => entry.module === "personal")).toBe(true);
    expect(JSON.stringify(entries)).not.toContain("7654");
    const csv = await caller.audit.exportCsv({ module: "personal" });
    expect(csv.fileUrl).toMatch(/^data:text\/csv/);
    expect(csv.csv).not.toContain("7654");
    expect(csv.csv).not.toContain("pin_hash");
    expect(await caller.audit.fraudAlerts.list()).toEqual([]);
  });

  it("13. Reportes guarda umbrales, consulta operativo y exporta CSV con utilidad aproximada", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.reports.thresholds.set({
      commandId: "cmd-rep-1",
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
    });
    expect(await caller.reports.thresholds.get()).toEqual({
      laborTargetMin: 20,
      laborTargetMax: 30,
      lowStockDefault: 4,
    });
    const operational = await caller.reports.operational.list({
      now: "2026-12-18T12:00:00.000Z",
    });
    expect(operational).toMatchObject({
      approximate: true,
      approximateProfitLabel: "Utilidad aproximada",
      salesCount: 0,
      revenueCents: 0,
    });
    const operationalCsv = await caller.reports.operational.csv({
      now: "2026-12-18T12:00:00.000Z",
    });
    expect(operationalCsv.fileName).toBe("reporte-operativo.csv");
    expect(operationalCsv.csv).toContain("utilidad_aproximada_centavos");
    const auditCsv = await caller.reports.audit.csv({ module: "settings", limit: 50 });
    expect(auditCsv.fileName).toBe("reporte-auditoria.csv");
    expect(auditCsv.csv).not.toContain("pin_hash");
  });

  it("14. Red muestra estaciones conectadas por socket y health real", async () => {
    const client = createClient();
    const caller = callerFor(client);
    await caller.settings.set({
      commandId: "cmd-net-1",
      key: "network.host_ip",
      category: "network",
      value: "192.168.1.40",
    });
    const status = await caller.network.status();
    expect(status).toMatchObject({ ip: "192.168.1.40", port: 3000 });

    registerConnectedStation({
      id: "sock-caja-1",
      name: "Cajera",
      role: "cashier",
      station: null,
      ipAddress: "192.168.1.20",
      connectedAt: "2026-12-18T12:00:00.000Z",
      lastActivityAt: "2026-12-18T12:01:00.000Z",
    });
    const stations = await caller.network.stations();
    expect(stations).toHaveLength(1);
    expect(stations[0]).toMatchObject({
      id: "sock-caja-1",
      name: "Cajera",
      role: "cashier",
      ipAddress: "192.168.1.20",
    });
    expect(JSON.stringify(stations)).not.toMatch(/token/i);
    const health = await caller.network.health();
    expect(health.db.ok).toBe(true);
    expect(health.printQueue).toMatchObject({ depth: 0 });
    expect(health.backups).toMatchObject({ count: 0 });
  });

  it("15. Respaldos guarda política, crea respaldo manual y muestra estado automático", async () => {
    const { client } = createFileClient();
    const caller = callerFor(client);
    await caller.backups.schedule.set({
      commandId: "cmd-sched-1",
      intervalMinutes: 30,
      externalPath: "",
      closeOfShift: false,
    });
    expect(await caller.backups.schedule.get()).toEqual({
      intervalMinutes: 30,
      externalPath: "",
      closeOfShift: false,
    });
    const statusBefore = await caller.backups.status();
    expect(statusBefore).toMatchObject({
      intervalMinutes: 30,
      closeOfShift: false,
      autoEnabled: true,
    });
    expect(statusBefore.lastAutoAt).toBeNull();

    await runAutomaticBackupWithRetry(client, {
      now: "2026-12-18T12:00:00.000Z",
      retryDelaysMs: [],
      wait: async () => undefined,
    });
    const statusAfter = await caller.backups.status();
    expect(statusAfter.lastAutoAt).toBe("2026-12-18T12:00:00.000Z");
    expect(statusAfter.lastAutoFileId).toMatch(/^auto-/);

    const manual = await caller.backups.create({ commandId: "cmd-backup-manual" });
    expect(manual.fileId).toMatch(/\.db$/);
    const listed = await caller.backups.list();
    expect(listed.some(entry => entry.fileId === manual.fileId)).toBe(true);
  });

  it("16. Restore exige motivo y confirmación RESTORE, invalida sesiones y audita el motivo", async () => {
    const { client, dbPath } = createFileClient();
    const caller = callerFor(client);
    const originalName = (await caller.business.get()).name;
    await caller.business.update({ commandId: "cmd-biz-pre", name: "Nombre previo al respaldo" });
    client.withTransaction(tx =>
      authenticate(
        tx,
        { updatedAt: "2026-12-18T12:00:00.000Z", deviceId: "caja-1", commandId: "cmd-login-restore" },
        { pin: "2222" },
      ),
    );
    const backup = await caller.backups.create({ commandId: "cmd-backup-restore" });
    await caller.business.update({ commandId: "cmd-biz-after", name: "Nombre posterior" });

    await expect(
      caller.backups.restore({ commandId: "cmd-restore-no-reason", fileId: backup.fileId } as never),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.backups.restore({
        commandId: "cmd-restore-bad-confirm",
        fileId: backup.fileId,
        reason: "Prueba",
        confirmation: "restaurar",
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });

    await expect(
      caller.backups.restore({
        commandId: "cmd-restore-ok",
        fileId: backup.fileId,
        reason: "Prueba integral de restauración",
        confirmation: "RESTORE",
      }),
    ).resolves.toEqual({ ok: true });

    const reopened = openDatabase(dbPath);
    clients.push(reopened);
    const business = reopened.connection
      .prepare("SELECT value FROM settings WHERE key = 'business.name'")
      .get() as { value: string };
    expect(JSON.parse(business.value)).toBe("Nombre previo al respaldo");
    expect(originalName).toBeTruthy();
    const session = reopened.connection
      .prepare("SELECT revoked_at, revoked_reason FROM sessions LIMIT 1")
      .get() as { revoked_at: string | null; revoked_reason: string | null };
    expect(session.revoked_at).not.toBeNull();
    expect(session.revoked_reason).toBe("backup_restore");
    const restoreAudit = reopened.connection
      .prepare("SELECT action, reason FROM audit_log WHERE module = 'respaldos' AND action = 'restore'")
      .get() as { action: string; reason: string | null };
    expect(restoreAudit).toEqual({
      action: "restore",
      reason: "Prueba integral de restauración",
    });
  });

  it("17. Guard por rol: cajero no accede a secciones administrativas de Settings", async () => {
    const client = createClient();
    const caller = callerFor(client, CASHIER);
    const denied = [
      () => caller.business.get(),
      () => caller.employees.list({}),
      () => caller.delivery.deliveryZones.list(),
      () => caller.payments.paymentMethods.list(),
      () => caller.security.sessions.list(),
      () => caller.cash.settings.get(),
      () => caller.audit.list(),
      () => caller.reports.thresholds.get(),
      () => caller.network.stations(),
      () => caller.backups.list(),
      () => caller.settings.list(),
    ];
    for (const call of denied) {
      await expect(call()).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
    }
    // El cajero conserva el reporte operativo read-only que Reportes permite.
    await expect(
      callerFor(client, CASHIER).reports.operational.list({ now: "2026-12-18T12:00:00.000Z" }),
    ).resolves.toMatchObject({ approximate: true });
  });

  it("18. Validaciones inválidas responden error claro sin mutar", async () => {
    const client = createClient();
    const caller = callerFor(client);
    const before = await caller.business.get();
    await expect(
      caller.business.update({ commandId: "cmd-inv-tax", ivaRate: 101 }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    expect(await caller.business.get()).toEqual(before);

    await expect(
      caller.employees.create({ commandId: "cmd-inv-pin", name: "X", role: "waiter", pin: "12" }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.delivery.deliveryZones.create({
        commandId: "cmd-inv-fee",
        name: "Mal",
        feeCents: -1,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.security.idleTimeouts.set({
        commandId: "cmd-inv-idle",
        cashier: 4,
        waiter: 10,
        kitchen: 15,
        admin: 10,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.cash.settings.set({
        commandId: "cmd-inv-round",
        minimumOpeningCents: 0,
        cashRoundingCents: 20 as never,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.reports.thresholds.set({
        commandId: "cmd-inv-rep",
        laborTargetMin: 40,
        laborTargetMax: 30,
        lowStockDefault: 5,
      }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
    await expect(
      caller.backups.schedule.set({ commandId: "cmd-inv-backup", intervalMinutes: 0 }),
    ).rejects.toMatchObject({ cause: { code: "INVALID_INPUT" } });
  });

  it("19. Cambiar idle_minutes afecta nuevas sesiones y conserva el valor de las existentes", async () => {
    const client = createClient();
    const existing = client.withTransaction(tx =>
      authenticate(
        tx,
        { updatedAt: "2026-12-18T10:00:00.000Z", deviceId: "caja-1", commandId: "cmd-ses-old" },
        { pin: "2222" },
      ),
    );
    expect(existing.idleMinutes).toBe(10);

    const caller = callerFor(client);
    await caller.security.idleTimeouts.set({
      commandId: "cmd-ses-settings",
      cashier: 7,
      waiter: 10,
      kitchen: 15,
      admin: 10,
    });
    const fresh = client.withTransaction(tx =>
      authenticate(
        tx,
        { updatedAt: "2026-12-18T10:01:00.000Z", deviceId: "caja-2", commandId: "cmd-ses-new" },
        { pin: "2222" },
      ),
    );
    expect(fresh.idleMinutes).toBe(7);

    const existingRow = client.connection
      .prepare("SELECT idle_minutes FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(existing.token)) as { idle_minutes: number };
    const freshRow = client.connection
      .prepare("SELECT idle_minutes FROM sessions WHERE token_hash = ?")
      .get(hashSessionToken(fresh.token)) as { idle_minutes: number };
    expect(existingRow.idle_minutes).toBe(10);
    expect(freshRow.idle_minutes).toBe(7);
  });

  it("20. Accesibilidad: navegación por teclado, foco visible, labels y Esc en modales", () => {
    const index = source("client/src/pages/Settings/index.tsx");
    expect(index).toContain("Saltar al contenido");
    expect(index).toContain('aria-current={active ? "page" : undefined}');
    expect(index).toContain("focus-visible:ring-2");
    expect(index).toContain("ArrowDown");
    expect(index).toContain('event.key === "Escape"');
    expect(index).toContain('aria-label="Contenido de configuración"');

    const confirm = source("client/src/pages/Settings/components/ConfirmAction.tsx");
    expect(confirm).toContain("AlertDialog");
    expect(confirm).toContain("requireReason");
    expect(confirm).toContain("aria-required");
    expect(source("client/src/pages/Settings/components/FormField.tsx")).toContain("htmlFor={id}");

    const backups = source("client/src/pages/Settings/sections/BackupsSection.tsx");
    expect(backups).toContain('requireText="RESTORE"');
    expect(backups).toContain("requireReason");
    expect(backups).toContain("Motivo de la restauración");

    for (const section of [
      "BusinessSection.tsx",
      "StaffSection.tsx",
      "DeliverySection.tsx",
      "SecuritySection.tsx",
      "CashSection.tsx",
      "AuditSection.tsx",
      "ReportsSection.tsx",
      "BackupsSection.tsx",
    ]) {
      const file = source(`client/src/pages/Settings/sections/${section}`);
      expect(file, section).toContain("<FormField");
    }
    expect(source("client/src/pages/Settings/sections/PaymentsSection.tsx")).toContain("<Label");
    expect(source("client/src/pages/Settings/sections/NetworkSection.tsx")).toContain("Estaciones conectadas");
  });

  it("21. Socket registra la estación declarada y la da de baja al desconectar", () => {
    const socketServer = source("server/pos/socketServer.ts");
    expect(socketServer).toContain("socket.data.station = socketStation(socket)");
    expect(socketServer).toContain("registerConnectedStation({");
    expect(socketServer).toContain("unregisterConnectedStation(socket.id)");
    expect(socketServer).toContain("station: socket.data.station ?? null");
    expect(source("server/trpc/routers/network.ts")).toContain("listConnectedStations()");
  });
});
