import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { appRouter } from "../../routers";
import {
  AUDIT_ARCHIVE_DIRECTORY,
  FRAUD_THRESHOLDS,
  auditArchiveFileName,
  auditArchiveRelativePath,
  buildAuditArchiveLine,
  createAuditService,
  exportAuditCsv,
  fraudSignals,
  parseRetentionDays,
} from "./service";
import { AuditRepo } from "./repo";
import { AuditService } from "./service";
import * as configuracionService from "../configuracion/service";

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const TS = "2026-12-18T10:00:00.000Z";
const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  clients.push(client);
  return client;
}

function callerFor(client: PosDbClient, actor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

function record(
  client: PosDbClient,
  input: Parameters<AuditService["record"]>[0],
  actor: { id: string; name: string } = ADMIN,
) {
  return createAuditService(client.connection, {
    actorId: actor.id,
    actorName: actor.name,
    deviceId: "caja-01",
    ip: "192.168.1.10",
  }).record({ createdAt: TS, ...input });
}

afterEach(() => {
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
});

describe("F3-06 — retención, CSV, señales de fraude y visor", () => {
  it("P-26: retention_days < 365 devuelve RETENTION_BELOW_MINIMUM", async () => {
    const client = createClient();
    const caller = callerFor(client);

    await expect(
      caller.audit.retention.set({ commandId: "cmd-ret-low", days: 364 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      cause: { code: "RETENTION_BELOW_MINIMUM" },
    });
    expect(() => parseRetentionDays(90)).toThrowError(
      expect.objectContaining({ code: "RETENTION_BELOW_MINIMUM" }),
    );
    expect(() =>
      client.withTransaction(tx =>
        configuracionService.setSetting(tx, {
          actorId: ADMIN.id,
          actorName: ADMIN.name,
          updatedAt: TS,
          commandId: "cmd-config-low",
          key: "security.audit_retention_days",
          category: "security",
          value: 90,
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "RETENTION_BELOW_MINIMUM" }));
  });

  it("P-26: retention_days = 365 y superiores se guardan", async () => {
    const client = createClient();
    const caller = callerFor(client);

    await expect(caller.audit.retention.set({ commandId: "cmd-ret-365", days: 365 })).resolves.toEqual({
      ok: true,
    });
    expect(await caller.audit.retention.get()).toEqual({ days: 365 });
    await caller.audit.retention.set({ commandId: "cmd-ret-400", days: 400 });
    expect(await caller.audit.retention.get()).toEqual({ days: 400 });
  });

  it("exportCsv del admin no contiene pin, pin_hash, token ni activation_code", async () => {
    const client = createClient();
    const caller = callerFor(client);
    const row = record(client, {
      module: "personal",
      entity: "employees",
      entityId: "emp-9",
      action: "update",
      detail: "Actualización de expediente",
      previousValue: { name: "Anterior", pin: "1234", pin_hash: "scrypt2:old:hash" },
      newValue: { name: "Nuevo", token: "tok-secreto", activation_code: "ACT-999" },
      commandId: "cmd-csv-secrets",
    });

    const exported = await caller.audit.exportCsv({ from: "2026-12-18", to: "2026-12-18" });
    expect(exported.count).toBe(1);
    expect(exported.fileUrl).toMatch(/^data:text\/csv/);
    const csv = decodeURIComponent(exported.fileUrl.replace(/^data:text\/csv;charset=utf-8,/, ""));

    expect(csv.split("\n")[0]).toBe(
      "timestamp,actor,action,module,entity_type,entity_id,detail_json",
    );
    expect(csv).toContain(row.actor_name);
    expect(csv).toContain("personal");
    expect(csv).toContain("Anterior");
    expect(csv).toContain("Nuevo");
    for (const forbidden of [
      "pin",
      "pin_hash",
      "token",
      "activation_code",
      "1234",
      "scrypt2:old:hash",
      "tok-secreto",
      "ACT-999",
    ]) {
      expect(csv.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
  });

  it("P-30: CSV con actor, módulo y valores anterior/nuevo sin PIN ni hash", () => {
    const client = createClient();
    record(client, {
      module: "personal",
      entity: "employees",
      entityId: "emp-2",
      action: "update",
      previousValue: { name: "Antes", pin: "9087", pin_hash: "scrypt2:salt:secreto" },
      newValue: { name: "Después", pin: "2468", pin_hash: "scrypt2:salt:nuevo" },
      commandId: "cmd-p30",
    });

    const { csv, count } = exportAuditCsv(client.connection, { module: "personal" });
    expect(count).toBe(1);
    expect(csv).toContain("Admin");
    expect(csv).toContain("personal");
    expect(csv).toContain("Antes");
    expect(csv).toContain("Después");
    for (const secret of ["9087", "2468", "scrypt2:salt:secreto", "scrypt2:salt:nuevo", "pin", "pin_hash"]) {
      expect(csv.toLowerCase(), secret).not.toContain(secret.toLowerCase());
    }
  });

  it("exportCsv y las consultas de auditoría son solo admin", async () => {
    const client = createClient();
    const cashier = callerFor(client, CASHIER);
    const admin = callerFor(client);

    for (const call of [
      cashier.audit.list({}),
      cashier.audit.exportCsv({}),
      cashier.audit.fraudSignals({}),
    ]) {
      await expect(call).rejects.toMatchObject({
        code: "FORBIDDEN",
        cause: { code: "PERMISSION_DENIED" },
      });
    }

    await expect(admin.audit.list({})).resolves.toEqual(expect.any(Array));
    await expect(admin.audit.exportCsv({})).resolves.toMatchObject({
      fileUrl: expect.stringMatching(/^data:text\/csv/),
    });
    await expect(admin.audit.fraudSignals({})).resolves.toEqual(expect.any(Array));
  });

  it("fraudSignals detecta cancelación con motivo sospechoso y referencia la entrada", async () => {
    const client = createClient();
    const row = record(
      client,
      {
        module: "comandas",
        entity: "order",
        entityId: "ord-1",
        action: "status",
        previousValue: { status: "pending" },
        newValue: { status: "cancelled", status_seq: 1 },
        reason: "prueba interna",
      },
      { id: "emp-waiter", name: "Mesero" },
    );

    const signals = await callerFor(client).audit.fraudSignals({ from: "2026-12-18", to: "2026-12-18" });
    expect(signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "cancellation_suspicious_reason",
          severity: "high",
          entryIds: [row.id],
          actorId: "emp-waiter",
        }),
      ]),
    );
  });

  it("fraudSignals detecta diferencia de caja > umbral y no alerta diferencias pequeñas", async () => {
    const client = createClient();
    const alertRow = record(
      client,
      {
        module: "caja",
        entity: "shift",
        entityId: "shift-1",
        action: "close",
        newValue: { status: "closed", counted_cash_cents: 115_000, expected_cash_cents: 100_000, difference_cents: 15_000 },
      },
      { id: "emp-cash", name: "Cajera" },
    );
    record(
      client,
      {
        module: "caja",
        entity: "shift",
        entityId: "shift-2",
        action: "close",
        newValue: { status: "closed", counted_cash_cents: 101_000, expected_cash_cents: 100_000, difference_cents: 1_000 },
      },
      { id: "emp-cash", name: "Cajera" },
    );

    const signals = fraudSignals(client.connection, {
      from: "2026-12-18",
      to: "2026-12-18",
      thresholds: { repeatedCancellations: 99, repeatedInventoryAdjustments: 99, repeatedDiscounts: 99 },
    });
    const cash = signals.filter(signal => signal.type === "cash_difference");
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({
      type: "cash_difference",
      entryIds: [alertRow.id],
      metadata: expect.objectContaining({
        differenceCents: 15_000,
        expectedCents: 100_000,
        thresholdCents: FRAUD_THRESHOLDS.cashDifferenceCents,
        thresholdPercent: FRAUD_THRESHOLDS.cashDifferencePercent,
      }),
    });
  });

  it("fraudSignals detecta ajuste negativo grande de inventario", async () => {
    const client = createClient();
    const row = record(
      client,
      {
        module: "inventario",
        entity: "inventory_movement",
        entityId: "prod-1",
        action: "adjustment",
        previousValue: { stock: 30 },
        newValue: { stock: 5, qty: -25 },
        reason: "Merma",
      },
      { id: "emp-kitchen", name: "Cocina" },
    );

    const signals = await callerFor(client).audit.fraudSignals({});
    expect(signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "inventory_negative_adjustment",
          entryIds: [row.id],
          metadata: expect.objectContaining({ qty: -25, negativeUnits: 25 }),
        }),
      ]),
    );
  });

  it("fraudSignals detecta descuento anómalo por monto o porcentaje", async () => {
    const client = createClient();
    const row = record(
      client,
      {
        module: "ventas",
        entity: "sale",
        entityId: "sale-1",
        action: "discount",
        newValue: { discount_cents: 10_000, total_cents: 20_000 },
        reason: "Cortesía",
      },
      { id: "emp-cash", name: "Cajera" },
    );

    const signals = await callerFor(client).audit.fraudSignals({});
    expect(signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "discount_anomalous",
          entryIds: [row.id],
          metadata: expect.objectContaining({
            discountCents: 10_000,
            totalCents: 20_000,
          }),
        }),
      ]),
    );
  });

  it("audit.list filtra por actor, action, module y entity_type con paginación", async () => {
    const client = createClient();
    record(
      client,
      {
        module: "caja",
        entity: "shift",
        entityId: "s-1",
        action: "open",
        createdAt: "2026-12-18T09:00:00.000Z",
      },
      { id: "emp-a", name: "Ana" },
    );
    record(
      client,
      {
        module: "caja",
        entity: "shift",
        entityId: "s-2",
        action: "open",
        createdAt: "2026-12-18T10:00:00.000Z",
      },
      { id: "emp-a", name: "Ana" },
    );
    record(
      client,
      {
        module: "ventas",
        entity: "sale",
        entityId: "v-1",
        action: "create",
        createdAt: "2026-12-18T11:00:00.000Z",
      },
      { id: "emp-b", name: "Beto" },
    );

    const caller = callerFor(client);
    const filtered = await caller.audit.list({
      actor_id: "emp-a",
      action: "open",
      module: "caja",
      entity_type: "shift",
      limit: 1,
      offset: 1,
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({ actorId: "emp-a", entityId: "s-1", module: "caja" });

    const nested = await caller.audit.list({
      filters: { actor_id: "emp-b", entity_type: "sale", module: "ventas", action: "create" },
    });
    expect(nested).toHaveLength(1);
    expect(nested[0]).toMatchObject({ actorId: "emp-b", entityId: "v-1" });
  });

  it("es append-only: no hay endpoints update/delete/purge de audit_log", () => {
    const procedures = (
      appRouter as unknown as { _def: { procedures: Record<string, unknown> } }
    )._def.procedures;
    const auditProcedures = Object.keys(procedures).filter(key => key.startsWith("audit."));
    expect(auditProcedures.length).toBeGreaterThan(0);
    expect(auditProcedures.some(key => /(update|delete|remove|purge|clear)/i.test(key))).toBe(false);
    expect("update" in new AuditRepo(createClient().connection)).toBe(false);
    expect("delete" in new AuditRepo(createClient().connection)).toBe(false);
  });

  it("define la estructura archive/audit-YYYYMM.jsonl y redacta al archivar", () => {
    expect(auditArchiveFileName("2026-12-18T10:00:00.000Z")).toBe("audit-202612.jsonl");
    expect(auditArchiveRelativePath("2026-12-18T10:00:00.000Z")).toBe(
      `${AUDIT_ARCHIVE_DIRECTORY}/audit-202612.jsonl`,
    );
    const client = createClient();
    const row = record(client, {
      module: "personal",
      entity: "employees",
      entityId: "emp-1",
      action: "update",
      previousValue: { pin: "1234", name: "Antes" },
      newValue: { token: "tok", name: "Después" },
    });
    const line = buildAuditArchiveLine(row);
    expect(line).toContain(row.id);
    expect(line.toLowerCase()).not.toContain("pin");
    expect(line.toLowerCase()).not.toContain("token");
    expect(line).toContain("Después");
  });

  it("las señales de fraude aplican umbrales de frecuencia por empleado", () => {
    const client = createClient();
    for (let i = 0; i < FRAUD_THRESHOLDS.repeatedCancellations; i += 1) {
      record(
        client,
        {
          module: "comandas",
          entity: "order",
          entityId: `ord-${i}`,
          action: "status",
          newValue: { status: "cancelled", status_seq: 1 },
          reason: "Cliente canceló",
          createdAt: `2026-12-18T10:0${i}:00.000Z`,
        },
        { id: "emp-waiter", name: "Mesero" },
      );
    }
    const signals = fraudSignals(client.connection, { from: "2026-12-18", to: "2026-12-18" });
    expect(signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "cancellation_frequent_actor",
          actorId: "emp-waiter",
          entryIds: expect.arrayContaining([expect.any(String)]),
        }),
      ]),
    );
    const frequent = signals.find(signal => signal.type === "cancellation_frequent_actor");
    expect(frequent?.entryIds).toHaveLength(FRAUD_THRESHOLDS.repeatedCancellations);
  });
});
