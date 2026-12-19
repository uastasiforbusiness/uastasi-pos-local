/**
 * Módulo Configuración — API pública (RT-12).
 *
 * Dueño único de `settings`, `business_profile` y `feature_flags` (RT-11).
 * Valida cada escritura con Zod, la ejecuta en la transacción del llamador y
 * escribe la auditoría redactada en la misma transacción (`ESP-CFG-07`,
 * `ESP-CFG-08`, `ESP-CFG-101`, `ESP-CFG-102`).
 */

import { randomUUID } from "node:crypto";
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
  type OnboardingSettings,
} from "../../../shared/settings";
import { createAuditService } from "../auditoria/service";
import { listCategories, listProducts } from "../catalogo/service";
import { countOpenOrders, listOrders } from "../comandas/service";
import { listDeliveryZones } from "../delivery/service";
import { hasSuccessfulTestPrint } from "../impresion/service";
import { listTables, listZones } from "../mesas/service";
import { getEmployee, hasActiveAdminWithPin, purgeInitialPinFile } from "../personal/service";
import { listPaymentMethods } from "../ventas/service";
import { ConfiguracionEventEmitter } from "./events";
import { ConfiguracionRepo } from "./repo";
import type { BusinessProfileRow, PrinterRouteRow, PrinterRow } from "./schema";

export const DEFAULT_ACTIVE_PROFILE: BusinessProfile = "restaurante";

export const BUSINESS_PROFILE_NAMES: Record<BusinessProfile, string> = {
  restaurante: "Restaurante",
  bar: "Bar",
  taqueria: "Taquería",
  cafeteria: "Cafetería",
};

/**
 * Override aprobado para La Recaída Bar (D-05, RN-CFG-03): perfil `bar` con
 * cocina y barra activas. Solo `kitchen.enabled` difiere del default y queda
 * con `is_override=1`; `bar.enabled=true` ya es default del perfil.
 */
export const LA_RECAIDA_PROFILE_OVERRIDES: Partial<Record<BusinessProfile, Partial<FeatureFlagMap>>> = {
  bar: {
    "kitchen.enabled": true,
    "bar.enabled": true,
  },
};

/** Valor inicial de un flag al sembrar: default del perfil + override La Recaída. */
function seededFeatureFlag(profile: BusinessProfile, key: FeatureFlagKey): { enabled: boolean; isOverride: boolean } {
  const defaultEnabled = getDefaultFeatureFlag(profile, key);
  const override = LA_RECAIDA_PROFILE_OVERRIDES[profile]?.[key];
  const enabled = override ?? defaultEnabled;
  return { enabled, isOverride: enabled !== defaultEnabled };
}

export type ConfigErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PENDING_ORDERS_EXIST"
  | "STATION_IN_USE"
  | "PRINTER_IN_USE"
  | "MISSING_PRINTER"
  | "ONBOARDING_INCOMPLETE"
  | "RETENTION_BELOW_MINIMUM"
  | "PERMISSION_DENIED";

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
  /** Rol resuelto por el guard de Acceso; usado por comandos sensibles de onboarding. */
  actorRole?: string;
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

export type ConfiguracionServiceOptions = {
  events?: ConfiguracionEventEmitter;
};

function eventEnvelope(input: MutationContext, repo: ConfiguracionRepo) {
  return {
    eventId: randomUUID(),
    commandId: input.commandId ?? null,
    deviceId: input.deviceId ?? "server",
    actor: input.actorId,
    timestamp: updatedAtOf(input),
    seq: repo.nextEventSeq(),
  };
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
      const seeded = seededFeatureFlag(profile, key);
      repo.upsertFeatureFlag({
        key,
        profile_id: profile,
        enabled: seeded.enabled ? 1 : 0,
        is_override: seeded.isOverride ? 1 : 0,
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
  options: ConfiguracionServiceOptions = {},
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

  if (
    category.data === "security" &&
    field === "audit_retention_days" &&
    typeof input.value === "number" &&
    Number.isInteger(input.value) &&
    input.value < 365
  ) {
    throw new ConfiguracionError(
      "RETENTION_BELOW_MINIMUM",
      "La retención mínima de auditoría es de 365 días.",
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
  (options.events ?? new ConfiguracionEventEmitter()).settingUpdated({
    ...eventEnvelope(input, repo),
    key: input.key,
    category: category.data,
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
  options: ConfiguracionServiceOptions = {},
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

  // P-17 / RN-MES-02: no se cambia de perfil con comandas pendientes.
  if (countOpenOrders(tx.connection) > 0) {
    throw new ConfiguracionError(
      "PENDING_ORDERS_EXIST",
      "Cierra o cobra las comandas pendientes antes de cambiar el perfil de negocio.",
    );
  }

  // P-23: el perfil destino no puede dejar estaciones activas sin impresora.
  assertStationPrintersConsistency(
    tx.connection,
    resolveProfileFeatureFlags(tx.connection, profileId.data),
  );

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
  (options.events ?? new ConfiguracionEventEmitter()).profileChanged({
    ...eventEnvelope(input, repo),
    newProfileId: profileId.data,
    from: previous ?? null,
    to: profileId.data,
    actor_id: input.actorId,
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

export type ProfileFlagUpdate = { key: FeatureFlagKey; enabled: boolean };

export type ProfileValidationInput = {
  profileId: string;
  /** Flags efectivos deseados (lista o mapa parcial). */
  flags?: Array<{ key: string; enabled: boolean }> | Partial<FeatureFlagMap>;
};

export type ProfileCoherence = {
  valid: boolean;
  status: "coherente" | "incoherente";
  errors: string[];
};

export type FeatureFlagEntryWithDefault = FeatureFlagEntry & { defaultEnabled: boolean };

export type ProfileSectionState = {
  activeProfileId: BusinessProfile;
  profiles: BusinessProfileEntry[];
  flagsByProfile: Record<BusinessProfile, FeatureFlagEntryWithDefault[]>;
  coherence: ProfileCoherence;
};

function parseProfileFlagUpdates(
  input: ProfileValidationInput["flags"],
  errors: string[],
): ProfileFlagUpdate[] {
  if (!input) return [];
  const updates: ProfileFlagUpdate[] = [];
  const entries: Array<[string, unknown]> = Array.isArray(input)
    ? input.map(entry => [entry?.key, entry?.enabled])
    : Object.entries(input);
  for (const [rawKey, enabled] of entries) {
    const parsedKey = FeatureFlagKeySchema.safeParse(rawKey);
    if (!parsedKey.success) {
      errors.push(`INVALID_INPUT: Flag desconocido: ${String(rawKey)}`);
      continue;
    }
    if (typeof enabled !== "boolean") {
      errors.push(`INVALID_INPUT: ${parsedKey.data} debe ser booleano.`);
      continue;
    }
    updates.push({ key: parsedKey.data, enabled });
  }
  return updates;
}

/**
 * Evalúa coherencia de un borrador de perfil antes de guardar (ESP-CFG-33/34,
 * P-17/P-23/P-29): impresoras por estación activa, cambio de perfil con
 * comandas pendientes y desactivación de estaciones/KDS en uso.
 */
export function validateProfileConfig(
  db: SqliteDb,
  input: ProfileValidationInput,
): ProfileCoherence {
  const parsedProfile = BusinessProfileSchema.safeParse(input.profileId);
  if (!parsedProfile.success) {
    return {
      valid: false,
      status: "incoherente",
      errors: [`INVALID_INPUT: Perfil desconocido: ${String(input.profileId)}`],
    };
  }
  const profileId = parsedProfile.data;
  const repo = new ConfiguracionRepo(db);
  if (!repo.getProfile(profileId)) {
    return {
      valid: false,
      status: "incoherente",
      errors: [`NOT_FOUND: No existe el perfil ${profileId}.`],
    };
  }

  const errors: string[] = [];
  const updates = parseProfileFlagUpdates(input.flags, errors);
  if (errors.length > 0) {
    return { valid: false, status: "incoherente", errors };
  }

  const current = resolveProfileFeatureFlags(db, profileId);
  const desired: FeatureFlagMap = { ...current };
  for (const update of updates) desired[update.key] = update.enabled;

  const activeProfile = repo.getActiveProfile()?.id as BusinessProfile | undefined;
  const openOrders = countOpenOrders(db);
  if (activeProfile !== profileId && openOrders > 0) {
    errors.push(
      "PENDING_ORDERS_EXIST: Cierra o cobra las comandas pendientes antes de cambiar el perfil de negocio.",
    );
  }
  if (activeProfile === profileId) {
    const stations: Array<["kitchen" | "bar", "kitchen.enabled" | "bar.enabled"]> = [
      ["kitchen", "kitchen.enabled"],
      ["bar", "bar.enabled"],
    ];
    for (const [station, key] of stations) {
      if (
        current[key] &&
        !desired[key] &&
        listOrders(db, { station, openOnly: true, limit: 1 }).length > 0
      ) {
        errors.push(
          `STATION_IN_USE: No se puede desactivar la estación ${station}: tiene comandas activas.`,
        );
      }
    }
    if (current["kds.enabled"] && !desired["kds.enabled"] && openOrders > 0) {
      errors.push("STATION_IN_USE: No se puede desactivar KDS: tiene comandas activas.");
    }
  }
  for (const message of listStationPrinterErrors(db, desired)) {
    errors.push(`MISSING_PRINTER: ${message}`);
  }

  return {
    valid: errors.length === 0,
    status: errors.length === 0 ? "coherente" : "incoherente",
    errors,
  };
}

const PROFILE_ERROR_CODES = new Set<ConfigErrorCode>([
  "INVALID_INPUT",
  "NOT_FOUND",
  "PENDING_ORDERS_EXIST",
  "STATION_IN_USE",
  "MISSING_PRINTER",
]);

function throwProfileCoherence(errors: string[]): never {
  const first = errors[0] ?? "Configuración de perfil inválida.";
  const separator = first.indexOf(": ");
  const candidate = separator > 0 ? first.slice(0, separator) : "";
  if (PROFILE_ERROR_CODES.has(candidate as ConfigErrorCode)) {
    throw new ConfiguracionError(
      candidate as ConfigErrorCode,
      first.slice(separator + 2),
    );
  }
  throw new ConfiguracionError("INVALID_INPUT", first);
}

/** Estado completo de la sección 2 (selector, overrides y coherencia). */
export function getProfileSectionState(db: SqliteDb): ProfileSectionState {
  const repo = new ConfiguracionRepo(db);
  const activeProfileId = (repo.getActiveProfile()?.id ?? DEFAULT_ACTIVE_PROFILE) as BusinessProfile;
  const flagsByProfile = Object.fromEntries(
    BUSINESS_PROFILES.map(profile => {
      const effective = resolveProfileFeatureFlags(db, profile);
      return [
        profile,
        FEATURE_FLAG_KEYS.map(key => {
          const row = repo.getFeatureFlag(key, profile);
          return {
            key,
            profileId: profile,
            enabled: effective[key],
            isOverride: row ? row.is_override === 1 : false,
            defaultEnabled: getDefaultFeatureFlag(profile, key),
            updatedAt: row?.updated_at ?? "",
          } satisfies FeatureFlagEntryWithDefault;
        }),
      ];
    }),
  ) as Record<BusinessProfile, FeatureFlagEntryWithDefault[]>;
  return {
    activeProfileId,
    profiles: listBusinessProfiles(db),
    flagsByProfile,
    coherence: validateProfileConfig(db, { profileId: activeProfileId }),
  };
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
  options: ConfiguracionServiceOptions = {},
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
  const activeProfile = repo.getActiveProfile()?.id as BusinessProfile | undefined;
  const isActive = activeProfile === profileId;
  const previousEnabled = previous ? previous.enabled === 1 : defaultEnabled;

  if (isActive && (key === "kitchen.enabled" || key === "bar.enabled")) {
    const station = key === "kitchen.enabled" ? "kitchen" : "bar";
    // P-29 / ESP-CFG-11: no se apaga una estación con comandas activas.
    if (previousEnabled && !input.enabled) {
      const openOrders = listOrders(tx.connection, { station, openOnly: true, limit: 1 });
      if (openOrders.length > 0) {
        throw new ConfiguracionError(
          "STATION_IN_USE",
          `No se puede desactivar la estación ${station}: tiene comandas activas.`,
        );
      }
    }
    // P-23 / ESP-CFG-10: una estación activa necesita impresora salvo modo Solo KDS.
    if (
      input.enabled &&
      !isNoPrinterMode(tx.connection) &&
      !stationHasActivePrinter(tx.connection, station)
    ) {
      throw new ConfiguracionError(
        "MISSING_PRINTER",
        `La estación ${station} está activa sin impresora asignada.`,
      );
    }
  }
  if (isActive && key === "kds.enabled" && previousEnabled && !input.enabled) {
    if (countOpenOrders(tx.connection) > 0) {
      throw new ConfiguracionError(
        "STATION_IN_USE",
        "No se puede desactivar KDS: tiene comandas activas.",
      );
    }
  }

  const previousEffective = resolveProfileFeatureFlags(tx.connection, profileId);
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
  const nextEffective = resolveProfileFeatureFlags(tx.connection, profileId);
  const flagsDiff: Record<string, { from: boolean; to: boolean }> = {};
  for (const flagKey of FEATURE_FLAG_KEYS) {
    if (previousEffective[flagKey] !== nextEffective[flagKey]) {
      flagsDiff[flagKey] = {
        from: previousEffective[flagKey],
        to: nextEffective[flagKey],
      };
    }
  }
  (options.events ?? new ConfiguracionEventEmitter()).featureFlagsUpdated({
    ...eventEnvelope(input, repo),
    profileId,
    flags: nextEffective,
    flags_diff: flagsDiff,
    actor_id: input.actorId,
  });

  return { key, profileId, enabled: input.enabled, isOverride };
}

export type ConfigureProfileInput = MutationContext & {
  profileId: BusinessProfile | string;
  flags: Array<{ key: FeatureFlagKey | string; enabled: boolean }>;
};

/**
 * Guarda en una sola transacción el perfil activo y sus flags efectivos.
 * Valida coherencia antes de escribir y emite un único `featureFlags:updated`
 * con el diff agregado y `profile:changed` si el perfil cambió.
 */
export function configureProfile(
  tx: PosTransaction,
  input: ConfigureProfileInput,
  options: ConfiguracionServiceOptions = {},
): {
  profileId: BusinessProfile;
  changedProfile: boolean;
  changedFlags: Record<string, { from: boolean; to: boolean }>;
} {
  const validation = validateProfileConfig(tx.connection, {
    profileId: input.profileId,
    flags: input.flags.map(flag => ({ key: flag.key as FeatureFlagKey, enabled: flag.enabled })),
  });
  if (!validation.valid) throwProfileCoherence(validation.errors);

  const profileId = input.profileId as BusinessProfile;
  const repo = new ConfiguracionRepo(tx.connection);
  const previousProfile = repo.getActiveProfile()?.id as BusinessProfile | undefined;
  const previousEffective = resolveProfileFeatureFlags(tx.connection, profileId);
  const desired: FeatureFlagMap = { ...previousEffective };
  for (const flag of input.flags) {
    desired[flag.key as FeatureFlagKey] = flag.enabled;
  }

  const updatedAt = updatedAtOf(input);
  const emitter = options.events ?? new ConfiguracionEventEmitter();
  let changedProfile = false;

  if (previousProfile !== profileId) {
    repo.deactivateProfiles(input.actorId, updatedAt);
    repo.activateProfile(profileId, updatedAt, input.actorId, updatedAt);
    auditFor(tx, input).record({
      module: "settings",
      entity: "business_profile",
      entityId: profileId,
      action: "update",
      previousValue: { active_profile: previousProfile ?? null },
      newValue: { active_profile: profileId },
      commandId: input.commandId,
    });
    changedProfile = true;
  }

  const changedFlags: Record<string, { from: boolean; to: boolean }> = {};
  let flagsChanged = false;
  for (const key of FEATURE_FLAG_KEYS) {
    const nextEnabled = desired[key];
    const nextOverride = nextEnabled !== getDefaultFeatureFlag(profileId, key);
    const row = repo.getFeatureFlag(key, profileId);
    const currentEnabled = row ? row.enabled === 1 : getDefaultFeatureFlag(profileId, key);
    const currentOverride = row ? row.is_override === 1 : false;
    if (currentEnabled === nextEnabled && currentOverride === nextOverride) continue;
    repo.upsertFeatureFlag({
      key,
      profile_id: profileId,
      enabled: nextEnabled ? 1 : 0,
      is_override: nextOverride ? 1 : 0,
      updated_by: input.actorId,
      updated_at: updatedAt,
    });
    auditFor(tx, input).record({
      module: "settings",
      entity: "feature_flags",
      entityId: `${key}@${profileId}`,
      action: "update",
      previousValue: { enabled: currentEnabled, is_override: currentOverride },
      newValue: { enabled: nextEnabled, is_override: nextOverride },
      commandId: input.commandId,
    });
    flagsChanged = true;
    if (currentEnabled !== nextEnabled) {
      changedFlags[key] = { from: currentEnabled, to: nextEnabled };
    }
  }

  if (changedProfile) {
    emitter.profileChanged({
      ...eventEnvelope(input, repo),
      newProfileId: profileId,
      from: previousProfile ?? null,
      to: profileId,
      actor_id: input.actorId,
    });
  }
  if (flagsChanged) {
    emitter.featureFlagsUpdated({
      ...eventEnvelope(input, repo),
      profileId,
      flags: desired,
      flags_diff: changedFlags,
      actor_id: input.actorId,
    });
  }

  return { profileId, changedProfile, changedFlags };
}

// --- Impresoras y rutas (F1-01, docs/esquema-v2.md §1.9) --------------------

export const PRINTER_STATIONS = ["kitchen", "bar", "cashier", "expo"] as const;
export type PrinterStation = (typeof PRINTER_STATIONS)[number];

export const PRINTER_CODEPAGES = ["PC858", "CP850", "WPC1252"] as const;
export type PrinterCodepage = (typeof PRINTER_CODEPAGES)[number];

export const PRINTER_PAPER_WIDTHS = [58, 80] as const;

export type PrinterEntry = {
  id: string;
  name: string;
  ip: string;
  port: number;
  station: PrinterStation;
  paperWidthMm: number;
  codepage: PrinterCodepage;
  supportsDleEot: boolean;
  isDefaultFallback: boolean;
  active: boolean;
  lastSeenAt: string | null;
  updatedBy: string;
  updatedAt: string;
};

export type PrinterRouteEntry = {
  id: string;
  station: PrinterStation;
  categoryId: string | null;
  printerId: string;
  priority: number;
  updatedBy: string;
  updatedAt: string;
};

export type ResolvedPrinterRoute = {
  printerId: string;
  station: PrinterStation;
  priority: number;
  source: "category" | "station" | "default_fallback";
};

function toPrinterEntry(row: PrinterRow): PrinterEntry {
  return {
    id: row.id,
    name: row.name,
    ip: row.ip,
    port: row.port,
    station: row.station as PrinterStation,
    paperWidthMm: row.paper_width_mm,
    codepage: row.codepage as PrinterCodepage,
    supportsDleEot: row.supports_dle_eot === 1,
    isDefaultFallback: row.is_default_fallback === 1,
    active: row.active === 1,
    lastSeenAt: row.last_seen_at,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function toRouteEntry(row: PrinterRouteRow): PrinterRouteEntry {
  return {
    id: row.id,
    station: row.station as PrinterStation,
    categoryId: row.category_id,
    printerId: row.printer_id,
    priority: row.priority,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function parseStation(value: string): PrinterStation {
  const station = PRINTER_STATIONS.find(candidate => candidate === value);
  if (!station) {
    throw new ConfiguracionError("INVALID_INPUT", `Estación de impresora desconocida: ${value}`);
  }
  return station;
}

function parseCodepage(value: string): PrinterCodepage {
  const codepage = PRINTER_CODEPAGES.find(candidate => candidate === value);
  if (!codepage) {
    throw new ConfiguracionError("INVALID_INPUT", `Codepage desconocido: ${value}`);
  }
  return codepage;
}

function parsePort(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ConfiguracionError("INVALID_INPUT", `Puerto inválido: ${value}`);
  }
  return value;
}

function parsePaperWidth(value: number): number {
  if (!PRINTER_PAPER_WIDTHS.includes(value as (typeof PRINTER_PAPER_WIDTHS)[number])) {
    throw new ConfiguracionError("INVALID_INPUT", `Ancho de papel no soportado: ${value} mm`);
  }
  return value;
}

function parseName(value: string): string {
  const name = value?.trim();
  if (!name || name.length > 60) {
    throw new ConfiguracionError("INVALID_INPUT", "El nombre de la impresora es obligatorio (máx. 60).");
  }
  return name;
}

function parseIp(value: string): string {
  const ip = value?.trim();
  if (!ip || ip.length > 64 || /\s/.test(ip)) {
    throw new ConfiguracionError("INVALID_INPUT", `IP inválida: ${String(value)}`);
  }
  return ip;
}

export function listPrinters(db: SqliteDb, options: { activeOnly?: boolean } = {}): PrinterEntry[] {
  return new ConfiguracionRepo(db).listPrinters(options).map(toPrinterEntry);
}

export function getPrinter(db: SqliteDb, printerId: string): PrinterEntry | null {
  const row = new ConfiguracionRepo(db).getPrinter(printerId);
  return row ? toPrinterEntry(row) : null;
}

export type CreatePrinterInput = MutationContext & {
  id?: string;
  name: string;
  /** Dirección de red de la impresora (columna `printers.ip`). */
  ipAddress: string;
  port?: number;
  station: PrinterStation | string;
  paperWidthMm?: number;
  codepage: PrinterCodepage | string;
  supportsDleEot?: boolean;
  isDefaultFallback?: boolean;
  active?: boolean;
};

/** Crea una impresora; si se marca como fallback global desmarca la anterior (`uq_printers_default_fallback`). */
export function createPrinter(
  tx: PosTransaction,
  input: CreatePrinterInput,
  options: ConfiguracionServiceOptions = {},
): PrinterEntry {
  const repo = new ConfiguracionRepo(tx.connection);
  const id = input.id?.trim() || randomUUID();
  if (repo.getPrinter(id)) {
    throw new ConfiguracionError("CONFLICT", `Ya existe la impresora ${id}.`);
  }

  const updatedAt = updatedAtOf(input);
  const isDefaultFallback = input.isDefaultFallback === true;
  if (isDefaultFallback) repo.clearDefaultFallback(id, input.actorId, updatedAt);

  repo.insertPrinter({
    id,
    name: parseName(input.name),
    ip: parseIp(input.ipAddress),
    port: parsePort(input.port ?? 9100),
    station: parseStation(input.station),
    paper_width_mm: parsePaperWidth(input.paperWidthMm ?? 80),
    codepage: parseCodepage(input.codepage),
    supports_dle_eot: input.supportsDleEot === false ? 0 : 1,
    is_default_fallback: isDefaultFallback ? 1 : 0,
    active: input.active === false ? 0 : 1,
    last_seen_at: null,
    updated_by: input.actorId,
    updated_at: updatedAt,
  });

  const created = toPrinterEntry(repo.getPrinter(id)!);
  auditFor(tx, input).record({
    module: "settings",
    entity: "printers",
    entityId: id,
    action: "create",
    previousValue: null,
    newValue: created,
    commandId: input.commandId,
  });
  (options.events ?? new ConfiguracionEventEmitter()).printersUpdated({
    ...eventEnvelope(input, repo),
    printerId: id,
    action: "create",
  });
  return created;
}

export type UpdatePrinterInput = MutationContext & {
  printerId: string;
  name?: string;
  ipAddress?: string;
  port?: number;
  station?: PrinterStation | string;
  paperWidthMm?: number;
  codepage?: PrinterCodepage | string;
  supportsDleEot?: boolean;
  isDefaultFallback?: boolean;
  active?: boolean;
};

/**
 * Actualiza una impresora. Desactivar una con rutas activas se rechaza con
 * `PRINTER_IN_USE` (`ESP-CFG-65`); marcar `is_default_fallback` desmarca la
 * anterior en la misma transacción.
 */
export function updatePrinter(
  tx: PosTransaction,
  input: UpdatePrinterInput,
  options: ConfiguracionServiceOptions = {},
): PrinterEntry {
  const repo = new ConfiguracionRepo(tx.connection);
  const previous = repo.getPrinter(input.printerId);
  if (!previous) {
    throw new ConfiguracionError("NOT_FOUND", `No existe la impresora ${input.printerId}.`);
  }

  const active = input.active === undefined ? previous.active === 1 : input.active;
  if (previous.active === 1 && !active) {
    const routes = repo.countRoutesForPrinter(input.printerId);
    if (routes > 0) {
      throw new ConfiguracionError(
        "PRINTER_IN_USE",
        `La impresora ${previous.name} tiene ${routes} ruta(s) activa(s); reasígnalas antes de desactivarla (ESP-CFG-65).`,
      );
    }
  }

  const updatedAt = updatedAtOf(input);
  const isDefaultFallback =
    input.isDefaultFallback === undefined
      ? previous.is_default_fallback === 1
      : input.isDefaultFallback;
  if (isDefaultFallback && previous.is_default_fallback !== 1) {
    repo.clearDefaultFallback(input.printerId, input.actorId, updatedAt);
  }

  repo.updatePrinter({
    ...previous,
    name: input.name === undefined ? previous.name : parseName(input.name),
    ip: input.ipAddress === undefined ? previous.ip : parseIp(input.ipAddress),
    port: input.port === undefined ? previous.port : parsePort(input.port),
    station: input.station === undefined ? previous.station : parseStation(input.station),
    paper_width_mm:
      input.paperWidthMm === undefined
        ? previous.paper_width_mm
        : parsePaperWidth(input.paperWidthMm),
    codepage: input.codepage === undefined ? previous.codepage : parseCodepage(input.codepage),
    supports_dle_eot:
      input.supportsDleEot === undefined
        ? previous.supports_dle_eot
        : input.supportsDleEot
          ? 1
          : 0,
    is_default_fallback: isDefaultFallback ? 1 : 0,
    active: active ? 1 : 0,
    updated_by: input.actorId,
    updated_at: updatedAt,
  });

  const updated = toPrinterEntry(repo.getPrinter(input.printerId)!);
  auditFor(tx, input).record({
    module: "settings",
    entity: "printers",
    entityId: input.printerId,
    action: active ? "update" : "deactivate",
    previousValue: toPrinterEntry(previous),
    newValue: updated,
    commandId: input.commandId,
  });
  (options.events ?? new ConfiguracionEventEmitter()).printersUpdated({
    ...eventEnvelope(input, repo),
    printerId: input.printerId,
    action: active ? "update" : "deactivate",
  });
  return updated;
}

/** Baja lógica de una impresora; bloquea si conserva rutas (`PRINTER_IN_USE`). */
export function deactivatePrinter(
  tx: PosTransaction,
  input: MutationContext & { printerId: string },
  options: ConfiguracionServiceOptions = {},
): PrinterEntry {
  return updatePrinter(tx, { ...input, active: false }, options);
}

/** Actualiza `last_seen_at` tras un envío TCP exitoso (operativo, sin auditoría). */
export function touchPrinterLastSeen(db: SqliteDb, printerId: string, atIso: string): void {
  new ConfiguracionRepo(db).touchPrinter(printerId, atIso);
}

export function listPrinterRoutes(db: SqliteDb): PrinterRouteEntry[] {
  return new ConfiguracionRepo(db).listPrinterRoutes().map(toRouteEntry);
}

export type SetPrinterRouteInput = MutationContext & {
  id?: string;
  station: PrinterStation | string;
  categoryId?: string | null;
  printerId: string;
  priority?: number;
};

/** Crea/actualiza una ruta; la llave única es `(station, category_id, priority)`. */
export function setPrinterRoute(tx: PosTransaction, input: SetPrinterRouteInput): PrinterRouteEntry {
  const repo = new ConfiguracionRepo(tx.connection);
  const station = parseStation(input.station);
  const priority = input.priority ?? 0;
  if (!Number.isInteger(priority) || priority < 0) {
    throw new ConfiguracionError("INVALID_INPUT", `Prioridad inválida: ${priority}`);
  }
  const categoryId = input.categoryId?.trim() || null;
  const printer = repo.getPrinter(input.printerId);
  if (!printer) {
    throw new ConfiguracionError("NOT_FOUND", `No existe la impresora ${input.printerId}.`);
  }
  if (printer.active !== 1) {
    throw new ConfiguracionError("INVALID_INPUT", `La impresora ${printer.name} está inactiva.`);
  }

  const id = input.id?.trim() || randomUUID();
  const previous = input.id ? repo.getPrinterRoute(id) : undefined;
  if (input.id && !previous) {
    throw new ConfiguracionError("NOT_FOUND", `No existe la ruta ${id}.`);
  }
  const collision = repo
    .listPrinterRoutes()
    .find(
      route =>
        route.id !== id &&
        route.station === station &&
        (route.category_id ?? null) === categoryId &&
        route.priority === priority,
    );
  if (collision) {
    throw new ConfiguracionError(
      "CONFLICT",
      `Ya existe una ruta ${station}/${categoryId ?? "*"}/prioridad ${priority}.`,
    );
  }

  const updatedAt = updatedAtOf(input);
  const row: PrinterRouteRow = {
    id,
    station,
    category_id: categoryId,
    printer_id: input.printerId,
    priority,
    updated_by: input.actorId,
    updated_at: updatedAt,
  };
  if (previous) repo.updatePrinterRoute(row);
  else repo.insertPrinterRoute(row);

  const saved = toRouteEntry(repo.getPrinterRoute(id)!);
  auditFor(tx, input).record({
    module: "settings",
    entity: "printer_routes",
    entityId: id,
    action: previous ? "update" : "create",
    previousValue: previous ? toRouteEntry(previous) : null,
    newValue: saved,
    commandId: input.commandId,
  });
  return saved;
}

export function deletePrinterRoute(
  tx: PosTransaction,
  input: MutationContext & { routeId: string },
): { routeId: string } {
  const repo = new ConfiguracionRepo(tx.connection);
  const previous = repo.getPrinterRoute(input.routeId);
  if (!previous) {
    throw new ConfiguracionError("NOT_FOUND", `No existe la ruta ${input.routeId}.`);
  }
  repo.deletePrinterRoute(input.routeId);
  auditFor(tx, input).record({
    module: "settings",
    entity: "printer_routes",
    entityId: input.routeId,
    action: "delete",
    previousValue: toRouteEntry(previous),
    newValue: null,
    commandId: input.commandId,
  });
  return { routeId: input.routeId };
}

export type PrinterResolutionInput = {
  categoryId?: string | null;
  /** Estación de la categoría (`RN-CAT-02`). */
  categoryStation: PrinterStation | string;
  /** Override del producto; si existe gana sobre la estación de la categoría. */
  productStationOverride?: PrinterStation | string | null;
};

/**
 * Cadena de destinos para un ítem, en orden: rutas de categoría (o de
 * estación) por `priority ASC` y, al final, el fallback global
 * `is_default_fallback`. Solo incluye impresoras activas.
 */
export function resolvePrinterChain(
  db: SqliteDb,
  input: PrinterResolutionInput,
): ResolvedPrinterRoute[] {
  const station = parseStation(
    input.productStationOverride?.trim() || String(input.categoryStation),
  );
  const repo = new ConfiguracionRepo(db);
  const printers = new Map(repo.listPrinters().map(row => [row.id, row]));
  const isActive = (route: PrinterRouteRow) => printers.get(route.printer_id)?.active === 1;

  const stationRoutes = repo
    .listPrinterRoutes()
    .filter(route => route.station === station && isActive(route))
    .sort((a, b) => a.priority - b.priority);
  const categoryId = input.categoryId?.trim() || null;
  const categoryRoutes = categoryId
    ? stationRoutes.filter(route => route.category_id === categoryId)
    : [];
  const source: ResolvedPrinterRoute["source"] =
    categoryRoutes.length > 0 ? "category" : "station";
  const chosen = categoryRoutes.length > 0
    ? categoryRoutes
    : stationRoutes.filter(route => route.category_id === null);

  const chain: ResolvedPrinterRoute[] = [];
  const seen = new Set<string>();
  for (const route of chosen) {
    if (seen.has(route.printer_id)) continue;
    seen.add(route.printer_id);
    chain.push({
      printerId: route.printer_id,
      station,
      priority: route.priority,
      source,
    });
  }

  const fallback = Array.from(printers.values())
    .filter(row => row.active === 1 && row.is_default_fallback === 1)
    .sort((a, b) => a.name.localeCompare(b.name))[0];
  if (fallback && !seen.has(fallback.id)) {
    chain.push({
      printerId: fallback.id,
      station,
      priority: Number.MAX_SAFE_INTEGER,
      source: "default_fallback",
    });
  }
  return chain;
}

/** Ruta primaria; sin ruta ni fallback lanza `MISSING_PRINTER`. */
export function resolvePrinterRoute(
  db: SqliteDb,
  input: PrinterResolutionInput,
): ResolvedPrinterRoute {
  const chain = resolvePrinterChain(db, input);
  if (chain.length === 0) {
    throw new ConfiguracionError(
      "MISSING_PRINTER",
      `No hay impresora activa para la estación ${input.productStationOverride ?? input.categoryStation}.`,
    );
  }
  return chain[0];
}


// --- Onboarding (F3-05, docs/modulo-configuracion.md §8.3) -----------------

export const ONBOARDING_STEPS = [
  {
    stepId: 1,
    title: "Perfil de negocio configurado",
    description: "Perfil activo y nombre del negocio definidos.",
    blocking: true,
  },
  {
    stepId: 2,
    title: "Al menos un empleado admin con PIN",
    description: "Empleado activo con rol admin y PIN hasheado.",
    blocking: true,
  },
  {
    stepId: 3,
    title: "Al menos una impresora configurada",
    description: "Impresora activa o modo Solo KDS aceptado.",
    blocking: true,
  },
  {
    stepId: 4,
    title: "Al menos una categoría y un producto",
    description: "Catálogo mínimo activo para operar.",
    blocking: true,
  },
  {
    stepId: 5,
    title: "Al menos una zona/mesa o delivery configurado",
    description: "Topología de salón o zona de delivery activa.",
    blocking: true,
  },
  {
    stepId: 6,
    title: "Al menos un método de pago activo",
    description: "Catálogo de pagos con al menos un método habilitado.",
    blocking: true,
  },
  {
    stepId: 7,
    title: "Test print exitoso o modo Solo KDS aceptado",
    description: "Job test_print en done o bypass auditado de admin.",
    blocking: true,
  },
] as const;

export type OnboardingChecklistItem = OnboardingSettings["checklist"][number];

export type OnboardingStatus = {
  completedAt: string | null;
  completed: boolean;
  readOnly: boolean;
  checklist: OnboardingChecklistItem[];
  noPrinterMode: boolean;
};

function readOnboardingSettings(db: SqliteDb): OnboardingSettings {
  const repo = new ConfiguracionRepo(db);
  const read = <T>(key: string, fallback: T): T => {
    const row = repo.getSetting(key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  };
  const defaults = DEFAULT_SETTINGS.onboarding;
  return {
    completed_at: read<string | null>("onboarding.completed_at", defaults.completed_at),
    checklist: read<OnboardingChecklistItem[]>("onboarding.checklist", defaults.checklist),
    no_printer_mode: read<boolean>("onboarding.no_printer_mode", defaults.no_printer_mode),
  };
}

function isNoPrinterMode(db: SqliteDb): boolean {
  return readOnboardingSettings(db).no_printer_mode;
}

function stationHasActivePrinter(db: SqliteDb, station: "kitchen" | "bar"): boolean {
  const printers = listPrinters(db, { activeOnly: true });
  if (printers.some(printer => printer.station === station || printer.isDefaultFallback)) {
    return true;
  }
  return listPrinterRoutes(db).some(
    route => route.station === station && printers.some(printer => printer.id === route.printerId),
  );
}

function listStationPrinterErrors(db: SqliteDb, flags: FeatureFlagMap): string[] {
  if (isNoPrinterMode(db)) return [];
  const errors: string[] = [];
  const stations: Array<["kitchen" | "bar", FeatureFlagKey]> = [
    ["kitchen", "kitchen.enabled"],
    ["bar", "bar.enabled"],
  ];
  for (const [station, key] of stations) {
    if (flags[key] && !stationHasActivePrinter(db, station)) {
      errors.push(`La estación ${station} está activa sin impresora asignada.`);
    }
  }
  return errors;
}

function assertStationPrintersConsistency(db: SqliteDb, flags: FeatureFlagMap): void {
  const [message] = listStationPrinterErrors(db, flags);
  if (message) throw new ConfiguracionError("MISSING_PRINTER", message);
}

function assertOnboardingAdmin(db: SqliteDb, context: MutationContext): void {
  const role = context.actorRole ?? getEmployee(db, context.actorId)?.role ?? null;
  if (role !== null && role !== "admin") {
    throw new ConfiguracionError(
      "PERMISSION_DENIED",
      "Solo un administrador puede modificar el onboarding.",
    );
  }
}

/** Validación real e individual de cada uno de los 7 ítems del checklist. */
export function isOnboardingStepValid(db: SqliteDb, stepId: number): boolean {
  switch (stepId) {
    case 1: {
      const active = getActiveProfile(db);
      const business = getBusinessInfo(db);
      return active !== null && business.name.trim().length > 0;
    }
    case 2:
      return hasActiveAdminWithPin(db);
    case 3:
      return isNoPrinterMode(db) || listPrinters(db, { activeOnly: true }).length > 0;
    case 4:
      return (
        listCategories(db, { activeOnly: true }).length > 0 &&
        listProducts(db, { activeOnly: true }).length > 0
      );
    case 5:
      return (
        listZones(db, { activeOnly: true }).length > 0 ||
        listTables(db, { activeOnly: true }).length > 0 ||
        listDeliveryZones(db, { activeOnly: true }).length > 0
      );
    case 6:
      return listPaymentMethods(db).some(method => method.active);
    case 7:
      return isNoPrinterMode(db) || hasSuccessfulTestPrint(db);
    default:
      return false;
  }
}

/** Evalúa los 7 ítems en vivo, conservando sólo timestamps de pasos ya cumplidos. */
export function evaluateOnboardingChecklist(
  db: SqliteDb,
  stored: OnboardingChecklistItem[] = readOnboardingSettings(db).checklist,
): OnboardingChecklistItem[] {
  return ONBOARDING_STEPS.map(({ stepId }) => {
    const valid = isOnboardingStepValid(db, stepId);
    const saved = stored.find(item => item.stepId === stepId);
    return {
      stepId,
      completed: valid,
      completedAt: valid ? (saved?.completedAt ?? null) : null,
    };
  });
}

/** Estado actual de onboarding: validaciones reales + modo consulta tras completar. */
export function getOnboardingStatus(db: SqliteDb): OnboardingStatus {
  const stored = readOnboardingSettings(db);
  const liveChecklist = evaluateOnboardingChecklist(db, stored.checklist);
  // Cumplir los 7 pasos no finaliza solo: `completeOnboarding` debe auditar,
  // purgar el PIN inicial y fijar completed_at. Si aquí se marcara completo
  // por validación en vivo, la UI escondería el botón de finalizar.
  const completed = stored.completed_at !== null;
  const checklist =
    stored.completed_at !== null
      ? ONBOARDING_STEPS.map(({ stepId }) => {
          const saved = stored.checklist.find(item => item.stepId === stepId);
          return {
            stepId,
            completed: true,
            completedAt: saved?.completedAt ?? stored.completed_at,
          };
        })
      : liveChecklist;
  return {
    completedAt: stored.completed_at,
    completed,
    readOnly: completed,
    checklist,
    noPrinterMode: stored.no_printer_mode,
  };
}

export function listOnboardingChecklist(db: SqliteDb): OnboardingChecklistItem[] {
  return getOnboardingStatus(db).checklist;
}

/** Guard operativo: bloquea POS/Caja/Inventario/Mesas con ONBOARDING_INCOMPLETE. */
export function assertOnboardingComplete(db: SqliteDb): void {
  if (!getOnboardingStatus(db).completed) {
    throw new ConfiguracionError(
      "ONBOARDING_INCOMPLETE",
      "Configure el sistema antes de operar.",
    );
  }
}

export function isOnboardingComplete(db: SqliteDb): boolean {
  return getOnboardingStatus(db).completed;
}

function finalizeOnboarding(
  tx: PosTransaction,
  context: MutationContext,
  options: ConfiguracionServiceOptions = {},
): OnboardingStatus {
  const completedAt = updatedAtOf(context);
  const current = readOnboardingSettings(tx.connection);
  const checklist = ONBOARDING_STEPS.map(({ stepId }) => ({
    stepId,
    completed: true,
    completedAt:
      current.checklist.find(item => item.stepId === stepId)?.completedAt ?? completedAt,
  }));
  setSetting(
    tx,
    { ...context, key: "onboarding.checklist", category: "onboarding", value: checklist },
    options,
  );
  setSetting(
    tx,
    { ...context, key: "onboarding.completed_at", category: "onboarding", value: completedAt },
    options,
  );
  const purged = purgeInitialPinFile({ completedAt });
  auditFor(tx, context).record({
    module: "settings",
    entity: "onboarding",
    entityId: "completed",
    action: "complete",
    detail: "Onboarding completado; se liberan los módulos operativos.",
    newValue: { completed_at: completedAt, no_printer_mode: current.no_printer_mode },
    commandId: context.commandId,
  });
  if (purged.length > 0) {
    auditFor(tx, context).record({
      module: "settings",
      entity: "onboarding",
      entityId: "initial_pin",
      action: "initial_pin_purged",
      detail: "PIN inicial desechable purgado de disco.",
      newValue: { files: purged.length },
      commandId: context.commandId,
    });
  }
  const repo = new ConfiguracionRepo(tx.connection);
  const emitter = options.events ?? new ConfiguracionEventEmitter();
  emitter.onboardingStatusChanged({ ...eventEnvelope(context, repo), checklist });
  emitter.onboardingCompleted({
    ...eventEnvelope(context, repo),
    completedAt,
    noPrinterMode: current.no_printer_mode,
  });
  return getOnboardingStatus(tx.connection);
}

/** Marca un paso del checklist (1..7) sólo si su validación real se cumple y en orden. */
export function completeOnboardingStep(
  tx: PosTransaction,
  context: MutationContext,
  input: { stepId: number },
  options: ConfiguracionServiceOptions = {},
): { checklist: OnboardingChecklistItem[] } {
  assertOnboardingAdmin(tx.connection, context);
  if (!Number.isInteger(input.stepId) || input.stepId < 1 || input.stepId > 7) {
    throw new ConfiguracionError("INVALID_INPUT", `Paso de onboarding inválido: ${input.stepId}`);
  }
  const stored = readOnboardingSettings(tx.connection);
  if (stored.completed_at !== null) {
    throw new ConfiguracionError(
      "CONFLICT",
      "El onboarding ya fue completado; la sección está en modo consulta.",
    );
  }
  if (!isOnboardingStepValid(tx.connection, input.stepId)) {
    throw new ConfiguracionError(
      "INVALID_INPUT",
      `No se cumple la validación del paso ${input.stepId} del onboarding.`,
    );
  }
  for (let previous = 1; previous < input.stepId; previous += 1) {
    if (!isOnboardingStepValid(tx.connection, previous)) {
      throw new ConfiguracionError(
        "INVALID_INPUT",
        `Completa los pasos del onboarding en orden: falta el paso ${previous}.`,
      );
    }
  }

  const completedAt = updatedAtOf(context);
  const live = evaluateOnboardingChecklist(tx.connection, stored.checklist);
  const updated = live.map(item =>
    item.stepId === input.stepId
      ? { ...item, completed: true, completedAt: item.completedAt ?? completedAt }
      : item,
  );
  setSetting(
    tx,
    { ...context, key: "onboarding.checklist", category: "onboarding", value: updated },
    options,
  );
  if (updated.every(item => item.completed) && updated.every(item => isOnboardingStepValid(tx.connection, item.stepId))) {
    const status = finalizeOnboarding(tx, context, options);
    return { checklist: status.checklist };
  }
  const repo = new ConfiguracionRepo(tx.connection);
  (options.events ?? new ConfiguracionEventEmitter()).onboardingStatusChanged({
    ...eventEnvelope(context, repo),
    checklist: updated,
  });
  return { checklist: updated };
}

/** Finaliza el onboarding después de validar los 7 ítems reales. */
export function completeOnboarding(
  tx: PosTransaction,
  context: MutationContext,
  options: ConfiguracionServiceOptions = {},
): OnboardingStatus {
  assertOnboardingAdmin(tx.connection, context);
  const stored = readOnboardingSettings(tx.connection);
  if (stored.completed_at !== null) {
    throw new ConfiguracionError(
      "CONFLICT",
      "El onboarding ya fue completado; la sección está en modo consulta.",
    );
  }
  const missing = ONBOARDING_STEPS.filter(
    step => !isOnboardingStepValid(tx.connection, step.stepId),
  ).map(step => step.stepId);
  if (missing.length > 0) {
    throw new ConfiguracionError(
      "ONBOARDING_INCOMPLETE",
      `Faltan pasos del onboarding: ${missing.join(", ")}.`,
    );
  }
  return finalizeOnboarding(tx, context, options);
}

/** Modo "Solo KDS / Sin impresoras" con motivo explícito y auditoría append-only. */
export function enableNoPrinterMode(
  tx: PosTransaction,
  context: MutationContext,
  input: { reason: string },
  options: ConfiguracionServiceOptions = {},
): { ok: true } {
  assertOnboardingAdmin(tx.connection, context);
  const reason = input.reason?.trim();
  if (!reason) {
    throw new ConfiguracionError("INVALID_INPUT", "El motivo del modo sin impresoras es obligatorio.");
  }
  const stored = readOnboardingSettings(tx.connection);
  if (stored.completed_at !== null) {
    throw new ConfiguracionError(
      "CONFLICT",
      "El onboarding ya fue completado; la sección está en modo consulta.",
    );
  }
  setSetting(
    tx,
    { ...context, key: "onboarding.no_printer_mode", category: "onboarding", value: true },
    options,
  );
  auditFor(tx, context).record({
    module: "settings",
    entity: "onboarding",
    entityId: "no_printer_mode",
    action: "onboarding_bypass",
    detail: "Modo Solo KDS aceptado por administrador.",
    reason,
    newValue: { no_printer_mode: true, reason },
    commandId: context.commandId,
  });
  const live = evaluateOnboardingChecklist(tx.connection, stored.checklist);
  if (live.every(item => item.completed)) {
    finalizeOnboarding(tx, context, options);
  } else {
    const repo = new ConfiguracionRepo(tx.connection);
    (options.events ?? new ConfiguracionEventEmitter()).onboardingStatusChanged({
      ...eventEnvelope(context, repo),
      checklist: live,
    });
  }
  return { ok: true };
}
