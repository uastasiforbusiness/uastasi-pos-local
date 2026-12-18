/**
 * Módulo Configuración — API pública (RT-12).
 *
 * Dueño único de `settings`, `business_profile` y `feature_flags` (RT-11).
 * Valida cada escritura con Zod, la ejecuta en la transacción del llamador y
 * escribe la auditoría redactada en la misma transacción (`ESP-CFG-07`,
 * `ESP-CFG-08`, `ESP-CFG-101`, `ESP-CFG-102`).
 */

import type { PosDbClient, PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import {
  BUSINESS_PROFILES,
  BusinessProfileSchema,
  FEATURE_FLAG_KEYS,
  FeatureFlagKeySchema,
  getDefaultFeatureFlag,
  resolveFeatureFlagsFromRows,
  type BusinessProfile,
  type FeatureFlagKey,
  type FeatureFlagMap,
  type FeatureFlagRow,
} from "../../../shared/feature-flags";
import {
  DEFAULT_SETTINGS,
  SETTINGS_CATEGORIES,
  SettingsCategorySchema,
  parseSettings,
  settingsKey,
  type SettingsByCategory,
  type SettingsCategory,
} from "../../../shared/settings";
import { createAuditService } from "../auditoria/service";
import { ConfiguracionRepo } from "./repo";
import type { BusinessProfileRow } from "./schema";

export const DEFAULT_ACTIVE_PROFILE: BusinessProfile = "restaurante";

export const BUSINESS_PROFILE_NAMES: Record<BusinessProfile, string> = {
  restaurante: "Restaurante",
  bar: "Bar",
  taqueria: "Taquería",
  cafeteria: "Cafetería",
};

export type ConfigErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PENDING_ORDERS_EXIST"
  | "STATION_IN_USE";

export class ConfiguracionError extends Error {
  constructor(
    readonly code: ConfigErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ConfiguracionError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type MutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
};

export type SettingEntry = {
  key: string;
  category: SettingsCategory;
  value: unknown;
  updatedBy: string;
  updatedAt: string;
};

export type BusinessInfo = {
  name: string;
  rfc: string | null;
  address: string | null;
  phone: string | null;
  currency: string;
  ticketLegend: string;
  ivaRate: number;
  rounding: string;
};

export type BusinessProfileEntry = {
  id: BusinessProfile;
  name: string;
  active: boolean;
  activatedAt: string | null;
  updatedAt: string;
};

export type FeatureFlagEntry = {
  key: FeatureFlagKey;
  profileId: BusinessProfile;
  enabled: boolean;
  isOverride: boolean;
  updatedAt: string;
};

function updatedAtOf(context: MutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function auditFor(tx: PosTransaction, context: MutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
    ip: context.ip,
  });
}

/** Crea el esquema del módulo (usado por el runner de migraciones). */
export function ensureConfigurationSchema(db: SqliteDb): void {
  new ConfiguracionRepo(db).ensureSchema();
}

/**
 * Siembra el esquema y los valores iniciales de `docs/esquema-v2.md` §2:
 * 4 perfiles (restaurante activo), 7 flags × 4 perfiles y settings default.
 * Es idempotente: no pisa overrides ni valores ya escritos.
 */
export function seedConfiguration(
  tx: PosTransaction,
  context: MutationContext,
): { profiles: number; featureFlags: number; settings: number } {
  const repo = new ConfiguracionRepo(tx.connection);
  repo.ensureSchema();
  const updatedAt = updatedAtOf(context);

  for (const profile of BUSINESS_PROFILES) {
    repo.insertProfile({
      id: profile,
      name: BUSINESS_PROFILE_NAMES[profile],
      active: profile === DEFAULT_ACTIVE_PROFILE ? 1 : 0,
      activated_at: profile === DEFAULT_ACTIVE_PROFILE ? updatedAt : null,
      updated_by: context.actorId,
      updated_at: updatedAt,
    });
  }

  let featureFlags = 0;
  for (const profile of BUSINESS_PROFILES) {
    for (const key of FEATURE_FLAG_KEYS) {
      if (repo.getFeatureFlag(key, profile)) continue;
      repo.upsertFeatureFlag({
        key,
        profile_id: profile,
        enabled: getDefaultFeatureFlag(profile, key) ? 1 : 0,
        is_override: 0,
        updated_by: context.actorId,
        updated_at: updatedAt,
      });
      featureFlags += 1;
    }
  }

  let settings = 0;
  for (const category of SETTINGS_CATEGORIES) {
    const values = DEFAULT_SETTINGS[category] as Record<string, unknown>;
    for (const [field, value] of Object.entries(values)) {
      const key = settingsKey(category, field);
      if (repo.getSetting(key)) continue;
      repo.upsertSetting({
        key,
        value: JSON.stringify(value),
        category,
        updated_by: context.actorId,
        updated_at: updatedAt,
      });
      settings += 1;
    }
  }

  return { profiles: BUSINESS_PROFILES.length, featureFlags, settings };
}

/** Siembra la configuración abriendo su propia transacción. */
export function initializeConfiguration(
  client: PosDbClient,
  context: MutationContext,
): { profiles: number; featureFlags: number; settings: number } {
  return client.withTransaction(tx => seedConfiguration(tx, context));
}

export function getSetting(db: SqliteDb, key: string): SettingEntry | null {
  const row = new ConfiguracionRepo(db).getSetting(key);
  if (!row) return null;
  return {
    key: row.key,
    category: SettingsCategorySchema.parse(row.category),
    value: JSON.parse(row.value) as unknown,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function listSettings(db: SqliteDb, category?: SettingsCategory): SettingEntry[] {
  return new ConfiguracionRepo(db).listSettings(category).map(row => ({
    key: row.key,
    category: SettingsCategorySchema.parse(row.category),
    value: JSON.parse(row.value) as unknown,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }));
}

/** Identidad y parámetros visibles del negocio, legibles desde `settings`. */
export function getBusinessInfo(db: SqliteDb): BusinessInfo {
  const repo = new ConfiguracionRepo(db);
  const read = <T>(key: string, fallback: T): T => {
    const row = repo.getSetting(key);
    return row ? (JSON.parse(row.value) as T) : fallback;
  };
  const business = DEFAULT_SETTINGS.business;
  const tax = DEFAULT_SETTINGS.tax;
  return {
    name: read("business.name", business.name),
    rfc: read("business.rfc", business.rfc),
    address: read("business.address", business.address),
    phone: read("business.phone", business.phone),
    currency: read("business.currency", business.currency),
    ticketLegend: read("business.ticket_legend", business.ticket_legend),
    ivaRate: read("tax.iva_rate", tax.iva_rate),
    rounding: read("tax.rounding", tax.rounding),
  };
}

function categoryObject(repo: ConfiguracionRepo, category: SettingsCategory): Record<string, unknown> {
  const values: Record<string, unknown> = {
    ...(DEFAULT_SETTINGS[category] as Record<string, unknown>),
  };
  for (const row of repo.listSettings(category)) {
    const field = row.key.slice(category.length + 1);
    values[field] = JSON.parse(row.value) as unknown;
  }
  return values;
}

export type SetSettingInput = MutationContext & {
  key: string;
  category: SettingsCategory | string;
  value: unknown;
};

/**
 * Valida contra el schema Zod de la categoría y escribe `settings` + auditoría
 * en la transacción del llamador. Un valor inválido lanza `INVALID_INPUT` y
 * revierte todo (`ESP-CFG-07`).
 */
export function setSetting(
  tx: PosTransaction,
  input: SetSettingInput,
): { key: string; category: SettingsCategory; value: unknown } {
  const category = SettingsCategorySchema.safeParse(input.category);
  if (!category.success) {
    throw new ConfiguracionError("INVALID_INPUT", `Categoría desconocida: ${String(input.category)}`);
  }
  const prefix = `${category.data}.`;
  if (!input.key.startsWith(prefix) || input.key.length === prefix.length) {
    throw new ConfiguracionError(
      "INVALID_INPUT",
      `La clave ${input.key} no pertenece a la categoría ${category.data}.`,
    );
  }
  const field = input.key.slice(prefix.length);
  if (!(field in (DEFAULT_SETTINGS[category.data] as Record<string, unknown>))) {
    throw new ConfiguracionError(
      "INVALID_INPUT",
      `La clave ${input.key} no corresponde a un campo de ${category.data}.`,
    );
  }

  const repo = new ConfiguracionRepo(tx.connection);
  const current = categoryObject(repo, category.data);
  const candidate = { ...current, [field]: input.value };

  let validated: SettingsByCategory[SettingsCategory];
  try {
    validated = parseSettings(category.data, candidate);
  } catch (error) {
    throw new ConfiguracionError(
      "INVALID_INPUT",
      error instanceof Error ? error.message : "Valor de configuración inválido.",
    );
  }

  const nextValue = (validated as Record<string, unknown>)[field];
  const previousRow = repo.getSetting(input.key);
  const previousValue = previousRow
    ? (JSON.parse(previousRow.value) as unknown)
    : current[field];
  const updatedAt = updatedAtOf(input);

  repo.upsertSetting({
    key: input.key,
    value: JSON.stringify(nextValue),
    category: category.data,
    updated_by: input.actorId,
    updated_at: updatedAt,
  });
  auditFor(tx, input).record({
    module: "settings",
    entity: "settings",
    entityId: input.key,
    action: "update",
    previousValue: { value: previousValue },
    newValue: { value: nextValue },
    commandId: input.commandId,
  });

  return { key: input.key, category: category.data, value: nextValue };
}

export function listBusinessProfiles(db: SqliteDb): BusinessProfileEntry[] {
  return new ConfiguracionRepo(db).listProfiles().map(row => ({
    id: row.id as BusinessProfile,
    name: row.name,
    active: row.active === 1,
    activatedAt: row.activated_at,
    updatedAt: row.updated_at,
  }));
}

export function getActiveProfile(db: SqliteDb): BusinessProfileEntry | null {
  const row: BusinessProfileRow | undefined = new ConfiguracionRepo(db).getActiveProfile();
  if (!row) return null;
  return {
    id: row.id as BusinessProfile,
    name: row.name,
    active: true,
    activatedAt: row.activated_at,
    updatedAt: row.updated_at,
  };
}

export type SetActiveProfileInput = MutationContext & { profileId: BusinessProfile | string };

/** Cambia el perfil activo (único) y audita el anterior y el nuevo (`ESP-CFG-32/35`). */
export function setActiveProfile(
  tx: PosTransaction,
  input: SetActiveProfileInput,
): { profileId: BusinessProfile; previousProfileId: BusinessProfile | null; changed: boolean } {
  const profileId = BusinessProfileSchema.safeParse(input.profileId);
  if (!profileId.success) {
    throw new ConfiguracionError("INVALID_INPUT", `Perfil desconocido: ${String(input.profileId)}`);
  }

  const repo = new ConfiguracionRepo(tx.connection);
  if (!repo.getProfile(profileId.data)) {
    throw new ConfiguracionError("NOT_FOUND", `No existe el perfil ${profileId.data}.`);
  }

  const previous = repo.getActiveProfile()?.id as BusinessProfile | undefined;
  if (previous === profileId.data) {
    return { profileId: profileId.data, previousProfileId: previous, changed: false };
  }

  const updatedAt = updatedAtOf(input);
  repo.deactivateProfiles(input.actorId, updatedAt);
  repo.activateProfile(profileId.data, updatedAt, input.actorId, updatedAt);
  auditFor(tx, input).record({
    module: "settings",
    entity: "business_profile",
    entityId: profileId.data,
    action: "update",
    previousValue: { active_profile: previous ?? null },
    newValue: { active_profile: profileId.data },
    commandId: input.commandId,
  });

  return {
    profileId: profileId.data,
    previousProfileId: previous ?? null,
    changed: true,
  };
}

export function listFeatureFlags(db: SqliteDb, profileId?: BusinessProfile): FeatureFlagRow[] {
  return new ConfiguracionRepo(db)
    .listFeatureFlags(profileId)
    .map(row => ({
      profileId: row.profile_id as BusinessProfile,
      key: row.key as FeatureFlagKey,
      enabled: row.enabled === 1,
      isOverride: row.is_override === 1,
    }));
}

export function listFeatureFlagEntries(
  db: SqliteDb,
  profileId?: BusinessProfile,
): FeatureFlagEntry[] {
  return new ConfiguracionRepo(db)
    .listFeatureFlags(profileId)
    .map(row => ({
      key: row.key as FeatureFlagKey,
      profileId: row.profile_id as BusinessProfile,
      enabled: row.enabled === 1,
      isOverride: row.is_override === 1,
      updatedAt: row.updated_at,
    }));
}

/** Flags efectivos del perfil: defaults + overrides (`RN-CFG-03`). */
export function resolveProfileFeatureFlags(
  db: SqliteDb,
  profileId: BusinessProfile,
): FeatureFlagMap {
  return resolveFeatureFlagsFromRows(profileId, listFeatureFlags(db, profileId));
}

export function validateFeatureFlag(input: {
  key: string;
  profileId: string;
  enabled: unknown;
}): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!FeatureFlagKeySchema.safeParse(input.key).success) errors.push(`Flag desconocido: ${input.key}`);
  if (!BusinessProfileSchema.safeParse(input.profileId).success) {
    errors.push(`Perfil desconocido: ${input.profileId}`);
  }
  if (typeof input.enabled !== "boolean") errors.push("enabled debe ser booleano");
  return { valid: errors.length === 0, errors };
}

export type SetFeatureFlagInput = MutationContext & {
  key: FeatureFlagKey | string;
  profileId: BusinessProfile | string;
  enabled: boolean;
};

/**
 * Activa/desactiva un flag. `is_override` se deriva de la diferencia con el
 * default del perfil (`ESP-CFG-09`): igual al default ⇒ heredado.
 */
export function setFeatureFlag(
  tx: PosTransaction,
  input: SetFeatureFlagInput,
): { key: FeatureFlagKey; profileId: BusinessProfile; enabled: boolean; isOverride: boolean } {
  const validation = validateFeatureFlag(input);
  if (!validation.valid) {
    throw new ConfiguracionError("INVALID_INPUT", validation.errors.join("; "));
  }
  const key = input.key as FeatureFlagKey;
  const profileId = input.profileId as BusinessProfile;

  const repo = new ConfiguracionRepo(tx.connection);
  if (!repo.getProfile(profileId)) {
    throw new ConfiguracionError("NOT_FOUND", `No existe el perfil ${profileId}.`);
  }

  const defaultEnabled = getDefaultFeatureFlag(profileId, key);
  const isOverride = input.enabled !== defaultEnabled;
  const previous = repo.getFeatureFlag(key, profileId);
  const updatedAt = updatedAtOf(input);

  repo.upsertFeatureFlag({
    key,
    profile_id: profileId,
    enabled: input.enabled ? 1 : 0,
    is_override: isOverride ? 1 : 0,
    updated_by: input.actorId,
    updated_at: updatedAt,
  });
  auditFor(tx, input).record({
    module: "settings",
    entity: "feature_flags",
    entityId: `${key}@${profileId}`,
    action: "update",
    previousValue: {
      enabled: previous ? previous.enabled === 1 : defaultEnabled,
      is_override: previous ? previous.is_override === 1 : false,
    },
    newValue: { enabled: input.enabled, is_override: isOverride },
    commandId: input.commandId,
  });

  return { key, profileId, enabled: input.enabled, isOverride };
}

