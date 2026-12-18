/**
 * Esquema propiedad del módulo Configuración (RT-11).
 *
 * Tablas escritas por este módulo según docs/reglas.md §4.2 y DDL normativo de
 * docs/esquema-v2.md §1.1: `settings`, `business_profile` y `feature_flags`.
 * Las tablas `printers` y `printer_routes` también le pertenecen; su DDL llega
 * con el módulo de Impresión (F1).
 */

export const MODULE_TABLES = [
  "settings",
  "feature_flags",
  "business_profile",
  "printers",
  "printer_routes",
] as const;

export const BUSINESS_PROFILE_TABLE = "business_profile";

export const BUSINESS_PROFILE_DDL = `
CREATE TABLE IF NOT EXISTS business_profile (
  id            TEXT PRIMARY KEY CHECK (id IN ('restaurante', 'bar', 'taqueria', 'cafeteria')),
  name          TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  activated_at  TEXT,
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
)`;

export const BUSINESS_PROFILE_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_business_profile_active ON business_profile(active) WHERE active = 1`,
] as const;

export const SETTINGS_TABLE = "settings";

export const SETTINGS_DDL = `
CREATE TABLE IF NOT EXISTS settings (
  key          TEXT PRIMARY KEY,
  value        TEXT NOT NULL,
  category     TEXT NOT NULL CHECK (category IN ('business','tax','session','security','cash','reports','backups','network','onboarding','migration','print')),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
)`;

export const SETTINGS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_settings_category ON settings(category)`,
] as const;

export const FEATURE_FLAGS_TABLE = "feature_flags";

export const FEATURE_FLAGS_DDL = `
CREATE TABLE IF NOT EXISTS feature_flags (
  key          TEXT NOT NULL CHECK (key IN ('kitchen.enabled','bar.enabled','delivery.enabled','pickup.enabled','tables.enabled','expo.enabled','kds.enabled')),
  profile_id   TEXT NOT NULL REFERENCES business_profile(id),
  enabled      INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  is_override  INTEGER NOT NULL DEFAULT 0 CHECK (is_override IN (0, 1)),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (key, profile_id)
)`;

export const FEATURE_FLAGS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_feature_flags_profile ON feature_flags(profile_id)`,
] as const;

/** DDL del módulo en orden de dependencias (business_profile antes de feature_flags). */
export const CONFIGURACION_DDL = [
  BUSINESS_PROFILE_DDL,
  ...BUSINESS_PROFILE_INDEXES,
  SETTINGS_DDL,
  ...SETTINGS_INDEXES,
  FEATURE_FLAGS_DDL,
  ...FEATURE_FLAGS_INDEXES,
] as const;

/** Fila cruda de `settings` (docs/esquema-v2.md §1.1). */
export type SettingRow = {
  key: string;
  value: string;
  category: string;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `business_profile`. */
export type BusinessProfileRow = {
  id: string;
  name: string;
  active: number;
  activated_at: string | null;
  updated_by: string;
  updated_at: string;
};

/** Fila cruda de `feature_flags`. */
export type FeatureFlagDbRow = {
  key: string;
  profile_id: string;
  enabled: number;
  is_override: number;
  updated_by: string;
  updated_at: string;
};
