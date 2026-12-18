/**
 * Esquema propiedad del módulo Respaldos (RT-11).
 *
 * Respaldos NO posee tablas: las copias son archivos `.db` verificables en el
 * directorio de respaldos (`docs/reglas.md` §4.2). Este archivo documenta las
 * convenciones de nombre y mantiene `MODULE_TABLES` vacío a propósito.
 */

export const MODULE_TABLES = [] as const;

/** Prefijo de archivo de respaldo: `uastasi-pos-<timestamp>.db`. */
export const BACKUP_FILE_PREFIX = "uastasi-pos-";

export const BACKUP_FILE_EXTENSION = ".db";

/** Subdirectorio por defecto junto a la base (si `backups.external_path` está vacío). */
export const BACKUP_DIRECTORY_NAME = "backups";

/** Tablas que delatan una copia de Uastasi POS (evita restaurar un SQLite ajeno). */
export const RECOGNIZABLE_POS_TABLES = [
  "employees",
  "settings",
  "business_profile",
  "sessions",
  "pos_state",
] as const;
