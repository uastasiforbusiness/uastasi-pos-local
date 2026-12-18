import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { ConfiguracionEventEmitter, type ConfiguracionEvent } from "./events";
import {
  createPrinter,
  deactivatePrinter,
  getBusinessInfo,
  getSetting,
  initializeConfiguration,
  resolveProfileFeatureFlags,
  setActiveProfile,
  setFeatureFlag,
  setSetting,
  type MutationContext,
} from "./service";

const T1 = "2026-12-18T10:00:00.000Z";
const T2 = "2026-12-18T11:00:00.000Z";
const CONTEXT: MutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: T1,
  commandId: "cmd-cfg-1",
  deviceId: "server",
  ip: "192.168.1.10",
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  initializeConfiguration(client, CONTEXT);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Configuración (F2-06)", () => {
  it("aplica los defaults por perfil de docs/reglas.md §6.11", () => {
    const client = createClient();
    const expected: Record<string, Record<string, boolean>> = {
      restaurante: {
        "kitchen.enabled": true,
        "bar.enabled": true,
        "delivery.enabled": true,
        "pickup.enabled": true,
        "tables.enabled": true,
        "expo.enabled": true,
        "kds.enabled": true,
      },
      bar: {
        "kitchen.enabled": false,
        "bar.enabled": true,
        "delivery.enabled": false,
        "pickup.enabled": false,
        "tables.enabled": true,
        "expo.enabled": false,
        "kds.enabled": true,
      },
      taqueria: {
        "kitchen.enabled": true,
        "bar.enabled": false,
        "delivery.enabled": true,
        "pickup.enabled": true,
        "tables.enabled": false,
        "expo.enabled": false,
        "kds.enabled": true,
      },
      cafeteria: {
        "kitchen.enabled": true,
        "bar.enabled": true,
        "delivery.enabled": true,
        "pickup.enabled": true,
        "tables.enabled": true,
        "expo.enabled": true,
        "kds.enabled": true,
      },
    };

    for (const [profile, flags] of Object.entries(expected)) {
      expect(
        resolveProfileFeatureFlags(client.connection, profile as keyof typeof expected),
        profile,
      ).toEqual(flags);
    }
  });

  it("una escritura inválida revierte sin persistir ni auditar", () => {
    const client = createClient();
    const auditBefore = (
      client.connection.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
        count: number;
      }
    ).count;

    expect(() =>
      client.withTransaction(tx =>
        setSetting(tx, {
          ...CONTEXT,
          key: "tax.iva_rate",
          category: "tax",
          value: 150,
        }),
      ),
    ).toThrowError(/INVALID_INPUT/);
    expect(getSetting(client.connection, "tax.iva_rate")?.value).toBe(16);
    expect(
      (
        client.connection.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as {
          count: number;
        }
      ).count,
    ).toBe(auditBefore);

    expect(() =>
      client.withTransaction(tx =>
        setSetting(tx, {
          ...CONTEXT,
          key: "business.ticket_legend",
          category: "business",
          value: "Factura simplificada CFDI",
        }),
      ),
    ).toThrowError(/INVALID_INPUT/);
    expect(getSetting(client.connection, "business.ticket_legend")?.value).toBe(
      "Comprobante operativo no fiscal",
    );
  });

  it("business.name se guarda y se lee desde settings con auditoría anterior/nueva", () => {
    const client = createClient();
    const previousName = getBusinessInfo(client.connection).name;

    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONTEXT,
        key: "business.name",
        category: "business",
        value: "La Recaída Bar",
      }),
    );

    expect(getSetting(client.connection, "business.name")?.value).toBe("La Recaída Bar");
    expect(getBusinessInfo(client.connection).name).toBe("La Recaída Bar");

    const audit = client.connection
      .prepare("SELECT previous_value, new_value FROM audit_log WHERE module = 'settings' AND entity_id = 'business.name'")
      .get() as { previous_value: string; new_value: string };
    expect(JSON.parse(audit.previous_value)).toEqual({ value: previousName });
    expect(JSON.parse(audit.new_value)).toEqual({ value: "La Recaída Bar" });
  });

  it("emite settings:updated, featureFlags:updated, profile:changed y printers:updated", () => {
    const client = createClient();
    // P-23: configurar impresoras de las estaciones activas antes de cambiar de perfil.
    client.withTransaction(tx =>
      createPrinter(tx, { ...CONTEXT, name: "Cocina", ipAddress: "192.168.1.51", station: "kitchen", codepage: "PC858" }),
    );
    client.withTransaction(tx =>
      createPrinter(tx, { ...CONTEXT, name: "Barra", ipAddress: "192.168.1.52", station: "bar", codepage: "PC858" }),
    );
    const events: ConfiguracionEvent[] = [];
    const emitter = new ConfiguracionEventEmitter(event => events.push(event));

    client.withTransaction(tx =>
      setSetting(
        tx,
        { ...CONTEXT, key: "tax.iva_rate", category: "tax", value: 8 },
        { events: emitter },
      ),
    );
    client.withTransaction(tx =>
      setFeatureFlag(
        tx,
        {
          ...CONTEXT,
          key: "kitchen.enabled",
          profileId: "bar",
          enabled: true,
          commandId: "cmd-flag",
        },
        { events: emitter },
      ),
    );
    client.withTransaction(tx =>
      setActiveProfile(tx, { ...CONTEXT, profileId: "bar", commandId: "cmd-profile" }, {
        events: emitter,
      }),
    );
    const printer = client.withTransaction(tx =>
      createPrinter(
        tx,
        {
          ...CONTEXT,
          name: "Caja",
          ipAddress: "192.168.1.50",
          station: "cashier",
          codepage: "PC858",
          commandId: "cmd-printer",
        },
        { events: emitter },
      ),
    );
    client.withTransaction(tx =>
      deactivatePrinter(tx, { ...CONTEXT, printerId: printer.id, commandId: "cmd-printer-off" }, {
        events: emitter,
      }),
    );

    expect(events.map(event => event.type)).toEqual([
      "settings:updated",
      "featureFlags:updated",
      "profile:changed",
      "printers:updated",
      "printers:updated",
    ]);

    expect(events[0]?.payload).toMatchObject({
      key: "tax.iva_rate",
      category: "tax",
      actor: "emp-admin",
      deviceId: "server",
      commandId: "cmd-cfg-1",
      timestamp: T1,
    });
    expect((events[0]?.payload as { seq: number }).seq).toBeGreaterThan(0);

    expect(events[1]?.payload).toMatchObject({
      profileId: "bar",
      commandId: "cmd-flag",
      flags: {
        "kitchen.enabled": true,
        "bar.enabled": true,
        "delivery.enabled": false,
        "pickup.enabled": false,
        "tables.enabled": true,
        "expo.enabled": false,
        "kds.enabled": true,
      },
    });
    expect(events[2]?.payload).toMatchObject({
      newProfileId: "bar",
      commandId: "cmd-profile",
    });
    expect(events[3]?.payload).toMatchObject({
      printerId: printer.id,
      action: "create",
      commandId: "cmd-printer",
    });
    expect(events[4]?.payload).toMatchObject({
      printerId: printer.id,
      action: "deactivate",
      commandId: "cmd-printer-off",
    });
  });
});
