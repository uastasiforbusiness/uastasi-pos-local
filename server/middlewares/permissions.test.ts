import { describe, expect, it } from "vitest";
import {
  AccessError,
  PERMISSIONS,
  ROLES,
  assertPermission,
  checkPermission,
  hasPermission,
  permissionsForRole,
  type Permission,
  type Role,
} from "../modules/acceso/service";
import { canCloseShift, guardPermission, requirePermission, roleCan } from "./permissions";
import { toTrpcError } from "../trpc/errors";

const MATRIX: Record<Role, readonly Permission[]> = {
  admin: [...PERMISSIONS],
  cashier: [
    "pos.operate",
    "tables.manage",
    "delivery.operate",
    "cash.operate",
    "reports.operational",
  ],
  waiter: ["pos.operate", "tables.manage"],
  kitchen: ["kds.view"],
  courier: ["delivery.operate"],
};

describe("guard de permisos (F0-05, RT-18)", () => {
  for (const role of ROLES) {
    it(`aplica el guard de cada acción al rol ${role}, sin override`, () => {
      const context = { actor: { id: "test-actor", name: "Actor", role } };
      for (const permission of PERMISSIONS) {
        const invoke = () => guardPermission(context, permission);
        if (MATRIX[role].includes(permission)) {
          expect(invoke(), permission).toEqual({ allowed: true, requiresManagerOverride: false });
        } else {
          expect(invoke, permission).toThrow(AccessError);
          try {
            invoke();
          } catch (error) {
            expect(toTrpcError(error), permission).toMatchObject({
              code: "FORBIDDEN",
              cause: { code: "PERMISSION_DENIED" },
            });
          }
        }
      }
    });
  }

  it("respeta la matriz de docs/reglas.md §7 para cada rol", () => {
    for (const role of ROLES) {
      for (const permission of PERMISSIONS) {
        const expected =
          MATRIX[role].includes(permission) ||
          (role === "cashier" && permission === "sales.void");
        expect(
          hasPermission(role, permission, { managerOverride: true }),
          `${role} / ${permission}`,
        ).toBe(expected);
      }
      expect(permissionsForRole(role)).toEqual(MATRIX[role]);
    }
  });

  it("solo Admin ejerce configuración, personal, catálogo y auditoría", () => {
    for (const permission of [
      "admin.configure",
      "staff.manage",
      "catalog.manage",
      "reports.audit",
    ] as const) {
      expect(hasPermission("admin", permission)).toBe(true);
      for (const role of ["cashier", "waiter", "kitchen", "courier"] as const) {
        expect(hasPermission(role, permission), `${role} / ${permission}`).toBe(false);
      }
    }
  });

  it("Cocina/Barra solo ve KDS y Repartidor solo opera delivery", () => {
    expect(permissionsForRole("kitchen")).toEqual(["kds.view"]);
    expect(permissionsForRole("courier")).toEqual(["delivery.operate"]);
  });

  it("void/descuento de Cajero exige override de manager", () => {
    expect(checkPermission("cashier", "sales.void")).toEqual({
      allowed: false,
      requiresManagerOverride: true,
    });
    expect(checkPermission("cashier", "sales.void", { managerOverride: true })).toEqual({
      allowed: true,
      requiresManagerOverride: true,
    });
    expect(checkPermission("admin", "sales.void")).toEqual({
      allowed: true,
      requiresManagerOverride: false,
    });
    expect(checkPermission("waiter", "sales.void", { managerOverride: true }).allowed).toBe(
      false,
    );
  });

  it("lanza PERMISSION_DENIED cuando el rol no tiene el permiso", () => {
    try {
      assertPermission({ role: "kitchen" }, "pos.operate");
      throw new Error("debió lanzar");
    } catch (error) {
      expect(error).toBeInstanceOf(AccessError);
      expect((error as AccessError).code).toBe("PERMISSION_DENIED");
    }
  });

  it("el middleware delega en el guard de Acceso", () => {
    const guard = requirePermission("cash.operate");
    expect(
      guard({ actor: { id: "e1", name: "Cajera", role: "cashier" } }).allowed,
    ).toBe(true);
    expect(() =>
      guardPermission(
        { actor: { id: "e2", name: "Cocinero", role: "kitchen" } },
        "cash.operate",
      ),
    ).toThrow(AccessError);
    expect(roleCan("courier", "delivery.operate")).toBe(true);
    expect(roleCan("courier", "pos.operate")).toBe(false);
  });

  it("politica de titularidad del turno (F2-18): cajero solo el propio, Admin cualquiera", () => {
    const owner = { id: "e-cash-1", role: "cashier" as const };
    const other = { id: "e-cash-2", role: "cashier" as const };
    const admin = { id: "e-admin", role: "admin" as const };
    expect(canCloseShift(owner, "e-cash-1")).toBe(true);
    expect(canCloseShift(other, "e-cash-1")).toBe(false);
    expect(canCloseShift(admin, "e-cash-1")).toBe(true);
    expect(canCloseShift(admin, "e-admin")).toBe(true);
    expect(canCloseShift(other, "")).toBe(false);
    expect(canCloseShift(admin, "")).toBe(true);
  });
});
