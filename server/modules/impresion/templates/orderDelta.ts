/**
 * Comanda delta de cocina / barra (`docs/modulo-impresion.md` §6.1).
 * Solo ítems nuevos del envío, sin precios.
 */

import type { PrintDoc } from "../types";
import { reprintBanner } from "./common";
import { divider, leftRight, qtyName, wrap } from "./format";

export type OrderDeltaItem = {
  qty: number;
  name: string;
  note?: string;
  modifiers?: string[];
};

export type OrderDeltaChannel = {
  id: string;
  customerName: string;
  channel: "delivery" | "pickup";
  promisedAt?: string;
};

export type OrderDeltaData = {
  station: "kitchen" | "bar";
  orderId: string;
  tableLabel?: string;
  waiterName?: string;
  /** hh:mm del envío. */
  sentAt: string;
  sendNumber: number;
  items: OrderDeltaItem[];
  orderNote?: string;
  channel?: OrderDeltaChannel;
  reprint?: boolean;
};

export function renderOrderDelta(data: OrderDeltaData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [];
  if (data.reprint) blocks.push(reprintBanner());

  blocks.push({
    text: `** ${data.station === "kitchen" ? "COCINA" : "BARRA"} **`,
    align: "center",
    bold: true,
    doubleHeight: true,
    doubleWidth: true,
  });
  blocks.push({ text: leftRight(data.orderId, data.tableLabel ?? "", cols) });

  if (data.channel) {
    blocks.push({ text: `${data.channel.id} · ${data.channel.customerName}` });
    blocks.push({
      text: `${data.channel.channel === "delivery" ? "Delivery" : "Pickup"} · ${data.channel.promisedAt ?? "Lo antes posible"}`,
    });
  } else {
    blocks.push({
      text: leftRight(`${data.tableLabel ?? "Mostrador"} · Mesero: ${data.waiterName ?? "-"}`, data.sentAt, cols),
    });
  }

  blocks.push({ text: divider(cols) });

  for (const item of data.items) {
    blocks.push({ text: qtyName(item.qty, item.name, cols), bold: true, doubleHeight: true });
    for (const modifier of item.modifiers ?? []) blocks.push({ text: `   + ${modifier}` });
    if (item.note) blocks.push({ text: `   + ${item.note}` });
  }

  blocks.push({ text: divider(cols) });
  blocks.push({ text: `ENVÍO #${data.sendNumber} · ${data.sentAt}` });
  if (data.orderNote) blocks.push({ text: wrap(`NOTA: ${data.orderNote}`, cols) });

  return { blocks, cut: "partial" };
}
