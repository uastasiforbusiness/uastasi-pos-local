/**
 * Guard transversal de permisos (`RT-18`, F0-05).
 *
 * Adaptador delgado sobre `server/modules/acceso/service.ts`: el módulo Acceso
 * es el único que decide autorización; este middleware solo la aplica a la
 * entrada de un router o handler.
 */

import {
  AccessError,
  assertPermission,
  checkPermission,
  type Actor,
  type Permission,
  type PermissionCheck,
  type Role,
} from "../modules/acceso/service";

export type PermissionContext = {
  actor: Pick<Actor, "id" | "name" | "role">;
  deviceId?: string | null;
  ip?: string | null;
  /** Override de manager explícito y auditado (p. ej. void de cajero). */
  managerOverride?: boolean;
};

export type PermissionGuard = (context: PermissionContext) => PermissionCheck;

/** Crea un guard reutilizable para un permiso concreto. */
export function requirePermission(permission: Permission): PermissionGuard {
  return (context: PermissionContext) =>
    assertPermission(context.actor, permission, {
      managerOverride: context.managerOverride === true,
    });
}

/** Aplica el guard una sola vez sobre un contexto ya resuelto. */
export function guardPermission(
  context: PermissionContext,
  permission: Permission,
): PermissionCheck {
  return requirePermission(permission)(context);
}

export function roleCan(
  role: Role,
  permission: Permission,
  options: { managerOverride?: boolean } = {},
): boolean {
  return checkPermission(role, permission, options).allowed;
}

/** Guard por rol reutilizable desde routers tRPC (`UNAUTHORIZED`/`FORBIDDEN`). */
export type RoleGuard = (context: PermissionContext) => void;

export function requireRoles(roles: readonly Role[]): RoleGuard {
  const allowed = [...roles];
  return (context: PermissionContext) => {
    if (!allowed.includes(context.actor.role)) {
      throw new AccessError(
        "PERMISSION_DENIED",
        `El rol ${context.actor.role} no está autorizado para esta operación.`,
      );
    }
  };
}

export function guardRoles(context: PermissionContext, roles: readonly Role[]): void {
  requireRoles(roles)(context);
}

/**
 * Politica de titularidad del turno (`RN-CAJ-07`, F2-18).
 *
 * - Admin puede cerrar cualquier turno (excepcion auditada por Caja).
 * - Un cajero solo puede cerrar el turno que abrio (`opened_by`).
 * - Un turno legacy sin titular solo lo puede cerrar Admin.
 */
export function canCloseShift(
  actor: Pick<Actor, "id" | "role">,
  shiftOwnerId: string | null | undefined,
): boolean {
  if (actor.role === "admin") return true;
  const ownerId = typeof shiftOwnerId === "string" ? shiftOwnerId.trim() : "";
  if (!ownerId) return false;
  return actor.id === ownerId;
}
