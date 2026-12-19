/**
 * Módulo Ventas y Pagos — API pública (RT-12).
 *
 * Dueño único de `sales`, `sale_payments` y `payment_methods` (RT-11).
 * Confirma la transacción comercial: congela importes ya congelados por línea
 * en Comandas (`RN-DAT-02`), valida el desglose de pago (`RN-PAG-01`) y marca
 * las órdenes como pagadas por el servicio de Comandas (nunca por su repo).
 *
 * TODO(F2-07): envolver `registerSale` en idempotencia cuando se aplique en el
 * módulo; hoy `commandId` viaja al evento y a la auditoría.
 */

import { randomUUID } from "node:crypto";
import type { PosDbClient, PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import { percentOfCents, sumCents } from "../../../shared/money";
import type {
  EventEnvelope,
  PaymentAllocation,
  PaymentMethod,
  Sale,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { getOpenShift } from "../caja/service";
import { getOrdersForSale, listOrderIdsBySale, markOrdersPaid } from "../comandas/service";
import { getSetting } from "../configuracion/service";
import { VentasEventEmitter } from "./events";
import { VentasRepo, type SaleFilter } from "./repo";
import type { PaymentMethodRow, SalePaymentRow, SaleRow } from "./schema";

export type VentasErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_PAYMENT_SPLIT"
  | "INSUFFICIENT_CASH_TENDERED";

export class VentasError extends Error {
  constructor(
    readonly code: VentasErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "VentasError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type VentasMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type VentasServiceOptions = {
  events?: VentasEventEmitter;
};

export type RegisterSaleInput = {
  orderIds: string[];
  paymentMethod: PaymentMethod;
  payments?: PaymentAllocation[];
  serviceFeeCents?: number;
  /** Efectivo que entrega físicamente el cliente (`RN-PAG-07`); si falta, pago exacto. */
  cashTenderedCents?: number;
};

export type PaymentMethodEntry = {
  id: string;
  code: PaymentMethod;
  name: string;
  requiresChange: boolean;
  opensDrawer: boolean;
  active: boolean;
};

function nowOf(context: VentasMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function codeFor(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(5, "0")}`;
}

/** IVA vigente para el fee; las líneas usan la tasa congelada en `order_items`. */
function currentIvaRate(db: SqliteDb): number {
  const setting = getSetting(db, "tax.iva_rate");
  const value = setting?.value;
  return typeof value === "number" && Number.isInteger(value) ? value : 16;
}

function normalizePayments(
  paymentMethod: PaymentMethod,
  supplied: PaymentAllocation[] | undefined,
  totalCents: number,
): PaymentAllocation[] {
  if (totalCents === 0) return [];
  if (paymentMethod === "mixed") {
    if (!supplied?.length) {
      throw new VentasError("INVALID_PAYMENT_SPLIT", "El pago mixto requiere su desglose.");
    }
    const allocations = supplied.map(payment => {
      if (
        !["cash", "card", "transfer"].includes(payment.method) ||
        !Number.isSafeInteger(payment.amountCents) ||
        payment.amountCents <= 0
      ) {
        throw new VentasError("INVALID_PAYMENT_SPLIT", "Cada aportación debe ser cash/card/transfer con importe positivo.");
      }
      return {
        method: payment.method,
        amountCents: payment.amountCents,
        ...(payment.label?.trim() ? { label: payment.label.trim() } : {}),
      };
    });
    if (sumCents(allocations.map(allocation => allocation.amountCents)) !== totalCents) {
      throw new VentasError("INVALID_PAYMENT_SPLIT", "El desglose no suma el total de la venta.");
    }
    return allocations;
  }

  const method = paymentMethod as Exclude<PaymentMethod, "mixed">;
  if (!supplied?.length) return [{ method, amountCents: totalCents }];
  const allocations = supplied.map(payment => {
    if (
      !["cash", "card", "transfer"].includes(payment.method) ||
      payment.method !== method ||
      !Number.isSafeInteger(payment.amountCents) ||
      payment.amountCents <= 0
    ) {
      throw new VentasError("INVALID_PAYMENT_SPLIT", `El pago debe ser ${method} con importe positivo.`);
    }
    return {
      method,
      amountCents: payment.amountCents,
      ...(payment.label?.trim() ? { label: payment.label.trim() } : {}),
    };
  });
  if (sumCents(allocations.map(allocation => allocation.amountCents)) !== totalCents) {
    throw new VentasError("INVALID_PAYMENT_SPLIT", "El desglose no suma el total de la venta.");
  }
  return allocations;
}

export function toPaymentMethod(row: PaymentMethodRow): PaymentMethodEntry {
  return {
    id: row.id,
    code: row.code as PaymentMethod,
    name: row.name,
    requiresChange: row.requires_change === 1,
    opensDrawer: row.opens_drawer === 1,
    active: row.active === 1,
  };
}

export function toPayment(row: SalePaymentRow): PaymentAllocation {
  return {
    method: row.method as PaymentAllocation["method"],
    amountCents: row.amount_cents,
    ...(row.label ? { label: row.label } : {}),
  };
}

export function toSale(row: SaleRow, orderIds: string[], payments: PaymentAllocation[]): Sale {
  const cashAssignedCents = row.cash_assigned_cents ?? null;
  const cashTenderedCents = row.cash_tendered_cents ?? null;
  return {
    id: row.id,
    code: row.code,
    shiftId: row.shift_id,
    subtotalCents: row.subtotal_cents,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
    costCents: row.cost_cents,
    serviceFeeCents: row.service_fee_cents,
    paymentMethod: row.payment_method as PaymentMethod,
    cashAssignedCents,
    cashTenderedCents,
    changeCents:
      cashAssignedCents !== null && cashTenderedCents !== null
        ? Math.max(0, cashTenderedCents - cashAssignedCents)
        : 0,
    employeeId: row.employee_id,
    createdAt: row.created_at,
    orderIds,
    payments,
  };
}

/** Valida métodos activos y deriva efectivo asignado/entregado antes de mutar (`RN-PAG-07/08`). */
function validateCashAndMethods(
  db: SqliteDb,
  paymentMethod: PaymentMethod,
  allocations: PaymentAllocation[],
  tenderedCents: number | undefined,
): { cashAssignedCents: number; cashTenderedCents: number } {
  const cashAssignedCents = sumCents(
    allocations.filter(allocation => allocation.method === "cash").map(allocation => allocation.amountCents),
  );
  let cashTenderedCents = cashAssignedCents;
  if (tenderedCents !== undefined) {
    if (!Number.isSafeInteger(tenderedCents) || tenderedCents < 0) {
      throw new VentasError(
        "INVALID_PAYMENT_SPLIT",
        "El efectivo entregado debe ser un entero de centavos mayor o igual a cero.",
      );
    }
    if (cashAssignedCents === 0 && tenderedCents > 0) {
      throw new VentasError("INVALID_PAYMENT_SPLIT", "El cobro no tiene parte en efectivo.");
    }
    if (tenderedCents < cashAssignedCents) {
      throw new VentasError(
        "INSUFFICIENT_CASH_TENDERED",
        "El efectivo entregado no cubre la parte en efectivo de la venta.",
      );
    }
    cashTenderedCents = tenderedCents;
  }

  const usedCodes: string[] =
    paymentMethod === "mixed" ? allocations.map(allocation => allocation.method) : [paymentMethod];
  const methods = new VentasRepo(db).listPaymentMethods();
  for (const code of usedCodes) {
    const entry = methods.find(method => method.code === code);
    if (entry && entry.active !== 1) {
      throw new VentasError("INVALID_INPUT", `El método de pago ${code} está inactivo.`);
    }
  }
  return { cashAssignedCents, cashTenderedCents };
}

function envelope(context: VentasMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: VentasMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

/* -------------------------------------------------------------------------- */
/* Consultas                                                                  */
/* -------------------------------------------------------------------------- */

/** Efectivo cobrado en la ventana del turno (`RN-CAJ-03`), en centavos. */
export function cashSalesBetween(db: SqliteDb, fromIso: string, toIso: string): number {
  return new VentasRepo(db).cashBetween(fromIso, toIso);
}

export function getSale(db: SqliteDb, saleId: string): Sale | null {
  const repo = new VentasRepo(db);
  const row = repo.getSale(saleId);
  if (!row) return null;
  return toSale(row, listOrderIdsBySale(db, saleId), repo.listPayments(saleId).map(toPayment));
}

export function listSales(db: SqliteDb, filter: SaleFilter = {}): Sale[] {
  const repo = new VentasRepo(db);
  return repo
    .listSales(filter)
    .map(row => toSale(row, listOrderIdsBySale(db, row.id), repo.listPayments(row.id).map(toPayment)));
}

export function listPaymentMethods(db: SqliteDb): PaymentMethodEntry[] {
  return new VentasRepo(db).listPaymentMethods().map(toPaymentMethod);
}

/* -------------------------------------------------------------------------- */
/* Comandos                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Registra la venta en una sola transacción: valida el desglose, congela los
 * importes de las líneas, inserta `sales`/`sale_payments` y marca las órdenes
 * pagadas por el servicio de Comandas (`RN-PAG-01/02`, `RN-DAT-02`).
 */
export function registerSale(
  tx: PosTransaction,
  context: VentasMutationContext,
  input: RegisterSaleInput,
  options: VentasServiceOptions = {},
): Sale {
  if (!input.orderIds.length) {
    throw new VentasError("INVALID_INPUT", "La venta requiere al menos una comanda.");
  }
  const method = input.paymentMethod;
  if (!["cash", "card", "transfer", "mixed"].includes(method)) {
    throw new VentasError("INVALID_INPUT", `Método de pago desconocido: ${String(method)}`);
  }
  const shift = getOpenShift(tx.connection);
  if (!shift) {
    throw new VentasError("CONFLICT", "Abre una caja antes de cobrar.");
  }

  const orders = getOrdersForSale(tx.connection, input.orderIds);
  const items = orders.flatMap(order => order.items);
  const serviceFeeCents = input.serviceFeeCents ?? 0;
  if (!Number.isSafeInteger(serviceFeeCents) || serviceFeeCents < 0) {
    throw new VentasError("INVALID_INPUT", "El fee de servicio debe ser un entero de centavos.");
  }

  const subtotalCents = sumCents([
    ...items.map(item => item.unitPriceCents * item.qty),
    serviceFeeCents,
  ]);
  const taxCentsValue = sumCents([
    ...items.map(item => percentOfCents(item.unitPriceCents * item.qty, item.taxRatePct)),
    percentOfCents(serviceFeeCents, currentIvaRate(tx.connection)),
  ]);
  const costCents = sumCents(items.map(item => item.unitCostCents * item.qty));
  const totalCents = subtotalCents + taxCentsValue;
  // F2-17: toda la validación ocurre antes de tocar secuencias, ventas, pagos u órdenes.
  const payments = normalizePayments(method, input.payments, totalCents);
  const { cashAssignedCents, cashTenderedCents } = validateCashAndMethods(
    tx.connection,
    method,
    payments,
    input.cashTenderedCents,
  );

  const repo = new VentasRepo(tx.connection);
  const createdAt = nowOf(context);
  const row: SaleRow = {
    id: randomUUID(),
    code: codeFor("VTA", repo.nextSequence("sale")),
    shift_id: shift.id,
    subtotal_cents: subtotalCents,
    tax_cents: taxCentsValue,
    total_cents: totalCents,
    cost_cents: costCents,
    service_fee_cents: serviceFeeCents,
    payment_method: method,
    cash_assigned_cents: cashAssignedCents,
    cash_tendered_cents: cashTenderedCents,
    employee_id: context.actorId,
    created_at: createdAt,
  };
  repo.insertSale(row);
  for (const payment of payments) {
    repo.insertPayment({
      id: randomUUID(),
      sale_id: row.id,
      method: payment.method,
      amount_cents: payment.amountCents,
      label: payment.label ?? null,
      created_at: createdAt,
    });
  }

  markOrdersPaid(tx, context, {
    orderIds: input.orderIds,
    saleId: row.id,
    paymentMethod: method,
    paidAt: createdAt,
  });

  auditFor(tx, context).record({
    module: "ventas",
    entity: "sale",
    entityId: row.id,
    action: "create",
    newValue: {
      code: row.code,
      total_cents: row.total_cents,
      payment_method: row.payment_method,
      orderIds: input.orderIds,
    },
    commandId: context.commandId,
  });

  (options.events ?? new VentasEventEmitter()).saleCompleted({
    ...envelope(context, repo.nextSequence("event")),
    saleId: row.id,
    folio: row.code,
    totalCents: row.total_cents,
    subtotalCents: row.subtotal_cents,
    taxCents: row.tax_cents,
    paymentMethod: method,
    payments,
    orderIds: input.orderIds,
  });

  return toSale(row, input.orderIds, payments);
}

/**
 * Catálogo canónico de métodos de pago. Los códigos son cerrados por esquema;
 * una instalación nueva debe nacer con ellos para que Pagos pueda activarlos
 * o desactivarlos y el paso 6 del onboarding sea completable sin migración
 * legacy. Coincide con la siembra histórica de `v2MigrationMapping`.
 */
export const DEFAULT_PAYMENT_METHODS: ReadonlyArray<{
  id: string;
  code: PaymentMethod;
  name: string;
  requiresChange: boolean;
  opensDrawer: boolean;
}> = [
  { id: "pm-cash", code: "cash", name: "Efectivo", requiresChange: true, opensDrawer: true },
  { id: "pm-card", code: "card", name: "Tarjeta", requiresChange: false, opensDrawer: false },
  {
    id: "pm-transfer",
    code: "transfer",
    name: "Transferencia",
    requiresChange: false,
    opensDrawer: false,
  },
  { id: "pm-mixed", code: "mixed", name: "Pago mixto", requiresChange: false, opensDrawer: false },
];

/**
 * Siembra los métodos canónicos que falten, activos. Es idempotente y no
 * pisa filas existentes: si el admin desactivó o renombró un método, el
 * arranque siguiente respeta esa decisión.
 */
export function seedDefaultPaymentMethods(
  tx: PosTransaction,
  context: VentasMutationContext,
): { inserted: number; methods: PaymentMethodEntry[] } {
  const repo = new VentasRepo(tx.connection);
  repo.ensureSchema();
  let inserted = 0;
  for (const method of DEFAULT_PAYMENT_METHODS) {
    const created = repo.insertPaymentMethodIfMissing({
      id: method.id,
      code: method.code,
      name: method.name,
      requires_change: method.requiresChange ? 1 : 0,
      opens_drawer: method.opensDrawer ? 1 : 0,
      active: 1,
      updated_by: context.actorId,
      updated_at: nowOf(context),
    });
    if (created) inserted += 1;
  }
  return { inserted, methods: repo.listPaymentMethods().map(toPaymentMethod) };
}

/** Siembra los métodos de pago abriendo su propia transacción (arranque). */
export function initializePaymentMethods(
  client: PosDbClient,
  context: VentasMutationContext,
): { inserted: number; methods: PaymentMethodEntry[] } {
  return client.withTransaction(tx => seedDefaultPaymentMethods(tx, context));
}

/** Alta/actualización del catálogo de métodos de pago (`payment_methods`). */
export function savePaymentMethod(
  tx: PosTransaction,
  context: VentasMutationContext,
  input: {
    code: PaymentMethod;
    name: string;
    requiresChange?: boolean;
    opensDrawer?: boolean;
    active?: boolean;
  },
): PaymentMethodEntry {
  if (!["cash", "card", "transfer", "mixed"].includes(input.code)) {
    throw new VentasError("INVALID_INPUT", `Método de pago desconocido: ${String(input.code)}`);
  }
  const name = input.name?.trim();
  if (!name) throw new VentasError("INVALID_INPUT", "El nombre del método es obligatorio.");
  const existing = new VentasRepo(tx.connection)
    .listPaymentMethods()
    .find(method => method.code === input.code);
  const row: PaymentMethodRow = {
    id: existing?.id ?? randomUUID(),
    code: input.code,
    name,
    requires_change: (input.requiresChange ?? existing?.requires_change === 1) ? 1 : 0,
    opens_drawer: (input.opensDrawer ?? existing?.opens_drawer === 1) ? 1 : 0,
    active: (input.active ?? existing?.active !== 0) ? 1 : 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  new VentasRepo(tx.connection).upsertPaymentMethod(row);
  auditFor(tx, context).record({
    module: "ventas",
    entity: "payment_method",
    entityId: row.id,
    action: existing ? "update" : "create",
    newValue: { code: row.code, name: row.name, active: row.active },
    commandId: context.commandId,
  });
  return toPaymentMethod(row);
}
