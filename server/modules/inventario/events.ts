/**
 * Contratos de eventos del módulo Inventario (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const InventarioEvents = {
  LowStock: "inventory:lowStock",
} as const;

export type InventoryLowStockPayload = EventEnvelope & {
  productId: string;
  /** Derivado del ledger; puede ser fraccionario en insumos. */
  stock: number;
  minStock: number;
};

export type InventarioEvent = {
  type: typeof InventarioEvents.LowStock;
  payload: InventoryLowStockPayload;
};

export type InventarioEventListener = (event: InventarioEvent) => void;

/**
 * Emisor tipado del módulo. El servicio solo lo invoca; los consumidores se
 * conectan por listener (el outbox/gateway es de Tiempo Real, F2-08).
 */
export class InventarioEventEmitter {
  constructor(private readonly listener?: InventarioEventListener) {}

  lowStock(payload: InventoryLowStockPayload): void {
    this.listener?.({ type: InventarioEvents.LowStock, payload });
  }
}
