/**
 * Módulo Caja — API pública (RT-12).
 *
 * Dueño único de `shifts` y `cash_movements` (RT-11). Custodia el efectivo del
 * turno en centavos enteros: fondo, movimientos, corte y diferencia
 * (`RN-CAJ-01..06`). El corte solo cuenta ventas en efectivo dentro de la
 * ventana del turno, leídas de Ventas por su servicio (RT-12).
 *
 * TODO(F2-07): envolver los comandos en `runIdempotentInTransaction` cuando se
 * aplique la idempotencia de plataforma; hoy `commandId` solo viaja al evento.
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import { assertIntegerCents, sumCents } from "../../../shared/money";
import type {
  CashMovement,
  CashMovementType,
  EventEnvelope,
  Role,
  Shift,
} from "../../../shared/types";
import { canCloseShift } from "../../middlewares/permissions";
import { createAuditService } from "../auditoria/service";
import { countOpenOrders } from "../comandas/service";
import { cashSalesBetween } from "../ventas/service";
import { CajaEventEmitter } from "./events";
import { CajaRepo } from "./repo";
import type { CashMovementRow, ShiftRow } from "./schema";

export type CajaErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PENDING_ORDERS_EXIST"
  | "SHIFT_NOT_OWNER";

export class CajaError extends Error {
  constructor(
    readonly code: CajaErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "CajaError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type CajaMutationContext = {
  actorId: string;
  actorName: string;
  /** Rol del actor para la politica de titularidad del turno (RN-CAJ-07). */
  actorRole?: Role;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type CajaServiceOptions = {
  events?: CajaEventEmitter;
};

export type OpenShiftInput = { openingFloatCents: number };

export type CashMovementInput = {
  type: CashMovementType;
  amountCents: number;
  reason: string;
};

export type CloseShiftInput = { countedCashCents: number };

export type CloseShiftResult = {
  shift: Shift;
  expectedCents: number;
  differenceCents: number;
};

function nowOf(context: CajaMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function codeFor(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(5, "0")}`;
}

export function toShift(row: ShiftRow): Shift {
  return {
    id: row.id,
    code: row.code,
    openedBy: row.opened_by,
    openedAt: row.opened_at,
    openingFloatCents: row.opening_float_cents,
    status: row.status === "open" ? "open" : "closed",
    closedAt: row.closed_at,
    countedCashCents: row.counted_cash_cents,
    expectedCashCents: row.expected_cash_cents,
    differenceCents: row.difference_cents,
  };
}

export function toCashMovement(row: CashMovementRow): CashMovement {
  return {
    id: row.id,
    shiftId: row.shift_id,
    type: row.type === "in" ? "in" : "out",
    amountCents: row.amount_cents,
    reason: row.reason,
    employeeId: row.employee_id,
    createdAt: row.created_at,
  };
}

function envelope(context: CajaMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: CajaMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

function computeExpectedCents(db: SqliteDb, shift: ShiftRow, endIso: string): number {
  const movements = new CajaRepo(db).listCashMovements(shift.id);
  const entries = sumCents(
    movements.filter(movement => movement.type === "in").map(movement => movement.amount_cents),
  );
  const exits = sumCents(
    movements.filter(movement => movement.type === "out").map(movement => movement.amount_cents),
  );
  const cashSales = cashSalesBetween(db, shift.opened_at, endIso);
  return shift.opening_float_cents + cashSales + entries - exits;
}

/* -------------------------------------------------------------------------- */
/* Consultas                                                                  */
/* -------------------------------------------------------------------------- */

export function getOpenShift(db: SqliteDb): Shift | null {
  const row = new CajaRepo(db).getOpenShift();
  return row ? toShift(row) : null;
}

export function getShift(db: SqliteDb, shiftId: string): Shift | null {
  const row = new CajaRepo(db).getShift(shiftId);
  return row ? toShift(row) : null;
}

export function listShifts(db: SqliteDb, limit = 100): Shift[] {
  return new CajaRepo(db).listShifts(limit).map(toShift);
}

export function listCashMovements(db: SqliteDb, shiftId: string): CashMovement[] {
  return new CajaRepo(db).listCashMovements(shiftId).map(toCashMovement);
}

/** Efectivo esperado del turno: fondo + ventas en efectivo de la ventana + entradas − salidas. */
export function expectedCashCents(db: SqliteDb, shiftId: string): number {
  const shift = new CajaRepo(db).getShift(shiftId);
  if (!shift) throw new CajaError("NOT_FOUND", `No existe el turno ${shiftId}.`);
  return computeExpectedCents(db, shift, shift.closed_at ?? new Date().toISOString());
}

/* -------------------------------------------------------------------------- */
/* Comandos                                                                   */
/* -------------------------------------------------------------------------- */

/** Abre el único turno permitido (`RN-CAJ-01`). */
export function openShift(
  tx: PosTransaction,
  context: CajaMutationContext,
  input: OpenShiftInput,
): Shift {
  const repo = new CajaRepo(tx.connection);
  if (repo.getOpenShift()) {
    throw new CajaError("CONFLICT", "Ya existe una caja abierta.");
  }
  let openingFloatCents: number;
  try {
    openingFloatCents = assertIntegerCents(input.openingFloatCents, "openingFloatCents");
  } catch (error) {
    throw new CajaError("INVALID_INPUT", error instanceof Error ? error.message : "Fondo inválido.");
  }
  if (openingFloatCents < 0) {
    throw new CajaError("INVALID_INPUT", "El fondo inicial debe ser cero o mayor.");
  }

  const row: ShiftRow = {
    id: randomUUID(),
    code: codeFor("TUR", repo.nextSequence("shift")),
    opened_by: context.actorId,
    opened_at: nowOf(context),
    opening_float_cents: openingFloatCents,
    status: "open",
    closed_at: null,
    counted_cash_cents: null,
    expected_cash_cents: null,
    difference_cents: null,
  };
  repo.insertShift(row);
  auditFor(tx, context).record({
    module: "caja",
    entity: "shift",
    entityId: row.id,
    action: "open",
    newValue: { code: row.code, opening_float_cents: row.opening_float_cents },
    commandId: context.commandId,
  });
  return toShift(row);
}

/** Entrada/salida manual de efectivo (`RN-CAJ-02`): importe > 0 y motivo. */
export function addCashMovement(
  tx: PosTransaction,
  context: CajaMutationContext,
  input: CashMovementInput,
): CashMovement {
  const repo = new CajaRepo(tx.connection);
  const shift = repo.getOpenShift();
  if (!shift) throw new CajaError("CONFLICT", "Abre una caja antes de registrar movimientos.");
  if (input.type !== "in" && input.type !== "out") {
    throw new CajaError("INVALID_INPUT", "El tipo de movimiento debe ser in u out.");
  }
  let amountCents: number;
  try {
    amountCents = assertIntegerCents(input.amountCents, "amountCents");
  } catch (error) {
    throw new CajaError("INVALID_INPUT", error instanceof Error ? error.message : "Importe inválido.");
  }
  if (amountCents <= 0) {
    throw new CajaError("INVALID_INPUT", "El importe del movimiento debe ser mayor a cero.");
  }
  const reason = input.reason?.trim();
  if (!reason) throw new CajaError("INVALID_INPUT", "El motivo del movimiento es obligatorio.");

  const row: CashMovementRow = {
    id: randomUUID(),
    shift_id: shift.id,
    type: input.type,
    amount_cents: amountCents,
    reason,
    employee_id: context.actorId,
    created_at: nowOf(context),
  };
  repo.insertCashMovement(row);
  auditFor(tx, context).record({
    module: "caja",
    entity: "cash_movement",
    entityId: row.id,
    action: input.type === "in" ? "cash_in" : "cash_out",
    newValue: { amount_cents: amountCents, type: input.type },
    reason,
    commandId: context.commandId,
  });
  return toCashMovement(row);
}

/**
 * Corte del turno (`RN-CAJ-03/04`): se bloquea con comandas abiertas y guarda
 * efectivo contado, esperado y diferencia en centavos.
 */
export function closeShift(
  tx: PosTransaction,
  context: CajaMutationContext,
  input: CloseShiftInput,
  options: CajaServiceOptions = {},
): CloseShiftResult {
  const repo = new CajaRepo(tx.connection);
  const shift = repo.getOpenShift();
  if (!shift) throw new CajaError("CONFLICT", "No hay una caja abierta.");
  // F2-18: politica de titularidad del turno (RN-CAJ-07). Fail-closed sin rol.
  const ownerId = typeof shift.opened_by === "string" ? shift.opened_by.trim() : "";
  const canClose = context.actorRole
    ? canCloseShift({ id: context.actorId, role: context.actorRole }, ownerId)
    : ownerId.length > 0 && ownerId === context.actorId;
  if (!canClose) {
    throw new CajaError(
      "SHIFT_NOT_OWNER",
      "Solo el titular del turno o un administrador puede cerrarlo. ",
    );
  }
  const closesForeignShift = ownerId !== context.actorId;
  if (countOpenOrders(tx.connection) > 0) {
    throw new CajaError("PENDING_ORDERS_EXIST", "Hay comandas abiertas sin cobrar.");
  }
  let countedCents: number;
  try {
    countedCents = assertIntegerCents(input.countedCashCents, "countedCashCents");
  } catch (error) {
    throw new CajaError("INVALID_INPUT", error instanceof Error ? error.message : "Efectivo inválido.");
  }
  if (countedCents < 0) {
    throw new CajaError("INVALID_INPUT", "El efectivo contado debe ser cero o mayor.");
  }

  const closedAt = nowOf(context);
  const expectedCents = computeExpectedCents(tx.connection, shift, closedAt);
  const differenceCents = countedCents - expectedCents;
  repo.closeShift({
    id: shift.id,
    closed_at: closedAt,
    counted_cash_cents: countedCents,
    expected_cash_cents: expectedCents,
    difference_cents: differenceCents,
  });

  const closed = repo.getShift(shift.id) as ShiftRow;
  auditFor(tx, context).record({
    module: "caja",
    entity: "shift",
    entityId: shift.id,
    action: "close",
    previousValue: { status: "open" },
    newValue: {
      status: "closed",
      counted_cash_cents: countedCents,
      expected_cash_cents: expectedCents,
      difference_cents: differenceCents,
    },
    commandId: context.commandId,
  });
  if (closesForeignShift) {
    // Excepcion de Admin (o turno legacy sin titular): queda auditada con detalle.
    auditFor(tx, context).record({
      module: "caja",
      entity: "shift",
      entityId: shift.id,
      action: "close_foreign",
      previousValue: { status: "open", opened_by: ownerId || null },
      newValue: {
        status: "closed",
        closed_by: context.actorId,
        actor_role: context.actorRole ?? null,
        owner_id: ownerId || null,
        counted_cash_cents: countedCents,
        difference_cents: differenceCents,
      },
      reason: "Excepción de Admin: cierre de turno ajeno",
      commandId: context.commandId,
    });
  }
  (options.events ?? new CajaEventEmitter()).shiftClosed({
    ...envelope(context, repo.nextSequence("event")),
    shiftId: shift.id,
    expectedCents,
    countedCents,
    differenceCents,
  });

  return { shift: toShift(closed), expectedCents, differenceCents };
}
