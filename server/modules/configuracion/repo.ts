/**
 * Repositorio privado del módulo Configuración (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Usa la conexión
 * SQLite síncrona del llamador para participar de su transacción atómica.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  CONFIGURACION_DDL,
  type BusinessProfileRow,
  type FeatureFlagDbRow,
  type SettingRow,
} from "./schema";

const SETTING_COLUMNS = "key, value, category, updated_by, updated_at";
const PROFILE_COLUMNS = "id, name, active, activated_at, updated_by, updated_at";
const FLAG_COLUMNS = "key, profile_id, enabled, is_override, updated_by, updated_at";

export class ConfiguracionRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of CONFIGURACION_DDL) this.db.exec(statement);
  }

  getSetting(key: string): SettingRow | undefined {
    return this.db
      .prepare(`SELECT ${SETTING_COLUMNS} FROM settings WHERE key = ?`)
      .get(key) as SettingRow | undefined;
  }

  listSettings(category?: string): SettingRow[] {
    if (category) {
      return this.db
        .prepare(`SELECT ${SETTING_COLUMNS} FROM settings WHERE category = ? ORDER BY key`)
        .all(category) as SettingRow[];
    }
    return this.db
      .prepare(`SELECT ${SETTING_COLUMNS} FROM settings ORDER BY key`)
      .all() as SettingRow[];
  }

  upsertSetting(row: SettingRow): void {
    this.db
      .prepare(
        `INSERT INTO settings (${SETTING_COLUMNS}) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           category = excluded.category,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(row.key, row.value, row.category, row.updated_by, row.updated_at);
  }

  listProfiles(): BusinessProfileRow[] {
    return this.db
      .prepare(`SELECT ${PROFILE_COLUMNS} FROM business_profile ORDER BY id`)
      .all() as BusinessProfileRow[];
  }

  getProfile(id: string): BusinessProfileRow | undefined {
    return this.db
      .prepare(`SELECT ${PROFILE_COLUMNS} FROM business_profile WHERE id = ?`)
      .get(id) as BusinessProfileRow | undefined;
  }

  getActiveProfile(): BusinessProfileRow | undefined {
    return this.db
      .prepare(`SELECT ${PROFILE_COLUMNS} FROM business_profile WHERE active = 1`)
      .get() as BusinessProfileRow | undefined;
  }

  insertProfile(row: BusinessProfileRow): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO business_profile (${PROFILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.name, row.active, row.activated_at, row.updated_by, row.updated_at);
  }

  deactivateProfiles(updatedBy: string, updatedAt: string): void {
    this.db
      .prepare(
        "UPDATE business_profile SET active = 0, activated_at = NULL, updated_by = ?, updated_at = ? WHERE active = 1",
      )
      .run(updatedBy, updatedAt);
  }

  activateProfile(id: string, activatedAt: string, updatedBy: string, updatedAt: string): void {
    this.db
      .prepare(
        "UPDATE business_profile SET active = 1, activated_at = ?, updated_by = ?, updated_at = ? WHERE id = ?",
      )
      .run(activatedAt, updatedBy, updatedAt, id);
  }

  listFeatureFlags(profileId?: string): FeatureFlagDbRow[] {
    if (profileId) {
      return this.db
        .prepare(`SELECT ${FLAG_COLUMNS} FROM feature_flags WHERE profile_id = ? ORDER BY key`)
        .all(profileId) as FeatureFlagDbRow[];
    }
    return this.db
      .prepare(`SELECT ${FLAG_COLUMNS} FROM feature_flags ORDER BY profile_id, key`)
      .all() as FeatureFlagDbRow[];
  }

  getFeatureFlag(key: string, profileId: string): FeatureFlagDbRow | undefined {
    return this.db
      .prepare(`SELECT ${FLAG_COLUMNS} FROM feature_flags WHERE key = ? AND profile_id = ?`)
      .get(key, profileId) as FeatureFlagDbRow | undefined;
  }

  upsertFeatureFlag(row: FeatureFlagDbRow): void {
    this.db
      .prepare(
        `INSERT INTO feature_flags (${FLAG_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key, profile_id) DO UPDATE SET
           enabled = excluded.enabled,
           is_override = excluded.is_override,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        row.key,
        row.profile_id,
        row.enabled,
        row.is_override,
        row.updated_by,
        row.updated_at,
      );
  }
}
