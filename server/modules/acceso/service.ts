/**
 * Módulo Acceso y Sesiones — API pública (RT-12).
 *
 * Responsabilidad: autenticación (PIN), autorización (guard de permisos) y
 * gestión de sesiones. Este archivo implementa en F0-05 la matriz de permisos
 * de `docs/reglas.md` §7 como funciones puras; la autenticación y las sesiones
 * llegan en su ticket de fase.
 *
 * Ningún otro módulo decide permisos: los middlewares y routers delegan aquí
 * (`RT-18`).
 *
 * F2-06 añade la autenticación por PIN y las sesiones persistidas en SQLite
 * (`sessions`, token hasheado). F3-01 añade el timeout por inactividad
 * (`RN-SES-02`), el job de expiración (`expireIdleSessions`) y el cierre de
 * sesiones al cerrar turno, sin cerrar fichajes al expirar por idle
 * (`RN-SES-03`, `RN-PER-02`).
 */

import { createHash, randomBytes } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import type { Employee, Session } from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { getSetting } from "../configuracion/service";
import {
  closeOpenAttendance,
  ensureAttendanceOpen,
  findActiveEmployeeByPin,
  getEmployee,
  type PersonalMutationContext,
} from "../personal/service";
import { AccesoEventEmitter, type AuthExpiredReason } from "./events";
import { AccesoRepo } from "./repo";
import type { SessionRow } from "./schema";

/** Roles canónicos de `docs/reglas.md` §0.1. */
export const ROLES = ["admin", "cashier", "waiter", "kitchen", "courier"] as const;
export type Role = (typeof ROLES)[number];

/** Permisos transversales derivados de la matriz de `docs/reglas.md` §7. */
export const PERMISSIONS = [
  "pos.operate",
  "tables.manage",
  "kds.view",
  "delivery.operate",
  "cash.operate",
  "catalog.manage",
  "staff.manage",
  "reports.operational",
  "reports.audit",
  "admin.configure",
  "sales.void",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type Actor = {
  id: string;
  name: string;
  role: Role;
};

export type PermissionCheck = {
  allowed: boolean;
  /** El rol no tiene el permiso, pero puede ejercerlo con override de manager. */
  requiresManagerOverride: boolean;
};

type PermissionTable = Readonly<Partial<Record<Permission, true>>>;

const ROLE_PERMISSIONS: Record<Role, PermissionTable> = {
  admin: {
    "pos.operate": true,
    "tables.manage": true,
    "kds.view": true,
    "delivery.operate": true,
    "cash.operate": true,
    "catalog.manage": true,
    "staff.manage": true,
    "reports.operational": true,
    "reports.audit": true,
    "admin.configure": true,
    "sales.void": true,
  },
  cashier: {
    "pos.operate": true,
    "tables.manage": true,
    "delivery.operate": true,
    "cash.operate": true,
    "reports.operational": true,
  },
  waiter: { "pos.operate": true, "tables.manage": true },
  kitchen: { "kds.view": true },
  courier: { "delivery.operate": true },
};

/** Permisos que un rol puede ejercer solo con override explícito de manager (§7). */
const MANAGER_OVERRIDE_PERMISSIONS: Partial<Record<Role, PermissionTable>> = {
  cashier: { "sales.void": true },
};

export type AccessErrorCode =
  | "PERMISSION_DENIED"
  | "AUTH_FAILED"
  | "SESSION_EXPIRED"
  | "INVALID_INPUT";

export class AccessError extends Error {
  constructor(
    readonly code: AccessErrorCode,
    message: string,
    /** Motivo canónico adicional (p. ej. `idle` en `SESSION_EXPIRED`). */
    readonly reason?: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "AccessError";
  }
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** Permisos propios del rol, sin overrides. */
export function permissionsForRole(role: Role): Permission[] {
  const table = ROLE_PERMISSIONS[role];
  return PERMISSIONS.filter(permission => table?.[permission] === true);
}

/** Evalúa un permiso contra la matriz, considerando override de manager. */
export function checkPermission(
  role: Role,
  permission: Permission,
  options: { managerOverride?: boolean } = {},
): PermissionCheck {
  if (ROLE_PERMISSIONS[role]?.[permission] === true) {
    return { allowed: true, requiresManagerOverride: false };
  }
  const overridable = MANAGER_OVERRIDE_PERMISSIONS[role]?.[permission] === true;
  if (overridable && options.managerOverride === true) {
    return { allowed: true, requiresManagerOverride: true };
  }
  return { allowed: false, requiresManagerOverride: overridable };
}

export function hasPermission(
  role: Role,
  permission: Permission,
  options: { managerOverride?: boolean } = {},
): boolean {
  return checkPermission(role, permission, options).allowed;
}

/** Lanza `PERMISSION_DENIED` si el actor no puede ejercer el permiso. */
export function assertPermission(
  actor: Pick<Actor, "role">,
  permission: Permission,
  options: { managerOverride?: boolean } = {},
): PermissionCheck {
  const check = checkPermission(actor.role, permission, options);
  if (!check.allowed) {
    throw new AccessError(
      "PERMISSION_DENIED",
      `El rol ${actor.role} no tiene el permiso ${permission}.`,
    );
  }
  return check;
}

/* -------------------------------------------------------------------------- */
/* Autenticación y sesiones (F2-06)                                           */
/* -------------------------------------------------------------------------- */

/** Contexto de una petición sin actor resuelto (login) o con actor (logout). */
export type AuthRequestContext = {
  deviceId?: string | null;
  ip?: string | null;
  updatedAt?: string;
  commandId?: string | null;
};

export type AccesoMutationContext = AuthRequestContext & {
  actorId: string;
  actorName: string;
};

export type AccesoServiceOptions = {
  events?: AccesoEventEmitter;
};

export type AuthenticateInput = { pin: string };

export type ResumeInput = {
  token: string;
  updatedAt?: string;
};

export type LogoutInput = {
  token: string;
  reason?: string | null;
};

export type LogoutResult = {
  loggedOut: boolean;
  attendanceClosed: boolean;
  employeeId: string | null;
};

export type InvalidateSessionsInput = {
  reason: AuthExpiredReason;
  message?: string;
};

export type ExpiredSession = {
  employeeId: string;
  deviceId: string | null;
  revokedAt: string;
};

export type ExpireIdleSessionsResult = {
  revoked: number;
  expired: ExpiredSession[];
};

export type CloseEmployeeSessionsInput = {
  employeeId: string;
  reason?: AuthExpiredReason;
  note?: string | null;
};

export type CloseEmployeeSessionsResult = {
  employeeId: string;
  revokedSessions: number;
  attendanceClosed: boolean;
};

/** Valores por defecto de `RN-SES-02` / D-02 mientras Configuración no tiene fila. */
export const DEFAULT_IDLE_MINUTES: Record<Role, number> = {
  admin: 10,
  cashier: 10,
  waiter: 10,
  kitchen: 15,
  courier: 10,
};

const ROLE_IDLE_SETTING_KEYS: Partial<Record<Role, string>> = {
  admin: "session.idle_min_admin",
  cashier: "session.idle_min_cashier",
  waiter: "session.idle_min_waiter",
  kitchen: "session.idle_min_kitchen",
};

/** Jornada base: la sesión expira como máximo 24 h después de emitirse. */
export const SESSION_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;

const AUTH_EXPIRED_REASONS: readonly AuthExpiredReason[] = ["idle", "logout", "backup_restore"];

function nowOf(context: { updatedAt?: string }): string {
  return context.updatedAt ?? new Date().toISOString();
}

/** Token opaco de 256 bits; el cliente lo guarda, la DB solo su SHA-256. */
export function generateSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/** SHA-256 hex del token: única forma en que se persiste (`sessions.token_hash`). */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Minutos de inactividad por rol, leídos de `settings.session.*` (5–15). */
export function idleMinutesForRole(db: SqliteDb, role: Role): number {
  const fallback = DEFAULT_IDLE_MINUTES[role] ?? 10;
  const key = ROLE_IDLE_SETTING_KEYS[role];
  if (!key) return fallback;
  try {
    const setting = getSetting(db, key);
    const value = setting?.value;
    if (typeof value === "number" && Number.isInteger(value) && value >= 5 && value <= 15) {
      return value;
    }
  } catch {
    // Sin tabla de settings (arranque mínimo): se usa el default canónico.
  }
  return fallback;
}

function personalContextFor(
  employee: Employee,
  context: AuthRequestContext,
): PersonalMutationContext {
  return {
    actorId: employee.id,
    actorName: employee.name,
    updatedAt: context.updatedAt,
    commandId: context.commandId,
    deviceId: context.deviceId,
    ip: context.ip,
  };
}

function sessionFromRow(token: string, row: SessionRow, employee: Employee): Session {
  return {
    token,
    employee,
    idleMinutes: row.idle_minutes,
    expiresAt: row.expires_at,
  };
}

/**
 * Autentica por PIN (verificación en Personal, solo servidor), crea la sesión
 * persistida con hash del token y abre el fichaje automático sin duplicarlo.
 */
function sessionExpiredError(message: string, reason?: string): AccessError {
  return new AccessError("SESSION_EXPIRED", message, reason);
}

function recordSessionExpiry(
  db: SqliteDb,
  row: SessionRow,
  at: string,
  reason: "idle" | "expired",
  detail: string,
): void {
  createAuditService(db, {
    actorId: "system",
    actorName: "Sistema",
    deviceId: row.device_id,
    ip: null,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: row.employee_id,
    action: reason === "idle" ? "expire_idle" : "expire_lifetime",
    detail,
    // Sin token ni hash: solo identidad y motivo (`RN-AUD-06`).
    newValue: { employeeId: row.employee_id, reason, idleMinutes: row.idle_minutes },
    createdAt: at,
  });
}

/** `now >= last_seen_at + idle_minutes` (RN-SES-02). */
export function isSessionIdleExpired(row: SessionRow, nowMs: number): boolean {
  const lastSeenMs = Date.parse(row.last_seen_at);
  if (!Number.isFinite(lastSeenMs)) return false;
  return nowMs - lastSeenMs >= row.idle_minutes * 60_000;
}

/**
 * Crea una sesión persistida y abre el fichaje automático (sin duplicarlo)
 * para un empleado ya resuelto. Lo usan `authenticate` y el puente del store.
 */
export function createSessionForEmployee(
  tx: PosTransaction,
  context: AuthRequestContext,
  employee: Employee,
): Session {
  const repo = new AccesoRepo(tx.connection);
  const createdAt = nowOf(context);
  const expiresAt = new Date(Date.parse(createdAt) + SESSION_MAX_LIFETIME_MS).toISOString();
  const idleMinutes = idleMinutesForRole(tx.connection, employee.role);
  const token = generateSessionToken();
  const row: SessionRow = {
    token_hash: hashSessionToken(token),
    employee_id: employee.id,
    device_id: context.deviceId ?? null,
    idle_minutes: idleMinutes,
    created_at: createdAt,
    last_seen_at: createdAt,
    expires_at: expiresAt,
    revoked_at: null,
    revoked_reason: null,
  };
  repo.insertSession(row);

  ensureAttendanceOpen(tx, personalContextFor(employee, context), employee.id);

  createAuditService(tx.connection, {
    actorId: employee.id,
    actorName: employee.name,
    deviceId: context.deviceId,
    ip: context.ip,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: employee.id,
    action: "login",
    detail: "Inicio de sesión por PIN.",
    newValue: { employeeId: employee.id, role: employee.role, idleMinutes },
    commandId: context.commandId,
  });

  return sessionFromRow(token, row, employee);
}

/**
 * Autentica por PIN (verificación en Personal, solo servidor), crea la sesión
 * persistida con hash del token y abre el fichaje automático sin duplicarlo.
 */
export function authenticate(
  tx: PosTransaction,
  context: AuthRequestContext,
  input: AuthenticateInput,
): Session {
  const employee = findActiveEmployeeByPin(tx.connection, String(input.pin ?? ""));
  if (!employee) {
    throw new AccessError("AUTH_FAILED", "PIN inválido o empleado inactivo.");
  }
  return createSessionForEmployee(tx, context, employee);
}

/**
 * Reanuda una sesión por token vigente, actualiza `last_seen_at` y aplica el
 * timeout por inactividad por rol (`RN-SES-02`). Al expirar por idle revoca la
 * sesión, audita y lanza `SESSION_EXPIRED` con `reason='idle'`, SIN cerrar el
 * fichaje (`RN-SES-03`, `RN-PER-02`).
 */
export function resume(db: SqliteDb, input: ResumeInput): Session {
  const token = input.token?.trim();
  if (!token) {
    throw sessionExpiredError("La sesión ya no está disponible. Ingresa tu PIN nuevamente.");
  }
  const repo = new AccesoRepo(db);
  const tokenHash = hashSessionToken(token);
  const row = repo.findByTokenHash(tokenHash);
  if (!row || row.revoked_at) {
    throw sessionExpiredError(
      "La sesión ya no está disponible. Ingresa tu PIN nuevamente.",
      row?.revoked_reason ?? undefined,
    );
  }
  const employee = getEmployee(db, row.employee_id);
  if (!employee || !employee.active) {
    throw sessionExpiredError("La sesión ya no corresponde a un empleado activo.");
  }
  const now = input.updatedAt ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) {
    throw new AccessError("INVALID_INPUT", "La fecha de reanudación de sesión no es válida.");
  }

  if (isSessionIdleExpired(row, nowMs)) {
    repo.revokeSession(tokenHash, now, "idle");
    recordSessionExpiry(
      db,
      row,
      now,
      "idle",
      "Sesión expirada por inactividad (idle).",
    );
    throw sessionExpiredError(
      "La sesión expiró por inactividad. Ingresa tu PIN nuevamente.",
      "idle",
    );
  }

  const expiresAtMs = Date.parse(row.expires_at);
  if (Number.isFinite(expiresAtMs) && nowMs >= expiresAtMs) {
    repo.revokeSession(tokenHash, now, "expired");
    recordSessionExpiry(
      db,
      row,
      now,
      "expired",
      "Sesión expirada por fin de jornada.",
    );
    throw sessionExpiredError(
      "La sesión expiró por fin de jornada. Ingresa tu PIN nuevamente.",
      "expired",
    );
  }

  repo.touchLastSeen(tokenHash, now);
  return sessionFromRow(token, { ...row, last_seen_at: now }, employee);
}

/**
 * Job de expiración por inactividad: recorre sesiones activas, revoca las que
 * superan `last_seen_at + idle_minutes` con `revoked_reason='idle'`, audita y
 * emite `auth:expired { reason:'idle', employeeId }`. NO toca `attendance`.
 */
export function expireIdleSessions(
  tx: PosTransaction,
  context: AuthRequestContext = {},
  options: AccesoServiceOptions = {},
): ExpireIdleSessionsResult {
  const now = nowOf(context);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) {
    throw new AccessError("INVALID_INPUT", "La fecha del job de expiración no es válida.");
  }
  const repo = new AccesoRepo(tx.connection);
  const emitter = options.events ?? new AccesoEventEmitter();
  const expired: ExpiredSession[] = [];

  for (const row of repo.listActiveSessions()) {
    if (!isSessionIdleExpired(row, nowMs)) continue;
    if (!repo.revokeSession(row.token_hash, now, "idle")) continue;
    recordSessionExpiry(
      tx.connection,
      row,
      now,
      "idle",
      "Sesión expirada por inactividad (job de sesiones).",
    );
    expired.push({ employeeId: row.employee_id, deviceId: row.device_id, revokedAt: now });
    emitter.authExpired({
      reason: "idle",
      message: "La sesión expiró por inactividad. Ingresa tu PIN nuevamente.",
      employeeId: row.employee_id,
    });
  }

  return { revoked: expired.length, expired };
}

/**
 * Cierre de turno: revoca TODAS las sesiones activas del empleado y cierra su
 * fichaje abierto (`RN-PER-02`). No lo usa la expiración por idle.
 */
export function closeEmployeeSessionsAndAttendance(
  tx: PosTransaction,
  context: AccesoMutationContext,
  input: CloseEmployeeSessionsInput,
  options: AccesoServiceOptions = {},
): CloseEmployeeSessionsResult {
  const employeeId = input.employeeId?.trim();
  if (!employeeId) throw new AccessError("INVALID_INPUT", "El empleado es obligatorio.");
  const updatedAt = nowOf(context);
  const reason: AuthExpiredReason = input.reason ?? "logout";
  const repo = new AccesoRepo(tx.connection);
  const employee = getEmployee(tx.connection, employeeId);
  let attendanceClosed = false;
  if (employee) {
    const closed = closeOpenAttendance(
      tx,
      {
        actorId: context.actorId,
        actorName: context.actorName,
        updatedAt,
        commandId: context.commandId,
        deviceId: context.deviceId,
        ip: context.ip,
      },
      {
        employeeId,
        note: input.note?.trim() || "Cierre de turno",
        at: updatedAt,
        closedBy: context.actorId,
      },
    );
    attendanceClosed = closed !== null;
  }
  const revokedSessions = repo.revokeSessionsByEmployee(employeeId, updatedAt, reason);

  createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
    ip: context.ip,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: employeeId,
    action: "close_shift_sessions",
    detail: input.note?.trim() || "Cierre de turno: sesiones revocadas y fichaje cerrado.",
    newValue: { employeeId, reason, revokedSessions, attendanceClosed },
    commandId: context.commandId,
  });

  if (revokedSessions > 0) {
    (options.events ?? new AccesoEventEmitter()).authExpired({
      reason,
      message: input.note?.trim() || "Turno cerrado. Inicia sesión nuevamente.",
      employeeId,
    });
  }
  return { employeeId, revokedSessions, attendanceClosed };
}

/**
 * Logout explícito: revoca la sesión y cierra el fichaje abierto del empleado.
 * Es idempotente: un token desconocido o ya revocado no lanza error.
 */
export function logout(
  tx: PosTransaction,
  context: AuthRequestContext,
  input: LogoutInput,
  options: AccesoServiceOptions = {},
): LogoutResult {
  const token = input.token?.trim();
  if (!token) return { loggedOut: false, attendanceClosed: false, employeeId: null };
  const repo = new AccesoRepo(tx.connection);
  const tokenHash = hashSessionToken(token);
  const row = repo.findByTokenHash(tokenHash);
  if (!row || row.revoked_at) {
    return { loggedOut: false, attendanceClosed: false, employeeId: row?.employee_id ?? null };
  }

  const updatedAt = nowOf(context);
  const employee = getEmployee(tx.connection, row.employee_id);
  let attendanceClosed = false;
  if (employee) {
    const closed = closeOpenAttendance(
      tx,
      personalContextFor(employee, context),
      { employeeId: employee.id, note: "Cierre de sesión", at: updatedAt },
    );
    attendanceClosed = closed !== null;
  }
  repo.revokeSession(tokenHash, updatedAt, "logout");

  createAuditService(tx.connection, {
    actorId: employee?.id ?? row.employee_id,
    actorName: employee?.name ?? "Empleado",
    deviceId: context.deviceId,
    ip: context.ip,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: row.employee_id,
    action: "logout",
    detail: input.reason?.trim() || "Cierre de sesión explícito.",
    newValue: { employeeId: row.employee_id, attendanceClosed },
    commandId: context.commandId,
  });

  (options.events ?? new AccesoEventEmitter()).authExpired({
    reason: "logout",
    message: input.reason?.trim() || "Sesión cerrada.",
  });
  return { loggedOut: true, attendanceClosed, employeeId: row.employee_id };
}

/**
 * Invalida todas las sesiones activas (restauración de respaldo, F2-06).
 * No cierra fichajes abiertos: el timeout/expiración de sesión no toca
 * asistencia (`RN-PER-02`, `ESP-CFG-49`); solo logout explícito o cierre de
 * turno cierran el fichaje.
 */
/**
 * Revoca las sesiones activas de un empleado sin cerrar su fichaje abierto.
 * Uso: administración de sesiones desde Seguridad (F4-05).
 */
export function revokeEmployeeSessions(
  tx: PosTransaction,
  context: AccesoMutationContext,
  input: { employeeId: string; reason?: string },
  options: AccesoServiceOptions = {},
): { revoked: number } {
  const employeeId = input.employeeId?.trim();
  if (!employeeId) throw new AccessError("INVALID_INPUT", "El empleado es obligatorio.");
  const updatedAt = nowOf(context);
  const repo = new AccesoRepo(tx.connection);
  const revoked = repo.revokeSessionsByEmployee(employeeId, updatedAt, "logout");
  createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
    ip: context.ip,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: employeeId,
    action: "revoke_employee_sessions",
    detail: input.reason?.trim() || "Sesiones revocadas desde Seguridad.",
    newValue: { employeeId, revoked },
    commandId: context.commandId,
  });
  if (revoked > 0) {
    (options.events ?? new AccesoEventEmitter()).authExpired({
      reason: "logout",
      message: input.reason?.trim() || "Sesión revocada por administración.",
      employeeId,
    });
  }
  return { revoked };
}

/** Listado seguro de sesiones activas (sin token ni hash) para el panel admin. */
export function listActiveSessionSummaries(db: SqliteDb): Array<{
  id: string;
  employeeId: string;
  employeeName: string;
  role: string;
  deviceId: string | null;
  idleMinutes: number;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}> {
  return new AccesoRepo(db).listActiveSessions().map(row => {
    const employee = getEmployee(db, row.employee_id);
    return {
      id: createHash("sha256").update(row.token_hash).digest("hex").slice(0, 16),
      employeeId: row.employee_id,
      employeeName: employee?.name ?? row.employee_id,
      role: employee?.role ?? "unknown",
      deviceId: row.device_id,
      idleMinutes: row.idle_minutes,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
    };
  });
}

export function invalidateAllSessions(
  tx: PosTransaction,
  context: AccesoMutationContext,
  input: InvalidateSessionsInput,
  options: AccesoServiceOptions = {},
): { revoked: number } {
  if (!AUTH_EXPIRED_REASONS.includes(input.reason)) {
    throw new AccessError("INVALID_INPUT", `Motivo de expiración desconocido: ${String(input.reason)}`);
  }
  const updatedAt = nowOf(context);
  const repo = new AccesoRepo(tx.connection);
  const revoked = repo.revokeAllActive(updatedAt, input.reason);

  createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
    ip: context.ip,
  }).record({
    module: "acceso",
    entity: "session",
    entityId: null,
    action: "invalidate_all",
    detail: input.message?.trim() || `Sesiones invalidadas (${input.reason}).`,
    newValue: { reason: input.reason, revoked },
    commandId: context.commandId,
  });

  (options.events ?? new AccesoEventEmitter()).authExpired({
    reason: input.reason,
    ...(input.message ? { message: input.message } : {}),
  });
  return { revoked };
}
