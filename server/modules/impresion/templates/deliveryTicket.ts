/**
 * Ticket delivery / pickup (`docs/modulo-impresion.md` §6.5, RN-IMP-12).
 * Copia maestra de empaque: es el único ticket con todos los ítems.
 */

import type { PrintDoc } from "../types";
import { divider, formatDateTimeShort, formatTime, leftRight, money, wrap } from "./format";

export type DeliveryTicketItem = { qty: number; name: string; note?: string };
export type DeliveryPayment = { label: string; amountCents: number };

export type DeliveryTicketData = {
  channel: "delivery" | "pickup";
  deliveryId: string;
  createdAt: Date;
  promisedAt?: Date;
  promisedMinutes?: number;
  customer: { name: string; phone?: string; address?: string };
  items: DeliveryTicketItem[];
  shippingCents: number;
  subtotalCents: number;
  taxCents: number;
  taxRatePct?: number;
  totalCents: number;
  payments: DeliveryPayment[];
  paid: boolean;
  packingNotes?: string;
};

export function renderDeliveryTicket(data: DeliveryTicketData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [
    {
      text: `** ${data.channel === "delivery" ? "DELIVERY" : "PICKUP"} **`,
      align: "center",
      bold: true,
      doubleHeight: true,
    },
    { text: leftRight(data.deliveryId, formatDateTimeShort(data.createdAt), cols) },
    {
      text: `Hora prometida: ${
        data.promisedAt
          ? `${formatTime(data.promisedAt)}${data.promisedMinutes !== undefined ? ` (${data.promisedMinutes} min)` : ""}`
          : "Lo antes posible"
      }`,
    },
    { text: `Cliente: ${data.customer.name}` },
  ];

  if (data.customer.phone) blocks.push({ text: `Tel: ${data.customer.phone}` });
  if (data.channel === "delivery") {
    blocks.push({ text: wrap(`Dir: ${data.customer.address ?? "-"}`, cols) });
  } else {
    blocks.push({ text: "Retiro en local" });
  }

  blocks.push({ text: divider(cols) });
  for (const item of data.items) {
    blocks.push({ text: `${item.qty}x ${item.name}` });
    if (item.note) blocks.push({ text: `   + ${item.note}` });
  }
  blocks.push({ text: divider(cols) });

  const articleCount = data.items.reduce((sum, item) => sum + item.qty, 0);
  blocks.push({ text: `ARTÍCULOS: ${articleCount}` });
  blocks.push({ text: leftRight("Envío:", money(data.shippingCents), cols) });
  blocks.push({ text: leftRight("Subtotal", money(data.subtotalCents), cols) });
  blocks.push({
    text: leftRight(
      data.taxRatePct !== undefined ? `IVA (${data.taxRatePct}%)` : "IVA",
      money(data.taxCents),
      cols,
    ),
  });
  blocks.push({
    text: leftRight("TOTAL", money(data.totalCents), cols),
    bold: true,
    doubleHeight: true,
  });

  if (data.payments.length > 1) {
    blocks.push({ text: `Pago: Mixto (${data.paid ? "Pagado" : "por cobrar"})` });
    for (const payment of data.payments) {
      blocks.push({ text: leftRight(`  ${payment.label}`, money(payment.amountCents), cols) });
    }
  } else {
    blocks.push({
      text: `Pago: ${data.payments[0]?.label ?? "N/D"} (${data.paid ? "Pagado" : "por cobrar"})`,
    });
  }

  blocks.push({ text: divider(cols) });
  blocks.push({ text: `EMPACAR: ${data.packingNotes ?? "bolsa sellada · cubiertos"}` });

  return { blocks, cut: "partial" };
}
