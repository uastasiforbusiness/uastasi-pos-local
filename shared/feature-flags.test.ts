import { describe, expect, it } from "vitest";
import {
  BUSINESS_PROFILES,
  BusinessProfileSchema,
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  FEATURE_FLAG_LABELS,
  FeatureFlagKeySchema,
  FeatureFlagMapSchema,
  FeatureFlagOverridesSchema,
  FeatureFlagRowSchema,
  getDefaultFeatureFlag,
  getDefaultFeatureFlags,
  isBusinessProfile,
  isFeatureFlagKey,
  resolveFeatureFlags,
  resolveFeatureFlagsFromRows,
} from "./feature-flags";

describe("catálogo canónico", () => {
  it("expone los 4 perfiles y 7 flags canónicos", () => {
    expect([...BUSINESS_PROFILES]).toEqual(["restaurante", "bar", "taqueria", "cafeteria"]);
    expect([...FEATURE_FLAG_KEYS]).toEqual([
      "kitchen.enabled",
      "bar.enabled",
      "delivery.enabled",
      "pickup.enabled",
      "tables.enabled",
      "expo.enabled",
      "kds.enabled",
    ]);
    expect(Object.keys(FEATURE_FLAG_LABELS).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
  });

  it("valida perfiles y flags con Zod", () => {
    expect(BusinessProfileSchema.parse("bar")).toBe("bar");
    expect(() => BusinessProfileSchema.parse("restaurant")).toThrow();
    expect(() => BusinessProfileSchema.parse("cafe")).toThrow();
    expect(FeatureFlagKeySchema.parse("kds.enabled")).toBe("kds.enabled");
    expect(() => FeatureFlagKeySchema.parse("inventory.enabled")).toThrow();
  });

  it("reconoce valores canónicos con type guards", () => {
    expect(isBusinessProfile("taqueria")).toBe(true);
    expect(isBusinessProfile("restaurant")).toBe(false);
    expect(isFeatureFlagKey("kitchen.enabled")).toBe(true);
    expect(isFeatureFlagKey("bar")).toBe(false);
  });
});

describe("defaults por perfil (docs/reglas.md §6.11)", () => {
  it("restaurante tiene los 7 flags activos", () => {
    expect(DEFAULT_FEATURE_FLAGS.restaurante).toEqual({
      "kitchen.enabled": true,
      "bar.enabled": true,
      "delivery.enabled": true,
      "pickup.enabled": true,
      "tables.enabled": true,
      "expo.enabled": true,
      "kds.enabled": true,
    });
  });

  it("bar: barra, mesas y KDS activos; cocina, delivery, pickup y expo apagados", () => {
    expect(DEFAULT_FEATURE_FLAGS.bar).toEqual({
      "kitchen.enabled": false,
      "bar.enabled": true,
      "delivery.enabled": false,
      "pickup.enabled": false,
      "tables.enabled": true,
      "expo.enabled": false,
      "kds.enabled": true,
    });
  });

  it("taqueria: cocina, delivery, pickup y KDS activos", () => {
    expect(DEFAULT_FEATURE_FLAGS.taqueria).toEqual({
      "kitchen.enabled": true,
      "bar.enabled": false,
      "delivery.enabled": true,
      "pickup.enabled": true,
      "tables.enabled": false,
      "expo.enabled": false,
      "kds.enabled": true,
    });
  });

  it("cafeteria tiene los 7 flags activos", () => {
    expect(DEFAULT_FEATURE_FLAGS.cafeteria).toEqual({
      "kitchen.enabled": true,
      "bar.enabled": true,
      "delivery.enabled": true,
      "pickup.enabled": true,
      "tables.enabled": true,
      "expo.enabled": true,
      "kds.enabled": true,
    });
  });

  it("cada perfil define exactamente los 7 flags con booleanos", () => {
    for (const profile of BUSINESS_PROFILES) {
      const flags = getDefaultFeatureFlags(profile);
      expect(Object.keys(flags).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
      expect(Object.values(flags).every(value => typeof value === "boolean")).toBe(true);
      expect(FeatureFlagMapSchema.parse(flags)).toEqual(flags);
    }
  });

  it("devuelve copias y no muta los defaults", () => {
    const flags = getDefaultFeatureFlags("bar");
    flags["kitchen.enabled"] = true;
    expect(DEFAULT_FEATURE_FLAGS.bar["kitchen.enabled"]).toBe(false);
    expect(getDefaultFeatureFlag("bar", "kitchen.enabled")).toBe(false);
    expect(getDefaultFeatureFlag("restaurante", "kitchen.enabled")).toBe(true);
  });

  it("rechaza perfiles desconocidos en runtime", () => {
    expect(() => getDefaultFeatureFlags("restaurant" as never)).toThrow(RangeError);
  });
});

describe("resolveFeatureFlags con overrides por perfil", () => {
  it("sin overrides devuelve los defaults del perfil", () => {
    expect(resolveFeatureFlags("taqueria")).toEqual(DEFAULT_FEATURE_FLAGS.taqueria);
  });

  it("D-05: bar con override kitchen.enabled=true activa cocina sin cambiar de perfil", () => {
    const flags = resolveFeatureFlags("bar", { "kitchen.enabled": true });
    expect(flags["kitchen.enabled"]).toBe(true);
    expect(flags["bar.enabled"]).toBe(true);
    expect(flags["tables.enabled"]).toBe(true);
    expect(flags["kds.enabled"]).toBe(true);
    expect(DEFAULT_FEATURE_FLAGS.bar["kitchen.enabled"]).toBe(false);
  });

  it("un override puede apagar un flag activo por default", () => {
    const flags = resolveFeatureFlags("restaurante", { "expo.enabled": false });
    expect(flags["expo.enabled"]).toBe(false);
    expect(flags["kitchen.enabled"]).toBe(true);
  });

  it("ignora claves con valor undefined y rechaza claves desconocidas", () => {
    const flags = resolveFeatureFlags("cafeteria", { "bar.enabled": undefined });
    expect(flags["bar.enabled"]).toBe(true);
    expect(() =>
      resolveFeatureFlags("cafeteria", { "inventory.enabled": true } as never),
    ).toThrow();
  });

  it("no muta el objeto de overrides ni los defaults", () => {
    const overrides = { "kitchen.enabled": true };
    const flags = resolveFeatureFlags("bar", overrides);
    flags["bar.enabled"] = false;
    expect(overrides).toEqual({ "kitchen.enabled": true });
    expect(DEFAULT_FEATURE_FLAGS.bar["bar.enabled"]).toBe(true);
  });
});

describe("resolveFeatureFlagsFromRows y schemas de fila", () => {
  it("aplica solo filas del perfil con isOverride=true", () => {
    const rows = [
      { profileId: "bar", key: "kitchen.enabled", enabled: true, isOverride: true },
      { profileId: "bar", key: "delivery.enabled", enabled: true, isOverride: false },
      { profileId: "restaurante", key: "expo.enabled", enabled: false, isOverride: true },
    ] as const;
    const flags = resolveFeatureFlagsFromRows("bar", rows);
    expect(flags["kitchen.enabled"]).toBe(true);
    expect(flags["delivery.enabled"]).toBe(false);
    expect(flags["expo.enabled"]).toBe(false);
    expect(flags["kds.enabled"]).toBe(true);
  });

  it("valida filas de feature_flags con Zod", () => {
    const row = FeatureFlagRowSchema.parse({
      profileId: "bar",
      key: "kitchen.enabled",
      enabled: true,
    });
    expect(row).toEqual({
      profileId: "bar",
      key: "kitchen.enabled",
      enabled: true,
      isOverride: false,
    });
    expect(() =>
      FeatureFlagRowSchema.parse({ profileId: "bar", key: "otro.flag", enabled: true }),
    ).toThrow();
  });

  it("valida overrides parciales con Zod", () => {
    expect(FeatureFlagOverridesSchema.parse({ "kitchen.enabled": true })).toEqual({
      "kitchen.enabled": true,
    });
    expect(() => FeatureFlagOverridesSchema.parse({ "otro.flag": true })).toThrow();
  });
});
