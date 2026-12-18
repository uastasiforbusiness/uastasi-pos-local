/**
 * Módulo Reportes — API pública (RT-12).
 *
 * Proyecciones de solo lectura sobre ventas confirmadas, ledger de inventario
 * y asistencia (`RT-16`, `RN-REP-02`). No muta datos, no emite eventos ni
 * escribe auditoría. La utilidad y el costo laboral se etiquetan como
 * **aproximados** (`RN-PER-05`).
 */

import { DEFAULT_SETTINGS } from "../../../shared/settings";
import type { SqliteDb } from "../../db/sqlite";
import { roundHalfUp, sumCents } from "../../../shared/money";
import type {
  AuditEntry,
  PaymentMethod,
  Role,
  Sale,
  Shift,
} from "../../../shared/types";
import {
  FRAUD_THRESHOLDS,
  exportAuditCsv,
  fraudSignals,
  listAuditEntries,
  type FraudSignal,
  type FraudThresholds,
} from "../auditoria/service";
import { getSetting } from "../configuracion/service";
import { listCategories, listProducts } from "../catalogo/service";
import {
  expectedCashCents,
  getOpenShift,
  getShift,
  listCashMovements,
  listShifts,
} from "../caja/service";
import { getOrder } from "../comandas/service";
import { listStock } from "../inventario/service";
import { listAttendance, listEmployees } from "../personal/service";
import { listSales } from "../ventas/service";

export type ReportesErrorCode = "INVALID_INPUT" | "NOT_FOUND" | "PERMISSION_DENIED";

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
  "Utilidad aproximada = ventas − costo de insumos − costo laboral (aproximado, no incluye mermas ni gastos fijos ni impuestos patronales).";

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

/* -------------------------------------------------------------------------- */
/* F4-04: umbrales, reportes por turno, CSV y señales de fraude               */
/* -------------------------------------------------------------------------- */

export const CSV_BOM = "\uFEFF";
export const MAX_EXPORT_ROWS = 10_000;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;
export const REPORT_LABOR_TARGET_MIN = 25;
export const REPORT_LABOR_TARGET_MAX = 35;

export type ReportViewer = { id: string; role: Role };

export type ReportThresholds = {
  laborTargetMin: number;
  laborTargetMax: number;
  lowStockDefault: number;
  cashDifferencePercent: number;
  cashDifferenceCents: number;
  maxDiscountPercent: number;
  maxDiscountCents: number;
  fraudSignalsEnabled: boolean;
};

function readNumberSetting(db: SqliteDb, key: string, fallback: number): number {
  const entry = getSetting(db, key);
  return typeof entry?.value === "number" && Number.isFinite(entry.value) ? entry.value : fallback;
}

function readBooleanSetting(db: SqliteDb, key: string, fallback: boolean): boolean {
  const entry = getSetting(db, key);
  return typeof entry?.value === "boolean" ? entry.value : fallback;
}

/** Umbrales efectivos de la categoría `reports` (defaults de `shared/settings.ts`). */
export function getReportThresholds(db: SqliteDb): ReportThresholds {
  const defaults = DEFAULT_SETTINGS.reports;
  return {
    laborTargetMin: readNumberSetting(db, "reports.labor_target_pct_min", defaults.labor_target_pct_min),
    laborTargetMax: readNumberSetting(db, "reports.labor_target_pct_max", defaults.labor_target_pct_max),
    lowStockDefault: readNumberSetting(db, "reports.low_stock_default", defaults.low_stock_default),
    cashDifferencePercent: readNumberSetting(
      db,
      "reports.cash_difference_percent",
      defaults.cash_difference_percent,
    ),
    cashDifferenceCents: readNumberSetting(
      db,
      "reports.cash_difference_cents",
      defaults.cash_difference_cents,
    ),
    maxDiscountPercent: readNumberSetting(db, "reports.max_discount_percent", defaults.max_discount_percent),
    maxDiscountCents: readNumberSetting(db, "reports.max_discount_cents", defaults.max_discount_cents),
    fraudSignalsEnabled: readBooleanSetting(
      db,
      "reports.fraud_signals_enabled",
      defaults.fraud_signals_enabled,
    ),
  };
}

/** Advertencias de rango (ESP-CFG-88): fuera de 25–35 % se advierte, no se bloquea. */
export function reportThresholdWarnings(thresholds: ReportThresholds): string[] {
  const warnings: string[] = [];
  if (thresholds.laborTargetMin > thresholds.laborTargetMax) {
    warnings.push("El objetivo laboral mínimo no puede ser mayor que el máximo.");
  }
  if (thresholds.laborTargetMin < REPORT_LABOR_TARGET_MIN) {
    warnings.push(`El objetivo laboral mínimo está por debajo del rango recomendado (${REPORT_LABOR_TARGET_MIN}–${REPORT_LABOR_TARGET_MAX} %).`);
  }
  if (thresholds.laborTargetMax > REPORT_LABOR_TARGET_MAX) {
    warnings.push(`El objetivo laboral máximo está por encima del rango recomendado (${REPORT_LABOR_TARGET_MIN}–${REPORT_LABOR_TARGET_MAX} %).`);
  }
  return warnings;
}

export type ReportFilterInput = {
  shiftId?: string;
  from?: string;
  to?: string;
  now?: string;
  cashierId?: string;
  paymentMethod?: PaymentMethod;
  page?: number;
  pageSize?: number;
};

export type ResolvedReportFilters = {
  from: string;
  to: string;
  shiftId: string | null;
  cashierId: string | null;
  paymentMethod: PaymentMethod | null;
  page: number;
  pageSize: number;
};

export type PaymentMethodTotal = {
  method: string;
  label: string;
  amountCents: number;
  count: number;
};

export type CategoryTotal = {
  categoryId: string;
  categoryName: string;
  qty: number;
  revenueCents: number;
  costCents: number;
};

export type ProductTotal = {
  productId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  qty: number;
  revenueCents: number;
  costCents: number;
};

export type CashSummary = {
  shiftId: string;
  shiftCode: string;
  status: "open" | "closed";
  openingFloatCents: number;
  expectedCashCents: number;
  countedCashCents: number | null;
  differenceCents: number | null;
  movementsInCents: number;
  movementsOutCents: number;
  movementsCount: number;
};

export type ShiftReport = OperationalReport & {
  shift: Shift | null;
  filters: ResolvedReportFilters;
  byPaymentMethod: PaymentMethodTotal[];
  byCategory: CategoryTotal[];
  productsSold: ProductTotal[];
  topProducts: ProductTotal[];
  cashSummary: CashSummary | null;
};

export type SalesReportPage = ShiftReport & {
  sales: Sale[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number; hasMore: boolean };
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: "Efectivo",
  card: "Tarjeta",
  transfer: "Transferencia",
  mixed: "Pago mixto",
};

function normalizeBound(value: string, endOfDay: boolean): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}${endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z"}`;
  }
  return requireIso(trimmed, endOfDay ? "to" : "from");
}

function currentCashierShift(db: SqliteDb, viewer: ReportViewer): Shift | null {
  const open = getOpenShift(db);
  return open && open.openedBy === viewer.id ? open : null;
}

function buildCashSummary(db: SqliteDb, shift: Shift): CashSummary {
  const movements = listCashMovements(db, shift.id);
  const movementsInCents = sumCents(
    movements.filter(movement => movement.type === "in").map(movement => movement.amountCents),
  );
  const movementsOutCents = sumCents(
    movements.filter(movement => movement.type === "out").map(movement => movement.amountCents),
  );
  const expected =
    shift.status === "closed" && shift.expectedCashCents !== null
      ? shift.expectedCashCents
      : expectedCashCents(db, shift.id);
  return {
    shiftId: shift.id,
    shiftCode: shift.code,
    status: shift.status,
    openingFloatCents: shift.openingFloatCents,
    expectedCashCents: expected,
    countedCashCents: shift.countedCashCents,
    differenceCents: shift.differenceCents,
    movementsInCents,
    movementsOutCents,
    movementsCount: movements.length,
  };
}

function fetchSalesUpTo(db: SqliteDb, filter: { from: string; to: string; shiftId?: string }, maxRows: number): Sale[] {
  const collected: Sale[] = [];
  const seen = new Set<string>();
  let to = filter.to;
  while (collected.length < maxRows) {
    const remaining = maxRows - collected.length;
    const batch = listSales(db, {
      ...(filter.shiftId ? { shiftId: filter.shiftId } : {}),
      from: filter.from,
      to,
      limit: Math.min(1000, remaining),
    });
    if (batch.length === 0) break;
    let added = 0;
    for (const sale of batch) {
      if (seen.has(sale.id)) continue;
      seen.add(sale.id);
      collected.push(sale);
      added += 1;
    }
    if (batch.length < Math.min(1000, remaining) || added === 0) break;
    const oldest = batch[batch.length - 1]!.createdAt;
    const nextTo = new Date(Date.parse(oldest) - 1).toISOString();
    if (nextTo >= to) break;
    to = nextTo;
  }
  return collected.slice(0, maxRows);
}

function resolveScope(
  db: SqliteDb,
  viewer: ReportViewer,
  input: ReportFilterInput,
  options: { allSales?: boolean } = {},
): { shift: Shift | null; filters: ResolvedReportFilters; empty: boolean; hasOverlap: boolean } {
  if (viewer.role !== "admin" && viewer.role !== "cashier") {
    throw new ReportesError("PERMISSION_DENIED", "Solo Caja o Admin pueden consultar reportes operativos.");
  }
  const now = input.now ? requireIso(input.now, "now") : new Date().toISOString();
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(
    options.allSales ? MAX_EXPORT_ROWS : MAX_PAGE_SIZE,
    Math.max(1, Math.floor(input.pageSize ?? DEFAULT_PAGE_SIZE)),
  );
  if (viewer.role === "admin") {
    let shift: Shift | null = null;
    if (input.shiftId) {
      shift = getShift(db, input.shiftId);
      if (!shift) throw new ReportesError("NOT_FOUND", `No existe el turno ${input.shiftId}.`);
    }
    let from: string;
    let to: string;
    let hasOverlap = true;
    if (shift) {
      const shiftTo = shift.closedAt ?? now;
      const requestedFrom = input.from ? normalizeBound(input.from, false) : shift.openedAt;
      const requestedTo = input.to ? normalizeBound(input.to, true) : shiftTo;
      if (Date.parse(requestedFrom) > Date.parse(requestedTo)) {
        throw new ReportesError("INVALID_INPUT", "El inicio del reporte no puede ser posterior al fin.");
      }
      from = new Date(Math.max(Date.parse(requestedFrom), Date.parse(shift.openedAt))).toISOString();
      to = new Date(Math.min(Date.parse(requestedTo), Date.parse(shiftTo))).toISOString();
      if (Date.parse(from) > Date.parse(to)) hasOverlap = false;
    } else {
      to = input.to ? normalizeBound(input.to, true) : now;
      from = input.from ? normalizeBound(input.from, false) : `${to.slice(0, 10)}T00:00:00.000Z`;
      if (Date.parse(from) > Date.parse(to)) {
        throw new ReportesError("INVALID_INPUT", "El inicio del reporte no puede ser posterior al fin.");
      }
    }
    return {
      shift,
      hasOverlap,
      empty: false,
      filters: {
        from,
        to,
        shiftId: shift?.id ?? null,
        cashierId: input.cashierId?.trim() || null,
        paymentMethod: input.paymentMethod ?? null,
        page,
        pageSize,
      },
    };
  }

  // Cajero: únicamente su turno abierto actual. Nunca otro turno ni otro cajero.
  if (input.shiftId) {
    const own = currentCashierShift(db, viewer);
    if (!own || own.id !== input.shiftId) {
      throw new ReportesError("PERMISSION_DENIED", "Solo puedes consultar tu turno actual.");
    }
  }
  if (input.cashierId && input.cashierId !== viewer.id) {
    throw new ReportesError("PERMISSION_DENIED", "No puedes consultar reportes de otro cajero.");
  }
  const shift = currentCashierShift(db, viewer);
  const requestedTo = input.to ? normalizeBound(input.to, true) : now;
  const requestedFrom = input.from
    ? normalizeBound(input.from, false)
    : shift?.openedAt ?? `${requestedTo.slice(0, 10)}T00:00:00.000Z`;
  if (Date.parse(requestedFrom) > Date.parse(requestedTo)) {
    throw new ReportesError("INVALID_INPUT", "El inicio del reporte no puede ser posterior al fin.");
  }
  if (!shift) {
    return {
      shift: null,
      hasOverlap: false,
      empty: true,
      filters: {
        from: requestedFrom,
        to: requestedTo,
        shiftId: null,
        cashierId: viewer.id,
        paymentMethod: input.paymentMethod ?? null,
        page,
        pageSize,
      },
    };
  }
  const shiftTo = shift.closedAt ?? now;
  const from = new Date(Math.max(Date.parse(requestedFrom), Date.parse(shift.openedAt))).toISOString();
  const to = new Date(Math.min(Date.parse(requestedTo), Date.parse(shiftTo))).toISOString();
  const hasOverlap = Date.parse(from) <= Date.parse(to);
  return {
    shift,
    hasOverlap,
    empty: false,
    filters: {
      from: hasOverlap ? from : requestedFrom,
      to: hasOverlap ? to : requestedTo,
      shiftId: shift.id,
      cashierId: viewer.id,
      paymentMethod: input.paymentMethod ?? null,
      page,
      pageSize,
    },
  };
}

type OperationalCore = {
  sales: Sale[];
  report: OperationalReport;
  byPaymentMethod: PaymentMethodTotal[];
  byCategory: CategoryTotal[];
  productsSold: ProductTotal[];
};

function buildOperationalCore(
  db: SqliteDb,
  from: string,
  to: string,
  generatedAt: string,
  shiftId: string | null,
  cashierId: string | null,
  paymentMethod: PaymentMethod | null,
  hasOverlap: boolean,
): OperationalCore {
  const rawSales = hasOverlap
    ? fetchSalesUpTo(db, { from, to, ...(shiftId ? { shiftId } : {}) }, MAX_EXPORT_ROWS)
    : [];
  const sales = rawSales.filter(sale => {
    if (cashierId && sale.employeeId !== cashierId) return false;
    if (paymentMethod) {
      if (paymentMethod === "mixed") return sale.paymentMethod === "mixed";
      return (
        sale.paymentMethod === paymentMethod ||
        sale.payments.some(payment => payment.method === paymentMethod)
      );
    }
    return true;
  });

  const revenueCents = sumCents(sales.map(sale => sale.totalCents));
  const subtotalCents = sumCents(sales.map(sale => sale.subtotalCents));
  const taxCents = sumCents(sales.map(sale => sale.taxCents));
  const productCostCents = sumCents(sales.map(sale => sale.costCents));
  const averageTicketCents = sales.length > 0 ? roundHalfUp(revenueCents / sales.length) : 0;

  const employees = new Map(listEmployees(db).map(employee => [employee.id, employee]));
  const attendance = hasOverlap ? listAttendance(db, { from, to, limit: 1000 }) : [];
  let laborHours = 0;
  let laborCostCents = 0;
  for (const entry of attendance) {
    const start = Math.max(Date.parse(entry.checkIn), Date.parse(from));
    const end = Math.min(Date.parse(entry.checkOut ?? to), Date.parse(to));
    if (end <= start) continue;
    const hours = (end - start) / 3_600_000;
    laborHours += hours;
    laborCostCents += roundHalfUp(hours * (employees.get(entry.employeeId)?.rateCentsPerHour ?? 0));
  }

  const paymentTotals = new Map<string, { amountCents: number; saleIds: Set<string> }>();
  for (const sale of sales) {
    const allocations = sale.payments.length > 0
      ? sale.payments
      : sale.totalCents > 0
        ? [{ method: sale.paymentMethod, amountCents: sale.totalCents }]
        : [];
    for (const payment of allocations) {
      const key = String(payment.method);
      const current = paymentTotals.get(key) ?? { amountCents: 0, saleIds: new Set<string>() };
      current.amountCents += payment.amountCents;
      current.saleIds.add(sale.id);
      paymentTotals.set(key, current);
    }
  }
  const byPaymentMethod: PaymentMethodTotal[] = Array.from(paymentTotals.entries())
    .map(([method, value]) => ({
      method,
      label: PAYMENT_METHOD_LABELS[method] ?? method,
      amountCents: value.amountCents,
      count: value.saleIds.size,
    }))
    .sort((left, right) => right.amountCents - left.amountCents);

  const categoryNames = new Map(listCategories(db).map(category => [category.id, category.name]));
  const orderCache = new Map<string, ReturnType<typeof getOrder>>();
  const categoryMap = new Map<string, CategoryTotal>();
  const productMap = new Map<string, ProductTotal>();
  for (const sale of sales) {
    for (const orderId of sale.orderIds) {
      if (!orderCache.has(orderId)) orderCache.set(orderId, getOrder(db, orderId));
      const order = orderCache.get(orderId);
      if (!order) continue;
      for (const item of order.items) {
        const revenue = item.unitPriceCents * item.qty;
        const cost = item.unitCostCents * item.qty;
        const categoryName = categoryNames.get(item.categoryId) ?? "Sin categoría";
        const category = categoryMap.get(item.categoryId) ?? {
          categoryId: item.categoryId,
          categoryName,
          qty: 0,
          revenueCents: 0,
          costCents: 0,
        };
        category.qty += item.qty;
        category.revenueCents += revenue;
        category.costCents += cost;
        categoryMap.set(item.categoryId, category);
        const product = productMap.get(item.productId) ?? {
          productId: item.productId,
          name: item.name,
          categoryId: item.categoryId,
          categoryName,
          qty: 0,
          revenueCents: 0,
          costCents: 0,
        };
        product.qty += item.qty;
        product.revenueCents += revenue;
        product.costCents += cost;
        productMap.set(item.productId, product);
      }
    }
  }
  const byCategory = Array.from(categoryMap.values()).sort(
    (left, right) => right.revenueCents - left.revenueCents,
  );
  const productsSold = Array.from(productMap.values()).sort(
    (left, right) => right.qty - left.qty || right.revenueCents - left.revenueCents,
  );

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
  const report: OperationalReport = {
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
  return { sales, report, byPaymentMethod, byCategory, productsSold };
}

function buildReportData(
  db: SqliteDb,
  viewer: ReportViewer,
  input: ReportFilterInput,
  options: { allSales?: boolean } = {},
): SalesReportPage {
  const scope = resolveScope(db, viewer, input, options);
  const core = buildOperationalCore(
    db,
    scope.filters.from,
    scope.filters.to,
    input.now ? requireIso(input.now, "now") : new Date().toISOString(),
    scope.filters.shiftId,
    viewer.role === "admin" ? scope.filters.cashierId : null,
    scope.filters.paymentMethod,
    scope.hasOverlap,
  );
  const total = core.sales.length;
  const page = scope.filters.page;
  const pageSize = scope.filters.pageSize;
  const start = (page - 1) * pageSize;
  const pageSales = core.sales.slice(start, start + pageSize);
  const cashSummary = scope.shift ? buildCashSummary(db, scope.shift) : null;
  const report: SalesReportPage = {
    ...core.report,
    shift: scope.shift,
    filters: scope.filters,
    byPaymentMethod: core.byPaymentMethod,
    byCategory: core.byCategory,
    productsSold: core.productsSold,
    topProducts: core.productsSold.slice(0, 10),
    cashSummary,
    sales: pageSales,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      hasMore: start + pageSales.length < total,
    },
  };
  if (scope.empty) {
    report.sales = [];
    report.pagination = { page, pageSize, total: 0, totalPages: 0, hasMore: false };
  }
  return report;
}

/** Resumen operativo del turno/rango (sin listado paginado de ventas). */
export function buildShiftReport(db: SqliteDb, viewer: ReportViewer, input: ReportFilterInput = {}): ShiftReport {
  const page = buildReportData(db, viewer, input);
  const { sales: _sales, pagination: _pagination, ...summary } = page;
  return summary;
}

/** Listado operativo paginado (50 por defecto) con resumen del turno. */
export function buildSalesReportPage(db: SqliteDb, viewer: ReportViewer, input: ReportFilterInput = {}): SalesReportPage {
  return buildReportData(db, viewer, input);
}

export type ShiftOptions = {
  shifts: Shift[];
  cashiers: Array<{ id: string; name: string; role: Role }>;
};

/** Opciones de filtros: Admin ve turnos/cajeros; Cajero solo su turno actual. */
export function listShiftOptions(db: SqliteDb, viewer: ReportViewer): ShiftOptions {
  if (viewer.role !== "admin" && viewer.role !== "cashier") {
    throw new ReportesError("PERMISSION_DENIED", "Solo Caja o Admin pueden consultar reportes operativos.");
  }
  if (viewer.role === "cashier") {
    const current = currentCashierShift(db, viewer);
    return {
      shifts: current ? [current] : [],
      cashiers: [{ id: viewer.id, name: viewer.id, role: "cashier" }],
    };
  }
  const cashiers = listEmployees(db, { activeOnly: true })
    .filter(employee => employee.role === "admin" || employee.role === "cashier")
    .map(employee => ({ id: employee.id, name: employee.name, role: employee.role }));
  return { shifts: listShifts(db, 1000), cashiers };
}

/* -------------------------------------------------------------------------- */
/* CSV RFC 4180 + BOM UTF-8 (F4-04)                                           */
/* -------------------------------------------------------------------------- */

function csvField(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Construye CSV RFC 4180 con BOM UTF-8 y CRLF; `count` excluye el encabezado. */
export function buildCsv(rows: ReadonlyArray<ReadonlyArray<unknown>>): { csv: string; count: number } {
  const csv = `${CSV_BOM}${rows.map(row => row.map(csvField).join(",")).join("\r\n")}`;
  return { csv, count: Math.max(0, rows.length - 1) };
}

export type OperationalCsvDataset = "sales" | "payments" | "products" | "cash";
export type CsvFile = { fileName: string; csv: string; count: number; fileUrl: string };

function csvFile(fileName: string, rows: ReadonlyArray<ReadonlyArray<unknown>>): CsvFile {
  const { csv, count } = buildCsv(rows);
  return {
    fileName,
    csv,
    count,
    fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
  };
}

export function buildSalesCsv(
  db: SqliteDb,
  viewer: ReportViewer,
  input: ReportFilterInput = {},
  dataset: OperationalCsvDataset = "sales",
): CsvFile {
  const report = buildReportData(db, viewer, { ...input, page: 1, pageSize: MAX_EXPORT_ROWS }, { allSales: true });
  if (dataset === "payments") {
    return csvFile("reporte-metodos-pago.csv", [
      ["metodo", "etiqueta", "cantidad_ventas", "monto_centavos"],
      ...report.byPaymentMethod.map(item => [item.method, item.label, item.count, item.amountCents]),
    ]);
  }
  if (dataset === "products") {
    return csvFile("reporte-productos.csv", [
      ["producto_id", "producto", "categoria", "unidades", "ingresos_centavos", "costo_centavos", "utilidad_aproximada_centavos"],
      ...report.productsSold.map(item => [
        item.productId,
        item.name,
        item.categoryName,
        item.qty,
        item.revenueCents,
        item.costCents,
        item.revenueCents - item.costCents,
      ]),
    ]);
  }
  if (dataset === "cash") {
    const summaries: CashSummary[] = [];
    if (report.cashSummary) {
      summaries.push(report.cashSummary);
    } else if (viewer.role === "admin") {
      const shifts = listShifts(db, 1000).filter(shift => {
        if (input.from || input.to) {
          return shift.openedAt >= report.filters.from && shift.openedAt <= report.filters.to;
        }
        return true;
      });
      for (const shift of shifts) summaries.push(buildCashSummary(db, shift));
    }
    return csvFile("reporte-corte-caja.csv", [
      [
        "turno",
        "estado",
        "fondo_inicial_centavos",
        "efectivo_esperado_centavos",
        "efectivo_contado_centavos",
        "diferencia_centavos",
        "entradas_centavos",
        "salidas_centavos",
        "movimientos",
      ],
      ...summaries.map(item => [
        item.shiftCode,
        item.status,
        item.openingFloatCents,
        item.expectedCashCents,
        item.countedCashCents ?? "",
        item.differenceCents ?? "",
        item.movementsInCents,
        item.movementsOutCents,
        item.movementsCount,
      ]),
    ]);
  }
  return csvFile("reporte-ventas.csv", [
    [
      "folio",
      "fecha",
      "turno_id",
      "cajero_id",
      "metodo_pago",
      "subtotal_centavos",
      "iva_centavos",
      "total_centavos",
      "costo_producto_centavos",
      "utilidad_aproximada_centavos",
    ],
    ...report.sales.map(sale => [
      sale.code,
      sale.createdAt,
      sale.shiftId ?? "",
      sale.employeeId,
      sale.paymentMethod,
      sale.subtotalCents,
      sale.taxCents,
      sale.totalCents,
      sale.costCents,
      sale.totalCents - sale.costCents,
    ]),
  ]);
}

/* -------------------------------------------------------------------------- */
/* Auditoría, señales de fraude y exportaciones (solo Admin)                  */
/* -------------------------------------------------------------------------- */

export type AuditPageResult = {
  generatedAt: string;
  total: number;
  entries: AuditEntry[];
  page: number;
  pageSize: number;
  totalPages: number;
};

export function buildAuditPage(db: SqliteDb, input: AuditReportFilter & { page?: number; pageSize?: number } = {}): AuditPageResult {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(input.pageSize ?? DEFAULT_PAGE_SIZE)));
  const entries = listAuditEntries(db, {
    actorId: input.actor?.trim() || undefined,
    module: input.module?.trim() || undefined,
    action: input.action?.trim() || undefined,
    from: input.from,
    to: input.to,
    limit: 100_000,
  });
  const start = (page - 1) * pageSize;
  return {
    generatedAt: new Date().toISOString(),
    total: entries.length,
    entries: entries.slice(start, start + pageSize),
    page,
    pageSize,
    totalPages: entries.length === 0 ? 0 : Math.ceil(entries.length / pageSize),
  };
}

/** Reutiliza la exportación saneada de F3-06 y la normaliza a RFC 4180 + BOM. */
export function buildAuditCsv(db: SqliteDb, input: AuditReportFilter = {}): CsvFile {
  const exported = exportAuditCsv(db, { ...input, limit: input.limit ?? MAX_EXPORT_ROWS });
  const csv = `${CSV_BOM}${exported.csv.replace(/\r?\n/g, "\r\n")}`;
  return {
    fileName: "reporte-auditoria.csv",
    csv,
    count: exported.count,
    fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
  };
}

export type FraudThresholdsConfig = ReportThresholds & { effective: FraudThresholds };

export type FraudSignalsPage = {
  enabled: boolean;
  generatedAt: string;
  thresholds: FraudThresholdsConfig;
  total: number;
  signals: FraudSignal[];
  page: number;
  pageSize: number;
  totalPages: number;
};

export function fraudThresholdsFromReports(thresholds: ReportThresholds): FraudThresholdsConfig {
  return {
    ...thresholds,
    effective: {
      ...FRAUD_THRESHOLDS,
      cashDifferenceCents: thresholds.cashDifferenceCents,
      cashDifferencePercent: thresholds.cashDifferencePercent,
      discountCents: thresholds.maxDiscountCents,
      discountPercent: thresholds.maxDiscountPercent,
    },
  };
}

export function buildFraudSignalsPage(
  db: SqliteDb,
  input: { from?: string; to?: string; page?: number; pageSize?: number } = {},
): FraudSignalsPage {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(input.pageSize ?? DEFAULT_PAGE_SIZE)));
  const thresholds = fraudThresholdsFromReports(getReportThresholds(db));
  const generatedAt = new Date().toISOString();
  if (!thresholds.fraudSignalsEnabled) {
    return { enabled: false, generatedAt, thresholds, total: 0, signals: [], page, pageSize, totalPages: 0 };
  }
  const signals = fraudSignals(db, {
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
    thresholds: thresholds.effective,
  });
  const start = (page - 1) * pageSize;
  return {
    enabled: true,
    generatedAt,
    thresholds,
    total: signals.length,
    signals: signals.slice(start, start + pageSize),
    page,
    pageSize,
    totalPages: signals.length === 0 ? 0 : Math.ceil(signals.length / pageSize),
  };
}

/** Drill-down: entradas de `audit_log` que sustentan una señal (reutiliza F3-06). */
export function listFraudSignalEntries(db: SqliteDb, entryIds: string[]): AuditEntry[] {
  const wanted = new Set(entryIds);
  if (wanted.size === 0) return [];
  const entries = listAuditEntries(db, { limit: 100_000 }).filter(entry => wanted.has(entry.id));
  const order = new Map(entryIds.map((id, index) => [id, index]));
  return entries.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
}

export function buildFraudSignalsCsv(db: SqliteDb, input: { from?: string; to?: string } = {}): CsvFile {
  const data = buildFraudSignalsPage(db, input);
  const allSignals = data.enabled
    ? fraudSignals(db, {
        ...(input.from ? { from: input.from } : {}),
        ...(input.to ? { to: input.to } : {}),
        thresholds: data.thresholds.effective,
      })
    : [];
  return csvFile("reporte-senales-fraude.csv", [
    ["id", "tipo", "severidad", "titulo", "descripcion", "actor_id", "actor", "entradas", "creado_en"],
    ...allSignals.map(signal => [
      signal.id,
      signal.type,
      signal.severity,
      signal.title,
      signal.description,
      signal.actorId,
      signal.actorName,
      signal.entryIds.join("|"),
      signal.createdAt,
    ]),
  ]);
}
