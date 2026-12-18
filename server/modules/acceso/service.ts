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
 */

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

export type AccessErrorCode = "PERMISSION_DENIED" | "AUTH_FAILED" | "SESSION_EXPIRED";

export class AccessError extends Error {
  constructor(
    readonly code: AccessErrorCode,
    message: string,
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
