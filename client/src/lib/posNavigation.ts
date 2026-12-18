/** Navegación por rol y etiquetas de vistas (F2-09). */

import type { Role } from "@shared/types";
import type { SnapshotSettings } from "./posSnapshot";

export type PosViewKey =
  | "pos"
  | "tables"
  | "kds"
  | "delivery"
  | "cash"
  | "catalog"
  | "inventory"
  | "staff"
  | "reports"
  | "settings";

export const VIEW_LABELS: Record<PosViewKey, string> = {
  pos: "Punto de venta",
  tables: "Mesas",
  kds: "Cocina y bar",
  delivery: "Delivery",
  cash: "Caja",
  catalog: "Catálogo",
  inventory: "Inventario",
  staff: "Personal",
  reports: "Reportes",
  settings: "Configuración",
};

/**
 * Matriz base de vistas por rol según docs/reglas.md §7:
 * cajero → Pos/Mesas/Caja; cocina → Kds; mesero → Pos/Mesas; admin → todas.
 */
export const VIEWS_BY_ROLE: Record<Role, readonly PosViewKey[]> = {
  admin: ["pos", "tables", "kds", "delivery", "cash", "catalog", "inventory", "staff", "reports", "settings"],
  cashier: ["pos", "tables", "cash"],
  waiter: ["pos", "tables"],
  kitchen: ["kds"],
  courier: ["delivery"],
};

export function defaultViewForRole(role: Role): PosViewKey {
  if (role === "kitchen") return "kds";
  if (role === "courier") return "delivery";
  return "pos";
}

/** Aplica los feature flags del perfil sin ampliar vistas de un rol. */
export function allowedViewsForRole(role: Role, settings: SnapshotSettings): PosViewKey[] {
  return VIEWS_BY_ROLE[role].filter(view => {
    if (role === "admin" || role === "courier") return true;
    if (view === "tables") return settings.features.tables;
    if (view === "delivery") return settings.features.delivery || settings.features.pickup;
    return true;
  });
}
