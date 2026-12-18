/**
 * Ticket de anulación de comanda (`docs/modulo-impresion.md` §6.2).
 */

import type { PrintDoc } from "../types";
import { roleLabel } from "./common";
import { divider, leftRight } from "./format";

export type VoidTicketItem = { qty: number; name: string; note?: string };

export type VoidTicketData = {
  orderId: string;
  station: "kitchen" | "bar";
  tableLabel?: string;
  /** hh:mm de la anulación. */
  occurredAt: string;
  reason?: string;
  cancelledBy: { name: string; role: string };
  items: VoidTicketItem[];
  alreadyPrepared?: boolean;
  channel?: { id: string; customerName: string };
};

export function renderVoidTicket(data: VoidTicketData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [
    {
      text: "** ANULACIÓN **",
      align: "center",
      bold: true,
      doubleHeight: true,
      doubleWidth: true,
    },
    { text: `${data.orderId} · ${data.station === "kitchen" ? "COCINA" : "BARRA"}` },
  ];

  if (data.channel) blocks.push({ text: `${data.channel.id} · ${data.channel.customerName}` });
  blocks.push({ text: `${data.tableLabel ?? "Mostrador"} · ${data.occurredAt}` });
  blocks.push({ text: divider(cols) });
  blocks.push({ text: `MOTIVO: ${data.reason ?? "Sin motivo"}` });
  blocks.push({ text: `CANCELÓ: ${data.cancelledBy.name} (${roleLabel(data.cancelledBy.role)})` });
  blocks.push({ text: divider(cols) });

  for (const item of data.items) {
    blocks.push({ text: leftRight(`${item.qty}x ${item.name}`, "[CANCELADO]", cols), bold: true });
    if (item.note) blocks.push({ text: `   + ${item.note}` });
  }

  blocks.push({ text: divider(cols) });
  blocks.push({
    text: data.alreadyPrepared
      ? "YA PREPARADO · Descartar y avisar a cocina"
      : "NO PREPARAR · Avisar a cocina",
    bold: true,
  });

  return { blocks, cut: "partial" };
}
