import type { PrintBlock } from "../types";

/** Banner de reimpresión manual (`RN-IMP-06`). */
export function reprintBanner(): PrintBlock {
  return {
    text: "*** REIMPRESIÓN / COPIA ***",
    align: "center",
    bold: true,
    doubleHeight: true,
  };
}

/** Etiqueta legible de un rol para tickets. */
export const ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  cashier: "Cajero",
  waiter: "Mesero",
  kitchen: "Cocina",
  courier: "Repartidor",
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}
