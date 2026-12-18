/** Recalculo de totales para presentación en el cliente; el servidor sigue siendo la verdad. */

import { percentOfCents, sumCents } from "@shared/money";
import type { Order } from "@shared/types";

export type OrderTotalsCents = {
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
};

export function orderTotalsCents(orders: readonly Order[]): OrderTotalsCents {
  const lines = orders.flatMap(order =>
    order.items.map(item => ({
      subtotal: item.unitPriceCents * item.qty,
      tax: percentOfCents(item.unitPriceCents * item.qty, item.taxRatePct),
    })),
  );
  const subtotalCents = sumCents(lines.map(line => line.subtotal));
  const taxCents = sumCents(lines.map(line => line.tax));
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

export function countOrderItems(orders: readonly Order[]): number {
  return orders.reduce(
    (total, order) => total + order.items.reduce((count, item) => count + item.qty, 0),
    0,
  );
}
