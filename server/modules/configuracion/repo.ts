/**
 * Repositorio privado del módulo Configuración (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Usa la conexión
 * SQLite síncrona del llamador para participar de su transacción atómica.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  CONFIGURACION_DDL,
  SETTINGS_DDL,
  SETTINGS_INDEXES,
  type BusinessProfileRow,
  type FeatureFlagDbRow,
  type PrinterRouteRow,
  type PrinterRow,
  type SettingRow,
} from "./schema";

const SETTING_COLUMNS = "key, value, category, updated_by, updated_at";
const PROFILE_COLUMNS = "id, name, active, activated_at, updated_by, updated_at";
const FLAG_COLUMNS = "key, profile_id, enabled, is_override, updated_by, updated_at";
const PRINTER_COLUMNS =
  "id, name, ip, port, station, paper_width_mm, codepage, supports_dle_eot, is_default_fallback, active, last_seen_at, updated_by, updated_at";
const ROUTE_COLUMNS = "id, station, category_id, printer_id, priority, updated_by, updated_at";

export class ConfiguracionRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of CONFIGURACION_DDL) this.db.exec(statement);
    // Migración aditiva del CHECK de categorías para bases v2 previas:
    // agrega `kds` (F3-03) y `https` (F3-07) conservando todos los settings existentes.
    const table = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
      .get() as { sql?: string } | undefined;
    if (table?.sql && !table.sql.includes("'https'")) {
      this.db.exec("ALTER TABLE settings RENAME TO settings_legacy_v1");
      this.db.exec(SETTINGS_DDL);
      this.db.exec(
        `INSERT INTO settings (key, value, category, updated_by, updated_at)
         SELECT key, value, category, updated_by, updated_at FROM settings_legacy_v1`,
      );
      this.db.exec("DROP TABLE settings_legacy_v1");
      for (const statement of SETTINGS_INDEXES) this.db.exec(statement);
    }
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

  listPrinters(options: { activeOnly?: boolean } = {}): PrinterRow[] {
    const where = options.activeOnly ? " WHERE active = 1" : "";
    return this.db
      .prepare(`SELECT ${PRINTER_COLUMNS} FROM printers${where} ORDER BY name, id`)
      .all() as PrinterRow[];
  }

  getPrinter(id: string): PrinterRow | undefined {
    return this.db
      .prepare(`SELECT ${PRINTER_COLUMNS} FROM printers WHERE id = ?`)
      .get(id) as PrinterRow | undefined;
  }

  insertPrinter(row: PrinterRow): void {
    this.db
      .prepare(`INSERT INTO printers (${PRINTER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.name,
        row.ip,
        row.port,
        row.station,
        row.paper_width_mm,
        row.codepage,
        row.supports_dle_eot,
        row.is_default_fallback,
        row.active,
        row.last_seen_at,
        row.updated_by,
        row.updated_at,
      );
  }

  updatePrinter(row: PrinterRow): void {
    this.db
      .prepare(
        `UPDATE printers SET
           name = ?, ip = ?, port = ?, station = ?, paper_width_mm = ?, codepage = ?,
           supports_dle_eot = ?, is_default_fallback = ?, active = ?, last_seen_at = ?,
           updated_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.name,
        row.ip,
        row.port,
        row.station,
        row.paper_width_mm,
        row.codepage,
        row.supports_dle_eot,
        row.is_default_fallback,
        row.active,
        row.last_seen_at,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  clearDefaultFallback(exceptId: string, updatedBy: string, updatedAt: string): void {
    this.db
      .prepare(
        "UPDATE printers SET is_default_fallback = 0, updated_by = ?, updated_at = ? WHERE is_default_fallback = 1 AND id <> ?",
      )
      .run(updatedBy, updatedAt, exceptId);
  }

  touchPrinter(id: string, lastSeenAt: string): void {
    this.db.prepare("UPDATE printers SET last_seen_at = ? WHERE id = ?").run(lastSeenAt, id);
  }

  listPrinterRoutes(): PrinterRouteRow[] {
    return this.db
      .prepare(`SELECT ${ROUTE_COLUMNS} FROM printer_routes ORDER BY station, priority, id`)
      .all() as PrinterRouteRow[];
  }

  getPrinterRoute(id: string): PrinterRouteRow | undefined {
    return this.db
      .prepare(`SELECT ${ROUTE_COLUMNS} FROM printer_routes WHERE id = ?`)
      .get(id) as PrinterRouteRow | undefined;
  }

  insertPrinterRoute(row: PrinterRouteRow): void {
    this.db
      .prepare(`INSERT INTO printer_routes (${ROUTE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.station,
        row.category_id,
        row.printer_id,
        row.priority,
        row.updated_by,
        row.updated_at,
      );
  }

  updatePrinterRoute(row: PrinterRouteRow): void {
    this.db
      .prepare(
        "UPDATE printer_routes SET station = ?, category_id = ?, printer_id = ?, priority = ?, updated_by = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        row.station,
        row.category_id,
        row.printer_id,
        row.priority,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  deletePrinterRoute(id: string): void {
    this.db.prepare("DELETE FROM printer_routes WHERE id = ?").run(id);
  }

  countRoutesForPrinter(printerId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM printer_routes WHERE printer_id = ?")
      .get(printerId) as { count: number };
    return row.count;
  }

  /** Incrementa y devuelve la secuencia global de eventos (`sequences.name='event'`). */
  nextEventSeq(): number {
    this.db
      .prepare("INSERT INTO sequences (name, value) VALUES ('event', 0) ON CONFLICT(name) DO NOTHING")
      .run();
    this.db.prepare("UPDATE sequences SET value = value + 1 WHERE name = 'event'").run();
    const row = this.db.prepare("SELECT value FROM sequences WHERE name = 'event'").get() as {
      value: number;
    };
    return row.value;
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
