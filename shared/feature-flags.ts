/**
 * Catálogo canónico de feature flags, perfiles de negocio y defaults por perfil
 * (docs/reglas.md §0.1 y §6.11, docs/modulo-configuracion.md §6.2).
 * Incluye el cálculo puro de flags efectivos con overrides por perfil.
 */

import { z } from "zod";

export const BUSINESS_PROFILES = ["restaurante", "bar", "taqueria", "cafeteria"] as const;
export type BusinessProfile = (typeof BUSINESS_PROFILES)[number];
export const BusinessProfileSchema = z.enum(BUSINESS_PROFILES);

export const FEATURE_FLAG_KEYS = [
  "kitchen.enabled",
  "bar.enabled",
  "delivery.enabled",
  "pickup.enabled",
  "tables.enabled",
  "expo.enabled",
  "kds.enabled",
] as const;
export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];
export const FeatureFlagKeySchema = z.enum(FEATURE_FLAG_KEYS);

export type FeatureFlagMap = Record<FeatureFlagKey, boolean>;
export type FeatureFlagOverrides = Partial<Record<FeatureFlagKey, boolean>>;

export const FEATURE_FLAG_LABELS: Record<FeatureFlagKey, string> = {
  "kitchen.enabled": "Cocina",
  "bar.enabled": "Barra",
  "delivery.enabled": "Delivery",
  "pickup.enabled": "Retiro",
  "tables.enabled": "Mesas",
  "expo.enabled": "Expo",
  "kds.enabled": "KDS",
};

/** Defaults canónicos de docs/reglas.md §6.11 (seed con `is_override=0`). */
export const DEFAULT_FEATURE_FLAGS: Record<BusinessProfile, FeatureFlagMap> = {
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

export const FeatureFlagMapSchema = z.object({
  "kitchen.enabled": z.boolean(),
  "bar.enabled": z.boolean(),
  "delivery.enabled": z.boolean(),
  "pickup.enabled": z.boolean(),
  "tables.enabled": z.boolean(),
  "expo.enabled": z.boolean(),
  "kds.enabled": z.boolean(),
});

export const FeatureFlagOverridesSchema = z
  .object({
    "kitchen.enabled": z.boolean().optional(),
    "bar.enabled": z.boolean().optional(),
    "delivery.enabled": z.boolean().optional(),
    "pickup.enabled": z.boolean().optional(),
    "tables.enabled": z.boolean().optional(),
    "expo.enabled": z.boolean().optional(),
    "kds.enabled": z.boolean().optional(),
  })
  .strict();

export const FeatureFlagRowSchema = z.object({
  profileId: BusinessProfileSchema,
  key: FeatureFlagKeySchema,
  enabled: z.boolean(),
  isOverride: z.boolean().default(false),
});
export type FeatureFlagRow = z.infer<typeof FeatureFlagRowSchema>;

export function isBusinessProfile(value: string): value is BusinessProfile {
  return (BUSINESS_PROFILES as readonly string[]).includes(value);
}

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as readonly string[]).includes(value);
}

/** Defaults de un perfil como copia nueva. */
export function getDefaultFeatureFlags(profile: BusinessProfile): FeatureFlagMap {
  if (!isBusinessProfile(profile)) {
    throw new RangeError(`Perfil de negocio desconocido: ${String(profile)}`);
  }
  return { ...DEFAULT_FEATURE_FLAGS[profile] };
}

export function getDefaultFeatureFlag(profile: BusinessProfile, key: FeatureFlagKey): boolean {
  return getDefaultFeatureFlags(profile)[key];
}

/**
 * Flags efectivos de un perfil: defaults + overrides explícitos (`profile_override`).
 * Un override no cambia el perfil activo (RN-CFG-03, ESP-CFG-09).
 */
export function resolveFeatureFlags(
  profile: BusinessProfile,
  overrides: FeatureFlagOverrides = {},
): FeatureFlagMap {
  const resolved = getDefaultFeatureFlags(profile);
  const parsedOverrides = FeatureFlagOverridesSchema.parse(overrides);
  for (const key of FEATURE_FLAG_KEYS) {
    const value = parsedOverrides[key];
    if (typeof value === "boolean") resolved[key] = value;
  }
  return resolved;
}

/**
 * Flags efectivos a partir de filas de la tabla `feature_flags`.
 * Solo aplican filas del perfil dado con `isOverride=true`.
 */
export function resolveFeatureFlagsFromRows(
  profile: BusinessProfile,
  rows: readonly FeatureFlagRow[],
): FeatureFlagMap {
  const overrides: FeatureFlagOverrides = {};
  for (const row of rows) {
    if (row.profileId !== profile) continue;
    if (!row.isOverride) continue;
    if (!isFeatureFlagKey(row.key)) continue;
    overrides[row.key] = row.enabled;
  }
  return resolveFeatureFlags(profile, overrides);
}
