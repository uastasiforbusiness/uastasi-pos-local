/**
 * Módulo Inventario — API pública (RT-12).
 *
 * Dueño único de `inventory_movements` (RT-11). Custodia existencias como
 * ledger aditivo append-only: cada fila guarda `resulting_stock` y el stock
 * actual se deriva de la última (`v_product_stock`, RN-DAT-03). Consume recetas
 * de Catálogo por su `service.ts`, nunca por su repo (RT-12).
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import {
  INVENTORY_MOVEMENT_TYPES,
  type EventEnvelope,
  type InventoryMovementType,
  type Product,
  type ProductStock,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { getProduct, getRecipe } from "../catalogo/service";
import { InventarioEventEmitter } from "./events";
import { InventarioRepo, type MovementFilter } from "./repo";
import type { InventoryMovementRow } from "./schema";

/** Tolerancia para comparar cantidades REAL del ledger (peso/volumen). */
const STOCK_EPSILON = 1e-9;

export type InventarioErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "OUT_OF_STOCK"
  | "CONFLICT";

export class InventarioError extends Error {
  constructor(
    readonly code: InventarioErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "InventarioError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type InventarioMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type InventarioServiceOptions = {
  events?: InventarioEventEmitter;
};

export type InventoryMovement = {
  id: string;
  productId: string;
  productName: string;
  type: InventoryMovementType;
  qty: number;
  reason: string;
  resultingStock: number;
  orderId: string | null;
  employeeId: string;
  createdAt: string;
};

export type OrderStockLine = { productId: string; qty: number };

export type ConsumeOrderStockInput = {
  lines: OrderStockLine[];
  orderId?: string | null;
  reason?: string;
};

export type RestoreOrderStockInput = {
  orderId: string;
  reason?: string;
};

export type AdjustInventoryInput = {
  productId: string;
  qty: number;
  reason: string;
};

function nowOf(context: InventarioMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function parseMovementType(value: string): InventoryMovementType {
  if (!(INVENTORY_MOVEMENT_TYPES as readonly string[]).includes(value)) {
    throw new InventarioError("INVALID_INPUT", `Tipo de movimiento desconocido: ${value}`);
  }
  return value as InventoryMovementType;
}

export function toInventoryMovement(row: InventoryMovementRow): InventoryMovement {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    type: parseMovementType(row.type),
    qty: row.qty,
    reason: row.reason,
    resultingStock: row.resulting_stock,
    orderId: row.order_id,
    employeeId: row.employee_id,
    createdAt: row.created_at,
  };
}

/** Cantidad del ledger: finita y positiva; entera para vendibles puros. */
function requireQuantity(product: Product, value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new InventarioError("INVALID_INPUT", `${field} debe ser mayor a cero.`);
  }
  if (product.sellable && !product.ingredient && !Number.isInteger(value)) {
    throw new InventarioError(
      "INVALID_INPUT",
      `${field} debe ser entera para un producto vendible: ${product.name}.`,
    );
  }
  return value;
}

function envelope(context: InventarioMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: InventarioMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

function writeMovement(
  repo: InventarioRepo,
  row: Omit<InventoryMovementRow, "id">,
): InventoryMovement {
  const full: InventoryMovementRow = { ...row, id: randomUUID() };
  repo.insertMovement(full);
  return toInventoryMovement(full);
}

/** Emite `inventory:lowStock` solo con `trackStock=true` y stock <= mínimo. */
function emitLowStock(
  events: InventarioEventEmitter,
  context: InventarioMutationContext,
  repo: InventarioRepo,
  product: Product,
  stock: number,
): void {
  if (!product.trackStock || stock > product.minStock) return;
  events.lowStock({
    ...envelope(context, repo.nextEventSeq()),
    productId: product.id,
    stock,
    minStock: product.minStock,
  });
}

function addNeed(
  needs: Map<string, { qty: number; direct: boolean }>,
  productId: string,
  qty: number,
  direct: boolean,
): void {
  const current = needs.get(productId);
  if (current) {
    current.qty += qty;
    current.direct = current.direct || direct;
  } else {
    needs.set(productId, { qty, direct });
  }
}

/* -------------------------------------------------------------------------- */
/* Consultas                                                                  */
/* -------------------------------------------------------------------------- */

export function getStock(db: SqliteDb, productId: string): number {
  return new InventarioRepo(db).getStock(productId);
}

export function listStock(db: SqliteDb): ProductStock[] {
  return new InventarioRepo(db).listStock().map(row => ({ productId: row.productId, stock: row.stock }));
}

export function listMovements(db: SqliteDb, filter: MovementFilter = {}): InventoryMovement[] {
  return new InventarioRepo(db).listMovements(filter).map(toInventoryMovement);
}

/* -------------------------------------------------------------------------- */
/* Comandos                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Ajuste manual (`RN-INV-04`): motivo obligatorio, nunca deja stock negativo y
 * escribe el movimiento con `resulting_stock` en la transacción del llamador.
 */
export function adjustInventory(
  tx: PosTransaction,
  context: InventarioMutationContext,
  input: AdjustInventoryInput,
  options: InventarioServiceOptions = {},
): { movement: InventoryMovement; stock: number } {
  const repo = new InventarioRepo(tx.connection);
  const product = getProduct(tx.connection, input.productId);
  if (!product) {
    throw new InventarioError("NOT_FOUND", `No existe el producto ${input.productId}.`);
  }
  const qty = Number(input.qty);
  if (!Number.isFinite(qty) || qty === 0) {
    throw new InventarioError("INVALID_INPUT", "Indica un ajuste distinto de cero.");
  }
  if (product.sellable && !product.ingredient && !Number.isInteger(qty)) {
    throw new InventarioError(
      "INVALID_INPUT",
      `El ajuste debe ser entero para el producto vendible ${product.name}.`,
    );
  }
  const reason = input.reason?.trim();
  if (!reason) {
    throw new InventarioError("INVALID_INPUT", "El motivo del ajuste es obligatorio.");
  }

  const current = repo.getStock(product.id);
  const resulting = current + qty;
  if (resulting < 0) {
    throw new InventarioError("CONFLICT", "El ajuste dejaría stock negativo.");
  }

  const movement = writeMovement(repo, {
    product_id: product.id,
    product_name: product.name,
    type: qty > 0 ? "in" : "out",
    qty,
    reason,
    resulting_stock: resulting,
    order_id: null,
    employee_id: context.actorId,
    created_at: nowOf(context),
  });

  auditFor(tx, context).record({
    module: "inventario",
    entity: "inventory_movement",
    entityId: movement.id,
    action: "adjustment",
    previousValue: { stock: current },
    newValue: { stock: resulting, qty },
    reason,
    commandId: context.commandId,
  });

  emitLowStock(options.events ?? new InventarioEventEmitter(), context, repo, product, resulting);
  return { movement, stock: resulting };
}

/**
 * Valida y descuenta el stock de una orden completa antes de confirmarla
 * (`RN-INV-01/02`, D-07): productos vendibles y los insumos de su receta. Si
 * algo falta con `trackStock=true`, bloquea toda la orden sin escribir nada.
 */
export function consumeOrderStock(
  tx: PosTransaction,
  context: InventarioMutationContext,
  input: ConsumeOrderStockInput,
  options: InventarioServiceOptions = {},
): { movements: InventoryMovement[] } {
  if (!input.lines.length) {
    throw new InventarioError("INVALID_INPUT", "Agrega al menos un producto a la orden.");
  }

  const repo = new InventarioRepo(tx.connection);
  const products = new Map<string, Product>();
  const loadProduct = (productId: string): Product => {
    const cached = products.get(productId);
    if (cached) return cached;
    const found = getProduct(tx.connection, productId);
    if (!found) {
      throw new InventarioError("NOT_FOUND", `No existe el producto ${productId}.`);
    }
    products.set(productId, found);
    return found;
  };

  const needs = new Map<string, { qty: number; direct: boolean }>();
  for (const line of input.lines) {
    const product = loadProduct(line.productId);
    if (!product.active) {
      throw new InventarioError("NOT_FOUND", `El producto ${product.name} no está activo.`);
    }
    const qty = requireQuantity(product, Number(line.qty), "La cantidad");
    addNeed(needs, product.id, qty, true);
    if (product.sellable) {
      for (const recipeLine of getRecipe(tx.connection, product.id)) {
        addNeed(needs, recipeLine.ingredientId, recipeLine.qty * qty, false);
      }
    }
  }

  // Bloqueo atómico antes de escribir: solo trackStock=true bloquea (D-07).
  for (const [productId, need] of Array.from(needs.entries())) {
    const product = loadProduct(productId);
    if (!product.trackStock) continue;
    const stock = repo.getStock(productId);
    if (stock + STOCK_EPSILON < need.qty) {
      throw new InventarioError("OUT_OF_STOCK", `Stock insuficiente de ${product.name}.`);
    }
  }

  const events = options.events ?? new InventarioEventEmitter();
  const movements: InventoryMovement[] = [];
  for (const [productId, need] of Array.from(needs.entries())) {
    const product = loadProduct(productId);
    const stock = repo.getStock(productId);
    const resulting = stock - need.qty;
    const movement = writeMovement(repo, {
      product_id: product.id,
      product_name: product.name,
      type: "sale",
      qty: -need.qty,
      reason: need.direct ? input.reason?.trim() || "Consumo por orden" : "Consumo por receta",
      resulting_stock: resulting,
      order_id: input.orderId ?? null,
      employee_id: context.actorId,
      created_at: nowOf(context),
    });
    movements.push(movement);
    emitLowStock(events, context, repo, product, resulting);
  }

  auditFor(tx, context).record({
    module: "inventario",
    entity: "inventory_movement",
    entityId: input.orderId ?? movements[0]?.id ?? null,
    action: "consume",
    newValue: movements.map(movement => ({
      productId: movement.productId,
      qty: movement.qty,
      resultingStock: movement.resultingStock,
    })),
    commandId: context.commandId,
  });

  return { movements };
}

/**
 * Devuelve exactamente el stock consumido por una orden (`RN-INV-03`): revierte
 * cada producto del ledger de esa orden con un movimiento `in` espejo.
 */
export function restoreOrderStock(
  tx: PosTransaction,
  context: InventarioMutationContext,
  input: RestoreOrderStockInput,
  options: InventarioServiceOptions = {},
): { movements: InventoryMovement[] } {
  if (!input.orderId?.trim()) {
    throw new InventarioError("INVALID_INPUT", "La orden a restaurar es obligatoria.");
  }

  const repo = new InventarioRepo(tx.connection);
  const consumed = repo.listOrderMovements(input.orderId, "sale");
  if (consumed.length === 0) return { movements: [] };

  const totals = new Map<string, { qty: number; name: string }>();
  for (const movement of consumed) {
    const current = totals.get(movement.product_id);
    if (current) current.qty += -movement.qty;
    else totals.set(movement.product_id, { qty: -movement.qty, name: movement.product_name });
  }

  const events = options.events ?? new InventarioEventEmitter();
  const reason = input.reason?.trim() || "Devolución por cancelación";
  const movements: InventoryMovement[] = [];
  for (const [productId, total] of Array.from(totals.entries())) {
    const stock = repo.getStock(productId);
    const resulting = stock + total.qty;
    const movement = writeMovement(repo, {
      product_id: productId,
      product_name: total.name,
      type: "in",
      qty: total.qty,
      reason,
      resulting_stock: resulting,
      order_id: input.orderId,
      employee_id: context.actorId,
      created_at: nowOf(context),
    });
    movements.push(movement);
    const product = getProduct(tx.connection, productId);
    if (product) emitLowStock(events, context, repo, product, resulting);
  }

  auditFor(tx, context).record({
    module: "inventario",
    entity: "inventory_movement",
    entityId: input.orderId,
    action: "restore",
    newValue: movements.map(movement => ({
      productId: movement.productId,
      qty: movement.qty,
      resultingStock: movement.resultingStock,
    })),
    reason,
    commandId: context.commandId,
  });

  return { movements };
}
