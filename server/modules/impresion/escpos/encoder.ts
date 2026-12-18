/**
 * Encoder ESC/POS: `PrintDoc` → bytes crudos (`docs/modulo-impresion.md` §4.3).
 */

import type { Codepage, CutMode, PrintDoc } from "../types";
import { CODEPAGE_ESC_POS, encodeText } from "./codepage";
import * as cmd from "./commands";

export type EncodeOptions = {
  codepage: Codepage;
  paperWidthMm?: number;
  cutMode?: CutMode;
  beep?: boolean;
};

/** 80 mm → 48 columnas; 58 mm → 32. */
export function columnsForWidth(paperWidthMm: number): number {
  return paperWidthMm >= 80 ? 48 : 32;
}

export function encodeDocument(doc: PrintDoc, options: EncodeOptions): Buffer {
  const parts: Buffer[] = [cmd.init(), cmd.selectCodepage(CODEPAGE_ESC_POS[options.codepage])];

  for (const block of doc.blocks) {
    if (block.align) parts.push(cmd.align(block.align));
    if (block.bold) parts.push(cmd.bold(true));
    if (block.doubleHeight && block.doubleWidth) parts.push(cmd.doubleHeightWidth());
    else if (block.doubleHeight) parts.push(cmd.doubleHeight());
    else if (block.doubleWidth) parts.push(cmd.doubleWidth());

    parts.push(encodeText(block.text, options.codepage), cmd.NEWLINE);

    parts.push(cmd.sizeNormal());
    if (block.bold) parts.push(cmd.bold(false));
    if (block.align) parts.push(cmd.align("left"));
    if (block.feedAfter) parts.push(cmd.feed(block.feedAfter));
  }

  if (options.beep) parts.push(cmd.beep());
  if (doc.openDrawer) parts.push(cmd.drawerPulse(2));

  const cut = doc.cut ?? options.cutMode ?? "partial";
  if (cut === "partial") parts.push(cmd.cutPartial());
  else if (cut === "full") parts.push(cmd.cutFull());

  return Buffer.concat(parts);
}

/** Vista de texto plano del documento, para `payload_json.textPreview`. */
export function docToText(doc: PrintDoc): string {
  return doc.blocks.map((block) => block.text).join("\n");
}
