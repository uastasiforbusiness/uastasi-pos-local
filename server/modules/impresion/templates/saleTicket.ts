/**
 * Ticket de venta no fiscal (`docs/modulo-impresion.md` §6.4, RN-IMP-04).
 * Nunca usa la palabra "factura" ni datos CFDI (`ESP-CFG-31`).
 */

import type { PrintDoc } from "../types";
import { reprintBanner } from "./common";
import { center, divider, formatDateTimeShort, leftRight, money, wrap } from "./format";

export type SaleLine = { qty: number; name: string; totalCents: number; note?: string };
export type SalePayment = { label: string; amountCents: number };

export type SaleTicketData = {
  business: { name: string; legend?: string; rfc?: string; address?: string };
  saleId: string;
  date: Date;
  /** `Mesa 4 · Cajero: María`, `Mostrador · Cajero: María`, `Delivery DEL-00023 · Cajero: María`. */
  context: string;
  items: SaleLine[];
  subtotalCents: number;
  taxCents: number;
  /** Tasa congelada de la venta; si hay tasas distintas, omitir. */
  taxRatePct?: number;
  totalCents: number;
  payments: SalePayment[];
  reprint?: boolean;
};

export function renderSaleTicket(data: SaleTicketData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [];
  if (data.reprint) blocks.push(reprintBanner());

  blocks.push({
    text: center(data.business.name.toUpperCase(), Math.floor(cols / 2)),
    align: "center",
    bold: true,
    doubleHeight: true,
    doubleWidth: true,
  });
  blocks.push({
    text: data.business.legend ?? "Comprobante operativo no fiscal",
    align: "center",
  });
  if (data.business.rfc) blocks.push({ text: `RFC: ${data.business.rfc}`, align: "center" });
  if (data.business.address) blocks.push({ text: wrap(data.business.address, cols), align: "center" });

  blocks.push({ text: divider(cols) });
  blocks.push({ text: leftRight(data.saleId, formatDateTimeShort(data.date), cols) });
  blocks.push({ text: data.context });
  blocks.push({ text: divider(cols) });

  for (const item of data.items) {
    blocks.push({ text: leftRight(`${item.qty}x ${item.name}`, money(item.totalCents), cols) });
    if (item.note) blocks.push({ text: `   ${item.note}` });
  }

  blocks.push({ text: divider(cols) });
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

  blocks.push({ text: divider(cols) });
  blocks.push({ text: `Pago: ${data.payments.length > 1 ? "Mixto" : data.payments[0]?.label ?? "N/D"}` });
  for (const payment of data.payments) {
    blocks.push({ text: leftRight(`  ${payment.label}`, money(payment.amountCents), cols) });
  }

  blocks.push({ text: divider(cols) });
  blocks.push({ text: center("¡Gracias por su visita!", cols) });

  return { blocks, cut: "partial" };
}
