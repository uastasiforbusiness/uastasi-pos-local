/**
 * Ticket expo consolidado (`docs/modulo-impresion.md` §6.3).
 */

import type { PrintDoc } from "../types";
import { divider } from "./format";

export type ExpoItem = { qty: number; name: string; note?: string };

export type ExpoStationGroup = { station: "kitchen" | "bar"; items: ExpoItem[] };

export type ExpoTicketData = {
  orderId: string;
  tableLabel?: string;
  /** hh:mm de creación. */
  createdAt: string;
  customerLabel?: string;
  waiterName?: string;
  groups: ExpoStationGroup[];
  totalItems: number;
  /** hh:mm del envío. */
  sentAt: string;
  groupId: string;
  channel?: {
    customerName: string;
    channel: "delivery" | "pickup";
    promisedAt?: string;
    address?: string;
  };
};

const STATION_ORDER: Array<ExpoStationGroup["station"]> = ["kitchen", "bar"];

export function renderExpoTicket(data: ExpoTicketData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [
    {
      text: "** EXPO · PEDIDO COMPLETO **",
      align: "center",
      bold: true,
      doubleHeight: true,
    },
    { text: `${data.orderId} · ${data.tableLabel ?? "Mostrador"} · ${data.createdAt}` },
  ];

  if (data.channel) {
    blocks.push({
      text: `Cliente: ${data.channel.customerName} · ${data.channel.channel === "delivery" ? "Delivery" : "Pickup"} · ${data.channel.promisedAt ?? "Lo antes posible"}`,
    });
    if (data.channel.address) blocks.push({ text: `Dirección: ${data.channel.address}` });
  } else {
    blocks.push({
      text: `Cliente: ${data.customerLabel ?? data.tableLabel ?? "Mostrador"} · Mesero: ${data.waiterName ?? "-"}`,
    });
  }

  blocks.push({ text: divider(cols) });

  const sorted = [...data.groups].sort(
    (a, b) => STATION_ORDER.indexOf(a.station) - STATION_ORDER.indexOf(b.station),
  );
  for (const group of sorted) {
    if (group.items.length === 0) continue;
    blocks.push({ text: `[${group.station === "kitchen" ? "COCINA" : "BARRA"}]`, bold: true });
    for (const item of group.items) {
      blocks.push({ text: `${item.qty}x ${item.name}` });
      if (item.note) blocks.push({ text: `   + ${item.note}` });
    }
  }

  blocks.push({ text: divider(cols) });
  blocks.push({ text: `TOTAL ARTÍCULOS: ${data.totalItems}` });
  blocks.push({ text: `Envío: ${data.sentAt} · Grupo: ${data.groupId}` });

  return { blocks, cut: "partial" };
}
