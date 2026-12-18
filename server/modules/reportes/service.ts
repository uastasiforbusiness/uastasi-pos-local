/**
 * Módulo Reportes — API pública (RT-12).
 *
 * Proyecciones de solo lectura sobre ventas confirmadas, ledger de inventario
 * y asistencia (`RT-16`, `RN-REP-02`). No muta datos, no emite eventos ni
 * escribe auditoría. La utilidad y el costo laboral se etiquetan como
 * **aproximados** (`RN-PER-05`).
 */

import type { SqliteDb } from "../../db/sqlite";
import { roundHalfUp, sumCents } from "../../../shared/money";
import type { AuditEntry } from "../../../shared/types";
import { listAuditEntries } from "../auditoria/service";
import { listProducts } from "../catalogo/service";
import { getShift } from "../caja/service";
import { listStock } from "../inventario/service";
import { listAttendance, listEmployees } from "../personal/service";
import { listSales } from "../ventas/service";

export type ReportesErrorCode = "INVALID_INPUT" | "NOT_FOUND";

export class ReportesError extends Error {
  constructor(
    readonly code: ReportesErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ReportesError";
  }
}

export const APPROXIMATE_PROFIT_LABEL = "Utilidad aproximada";
export const APPROXIMATE_LABOR_DISCLAIMER =
  "Costo laboral aproximado: horas × tarifa; no incluye impuestos patronales ni prestaciones.";
export const APPROXIMATE_PROFIT_DISCLAIMER =
  "Utilidad aproximada = ingresos − costo de producto − costo laboral; no incluye impuestos patronales ni prestaciones.";

export type BuildReportsInput = {
  from?: string;
  to?: string;
  /** Si viene, la ventana es la del turno (`openedAt` → `closedAt` o `now`). */
  shiftId?: string;
  /** Reloj inyectable para ventanas abiertas o pruebas. */
  now?: string;
};

export type LowStockItem = {
  productId: string;
  name: string;
  stock: number;
  minStock: number;
};

export type OperationalReport = {
  generatedAt: string;
  window: { from: string; to: string };
  salesCount: number;
  revenueCents: number;
  subtotalCents: number;
  taxCents: number;
  productCostCents: number;
  averageTicketCents: number;
  labor: {
    hours: number;
    costCents: number;
    approximate: true;
    disclaimer: string;
  };
  approximateProfitCents: number;
  approximateProfitLabel: string;
  approximate: true;
  profitDisclaimer: string;
  lowStock: LowStockItem[];
};

function requireIso(value: string, field: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new ReportesError("INVALID_INPUT", `${field} debe ser una fecha ISO-8601 válida.`);
  }
  return new Date(parsed).toISOString();
}

function resolveWindow(db: SqliteDb, input: BuildReportsInput): { from: string; to: string; generatedAt: string } {
  const now = input.now ? requireIso(input.now, "now") : new Date().toISOString();
  if (input.shiftId) {
    const shift = getShift(db, input.shiftId);
    if (!shift) throw new ReportesError("NOT_FOUND", `No existe el turno ${input.shiftId}.`);
    return {
      from: shift.openedAt,
      to: shift.closedAt ?? now,
      generatedAt: now,
    };
  }
  const to = input.to ? requireIso(input.to, "to") : now;
  const from = input.from
    ? requireIso(input.from, "from")
    : `${to.slice(0, 10)}T00:00:00.000Z`;
  if (Date.parse(from) > Date.parse(to)) {
    throw new ReportesError("INVALID_INPUT", "El inicio del reporte no puede ser posterior al fin.");
  }
  return { from, to, generatedAt: now };
}

/**
 * Construye el reporte operativo (Caja/Admin) en centavos enteros.
 * Solo lee servicios de los módulos dueños; nunca escribe (`RT-16`).
 */
export function buildReports(db: SqliteDb, input: BuildReportsInput = {}): OperationalReport {
  const { from, to, generatedAt } = resolveWindow(db, input);

  const sales = listSales(db, { from, to, limit: 1000 });
  const revenueCents = sumCents(sales.map(sale => sale.totalCents));
  const subtotalCents = sumCents(sales.map(sale => sale.subtotalCents));
  const taxCents = sumCents(sales.map(sale => sale.taxCents));
  const productCostCents = sumCents(sales.map(sale => sale.costCents));
  const averageTicketCents =
    sales.length > 0 ? roundHalfUp(revenueCents / sales.length) : 0;

  const employees = new Map(listEmployees(db).map(employee => [employee.id, employee]));
  const attendance = listAttendance(db, { from, to, limit: 1000 });
  let laborHours = 0;
  let laborCostCents = 0;
  for (const entry of attendance) {
    const start = Math.max(Date.parse(entry.checkIn), Date.parse(from));
    const end = Math.min(Date.parse(entry.checkOut ?? to), Date.parse(to));
    if (end <= start) continue;
    const hours = (end - start) / 3_600_000;
    laborHours += hours;
    const rateCentsPerHour = employees.get(entry.employeeId)?.rateCentsPerHour ?? 0;
    laborCostCents += roundHalfUp(hours * rateCentsPerHour);
  }

  const stockByProduct = new Map(listStock(db).map(row => [row.productId, row.stock]));
  const lowStock = listProducts(db, { activeOnly: true })
    .filter(product => product.trackStock)
    .map(product => ({
      productId: product.id,
      name: product.name,
      stock: stockByProduct.get(product.id) ?? 0,
      minStock: product.minStock,
    }))
    .filter(item => item.stock <= item.minStock)
    .sort((left, right) => left.name.localeCompare(right.name));

  const approximateProfitCents = revenueCents - productCostCents - laborCostCents;

  return {
    generatedAt,
    window: { from, to },
    salesCount: sales.length,
    revenueCents,
    subtotalCents,
    taxCents,
    productCostCents,
    averageTicketCents,
    labor: {
      hours: Math.round(laborHours * 10_000) / 10_000,
      costCents: laborCostCents,
      approximate: true,
      disclaimer: APPROXIMATE_LABOR_DISCLAIMER,
    },
    approximateProfitCents,
    approximateProfitLabel: APPROXIMATE_PROFIT_LABEL,
    approximate: true,
    profitDisclaimer: APPROXIMATE_PROFIT_DISCLAIMER,
    lowStock,
  };
}

export type AuditReportFilter = {
  actor?: string;
  module?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
};

export type AuditReport = {
  generatedAt: string;
  total: number; // legacy serialization only: conteo de entradas de auditoría, no importe monetario
  entries: AuditEntry[];
  summary: {
    byAction: Record<string, number>;
    byModule: Record<string, number>;
  };
};

/** Reporte de auditoría (solo Admin): proyección read-only de `audit_log`. */
export function buildAuditReport(
  db: SqliteDb,
  input: AuditReportFilter = {},
): AuditReport {
  const entries = listAuditEntries(db, {
    actorId: input.actor?.trim() || undefined,
    module: input.module?.trim() || undefined,
    action: input.action?.trim() || undefined,
    from: input.from,
    to: input.to,
    limit: input.limit ?? 200,
  });
  const byAction: Record<string, number> = {};
  const byModule: Record<string, number> = {};
  for (const entry of entries) {
    byAction[entry.action] = (byAction[entry.action] ?? 0) + 1;
    byModule[entry.module] = (byModule[entry.module] ?? 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    total: entries.length,
    entries,
    summary: { byAction, byModule },
  };
}
