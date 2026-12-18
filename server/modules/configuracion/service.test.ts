import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  BUSINESS_PROFILES,
  DEFAULT_FEATURE_FLAGS,
} from "../../../shared/feature-flags";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import {
  ConfiguracionError,
  createPrinter,
  getActiveProfile,
  getBusinessInfo,
  getSetting,
  initializeConfiguration,
  listBusinessProfiles,
  listFeatureFlagEntries,
  listFeatureFlags,
  resolveProfileFeatureFlags,
  setActiveProfile,
  setFeatureFlag,
  setSetting,
  validateFeatureFlag,
  type MutationContext,
} from "./service";

const clients: PosDbClient[] = [];

const CONTEXT: MutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: "2026-12-17T20:00:00.000Z",
};

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  initializeConfiguration(client, CONTEXT);
  clients.push(client);
  return client;
}

function auditCount(client: PosDbClient, module = "settings"): number {
  const row = client.connection
    .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE module = ?")
    .get(module) as { count: number };
  return row.count;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("configuración base (F0-07)", () => {
  it("siembra 4 perfiles, 7 flags × 4 perfiles y los settings default", () => {
    const client = createClient();

    expect(listBusinessProfiles(client.connection)).toHaveLength(4);
    expect(getActiveProfile(client.connection)?.id).toBe("restaurante");
    expect(listFeatureFlags(client.connection)).toHaveLength(28);
    expect(getBusinessInfo(client.connection).name).toBe(DEFAULT_SETTINGS.business.name);
    expect(getSetting(client.connection, "tax.iva_rate")?.value).toBe(16);
    expect(getSetting(client.connection, "print.cut_mode")?.value).toBe("partial");
    expect(getSetting(client.connection, "migration.v2_completed_at")?.value).toBeNull();
  });

  it("el seed es idempotente y no pisa overrides", () => {
    const client = createClient();
    client.withTransaction(tx =>
      setFeatureFlag(tx, {
        ...CONTEXT,
        key: "kitchen.enabled",
        profileId: "bar",
        enabled: true,
      }),
    );

    const second = initializeConfiguration(client, CONTEXT);
    expect(second).toEqual({ profiles: 4, featureFlags: 0, settings: 0 });
    expect(
      listFeatureFlags(client.connection, "bar").find(flag => flag.key === "kitchen.enabled"),
    ).toMatchObject({ enabled: true, isOverride: true });
  });

  it("los defaults por perfil coinciden con docs/reglas.md §6.11", () => {
    const client = createClient();

    for (const profile of BUSINESS_PROFILES) {
      const expected = { ...DEFAULT_FEATURE_FLAGS[profile] };
      // D-05: perfil bar arranca con override aprobado de cocina activa.
      if (profile === "bar") expected["kitchen.enabled"] = true;
      expect(resolveProfileFeatureFlags(client.connection, profile)).toEqual(expected);
    }
    expect(
      listFeatureFlags(client.connection, "bar").find(flag => flag.key === "kitchen.enabled"),
    ).toMatchObject({ enabled: true, isOverride: true });
    expect(resolveProfileFeatureFlags(client.connection, "taqueria")["bar.enabled"]).toBe(false);
    expect(resolveProfileFeatureFlags(client.connection, "restaurante")["expo.enabled"]).toBe(true);
  });

  it("un override activa un módulo sin cambiar el perfil activo", () => {
    const client = createClient();

    client.withTransaction(tx =>
      setFeatureFlag(tx, {
        ...CONTEXT,
        key: "bar.enabled",
        profileId: "taqueria",
        enabled: true,
      }),
    );

    const effective = resolveProfileFeatureFlags(client.connection, "taqueria");
    expect(effective["bar.enabled"]).toBe(true);
    expect(getActiveProfile(client.connection)?.id).toBe("restaurante");
    expect(
      listFeatureFlagEntries(client.connection, "taqueria").find(
        flag => flag.key === "bar.enabled",
      ),
    ).toMatchObject({ enabled: true, isOverride: true });
  });

  it("volver al default del perfil quita el override", () => {
    const client = createClient();
    client.withTransaction(tx =>
      setFeatureFlag(tx, { ...CONTEXT, key: "bar.enabled", profileId: "bar", enabled: false }),
    );
    expect(
      listFeatureFlags(client.connection, "bar").find(flag => flag.key === "bar.enabled"),
    ).toMatchObject({ enabled: false, isOverride: true });

    client.withTransaction(tx =>
      setFeatureFlag(tx, { ...CONTEXT, key: "bar.enabled", profileId: "bar", enabled: true }),
    );
    expect(
      listFeatureFlags(client.connection, "bar").find(flag => flag.key === "bar.enabled"),
    ).toMatchObject({ enabled: true, isOverride: false });
  });

  it("rechaza un flag o perfil desconocido", () => {
    const client = createClient();
    expect(validateFeatureFlag({ key: "nope.enabled", profileId: "bar", enabled: true })).toEqual({
      valid: false,
      errors: ["Flag desconocido: nope.enabled"],
    });
    expect(() =>
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...CONTEXT,
          key: "kitchen.enabled",
          profileId: "pizzeria",
          enabled: true,
        }),
      ),
    ).toThrow(ConfiguracionError);
  });

  it("una escritura inválida de settings revierte y no audita", () => {
    const client = createClient();

    expect(() =>
      client.withTransaction(tx =>
        setSetting(tx, { ...CONTEXT, key: "tax.iva_rate", category: "tax", value: 101 }),
      ),
    ).toThrow(ConfiguracionError);
    expect(getSetting(client.connection, "tax.iva_rate")?.value).toBe(16);
    expect(auditCount(client)).toBe(0);

    // Regla cruzada de la categoría: min no puede superar max.
    expect(() =>
      client.withTransaction(tx =>
        setSetting(tx, {
          ...CONTEXT,
          key: "reports.labor_target_pct_min",
          category: "reports",
          value: 40,
        }),
      ),
    ).toThrow(ConfiguracionError);
    expect(getSetting(client.connection, "reports.labor_target_pct_min")?.value).toBe(25);
  });

  it("rechaza una clave que no pertenece a su categoría", () => {
    const client = createClient();
    expect(() =>
      client.withTransaction(tx =>
        setSetting(tx, { ...CONTEXT, key: "tax.nombre", category: "tax", value: "x" }),
      ),
    ).toThrow(ConfiguracionError);
  });

  it("business.name se actualiza y se lee desde settings, con auditoría anterior/nueva", () => {
    const client = createClient();
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONTEXT,
        key: "business.name",
        category: "business",
        value: "La Recaída Bar",
      }),
    );

    expect(getBusinessInfo(client.connection).name).toBe("La Recaída Bar");
    expect(getSetting(client.connection, "business.name")?.value).toBe("La Recaída Bar");
    const audit = client.connection
      .prepare(
        "SELECT previous_value, new_value FROM audit_log WHERE module = 'settings' AND entity_id = 'business.name'",
      )
      .get() as { previous_value: string; new_value: string };
    expect(JSON.parse(audit.previous_value)).toEqual({ value: DEFAULT_SETTINGS.business.name });
    expect(JSON.parse(audit.new_value)).toEqual({ value: "La Recaída Bar" });
  });

  it("mantiene un solo perfil activo y audita el cambio", () => {
    const client = createClient();
    // P-23: perfil bar con barra y cocina (override D-05) exige ambas impresoras.
    client.withTransaction(tx =>
      createPrinter(tx, { ...CONTEXT, name: "Barra", ipAddress: "192.168.1.52", station: "bar", codepage: "PC858" }),
    );
    client.withTransaction(tx =>
      createPrinter(tx, { ...CONTEXT, name: "Cocina", ipAddress: "192.168.1.53", station: "kitchen", codepage: "PC858" }),
    );

    const baseline = auditCount(client);
    client.withTransaction(tx => setActiveProfile(tx, { ...CONTEXT, profileId: "bar" }));

    expect(getActiveProfile(client.connection)?.id).toBe("bar");
    expect(listBusinessProfiles(client.connection).filter(profile => profile.active)).toHaveLength(
      1,
    );
    expect(auditCount(client)).toBe(baseline + 1);

    // Mismo perfil: no-op, sin auditoría adicional.
    client.withTransaction(tx => setActiveProfile(tx, { ...CONTEXT, profileId: "bar" }));
    expect(auditCount(client)).toBe(baseline + 1);
  });

  it("rechaza activar un perfil inexistente", () => {
    const client = createClient();
    expect(() =>
      client.withTransaction(tx => setActiveProfile(tx, { ...CONTEXT, profileId: "pizzeria" })),
    ).toThrow(ConfiguracionError);
  });
});
