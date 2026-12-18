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

/** Archivo de estado de los jobs de respaldo (fuera de la DB activa). */
export const BACKUP_STATUS_FILE = "backup-status.json";

/** Prefijos de archivo por tipo de respaldo automático. */
export const BACKUP_AUTO_PREFIX = "auto";
export const BACKUP_PRE_CLOSE_PREFIX = "pre-close";
export const BACKUP_POST_CLOSE_PREFIX = "post-close";

/** Intervalo de la copia diaria a medio externo: 24 h. */
export const EXTERNAL_COPY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Umbral para reportar respaldo local/externo desactualizado como advertencia. */
export const BACKUP_STALE_MS = 24 * 60 * 60 * 1000;

/** Tablas que delatan una copia de Uastasi POS (evita restaurar un SQLite ajeno). */
export const RECOGNIZABLE_POS_TABLES = [
  "employees",
  "settings",
  "business_profile",
  "sessions",
  "pos_state",
] as const;
