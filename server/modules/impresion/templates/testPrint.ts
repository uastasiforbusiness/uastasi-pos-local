/**
 * Test de impresora (`docs/modulo-impresion.md` §6.6).
 */

import type { PrintDoc } from "../types";
import { divider, formatDateTimeLong } from "./format";

export type TestPrintData = {
  printerName: string;
  ip: string;
  port: number;
  station: string;
  paperWidthMm: number;
  codepage: string;
  date: Date;
  columns: number;
  supportsDleEot: boolean;
  /** Estado DLE EOT legible, p. ej. `online`. */
  dleStatus?: string;
  openDrawer?: boolean;
};

export function renderTestPrint(data: TestPrintData, cols = 48): PrintDoc {
  const blocks: PrintDoc["blocks"] = [
    {
      text: "** TEST DE IMPRESORA **",
      align: "center",
      bold: true,
      doubleHeight: true,
    },
    { text: `Impresora: ${data.printerName}` },
    { text: `IP: ${data.ip}:${data.port}` },
    { text: `Estación: ${data.station} · ${data.paperWidthMm}mm · ${data.codepage}` },
    { text: `Fecha: ${formatDateTimeLong(data.date)}` },
    { text: divider(cols) },
    { text: "Ñandú áéíóú üñ ¿¡ €" },
    { text: "0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
    { text: divider(cols) },
    { text: `Ancho: ${data.columns} columnas` },
    {
      text: data.supportsDleEot
        ? `DLE EOT: soportado (${data.dleStatus ?? "unknown"})`
        : "DLE EOT: no soportado (degradación TCP)",
    },
  ];

  if (data.openDrawer) blocks.push({ text: "Pulso de cajón enviado" });

  blocks.push({ text: divider(cols) });
  blocks.push({ text: "Prueba de corte parcial" });

  return { blocks, cut: "partial", openDrawer: data.openDrawer };
}
