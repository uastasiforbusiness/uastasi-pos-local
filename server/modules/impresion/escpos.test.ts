import { describe, expect, it } from "vitest";
import * as cmd from "./escpos/commands";
import { CODEPAGE_ESC_POS, encodeText } from "./escpos/codepage";
import { columnsForWidth, docToText, encodeDocument } from "./escpos/encoder";
import type { PrintDoc } from "./types";

describe("comandos ESC/POS", () => {
  it("emite los bytes exactos del contrato", () => {
    expect([...cmd.init()]).toEqual([0x1b, 0x40]);
    expect([...cmd.selectCodepage(19)]).toEqual([0x1b, 0x74, 19]);
    expect([...cmd.align("center")]).toEqual([0x1b, 0x61, 1]);
    expect([...cmd.align("right")]).toEqual([0x1b, 0x61, 2]);
    expect([...cmd.bold(true)]).toEqual([0x1b, 0x45, 1]);
    expect([...cmd.bold(false)]).toEqual([0x1b, 0x45, 0]);
    expect([...cmd.doubleHeight()]).toEqual([0x1b, 0x21, 0x10]);
    expect([...cmd.doubleWidth()]).toEqual([0x1b, 0x21, 0x20]);
    expect([...cmd.doubleHeightWidth()]).toEqual([0x1b, 0x21, 0x30]);
    expect([...cmd.sizeNormal()]).toEqual([0x1b, 0x21, 0x00]);
    expect([...cmd.feed(3)]).toEqual([0x1b, 0x64, 3]);
    expect([...cmd.cutPartial()]).toEqual([0x1d, 0x56, 0x42, 0x00]);
    expect([...cmd.cutFull()]).toEqual([0x1d, 0x56, 0x00]);
    expect([...cmd.drawerPulse(2)]).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    expect([...cmd.drawerPulse(5)]).toEqual([0x1b, 0x70, 0x01, 0x19, 0xfa]);
    expect([...cmd.dleEot(1)]).toEqual([0x10, 0x04, 0x01]);
    expect([...cmd.beep()]).toEqual([0x1b, 0x42, 0x03, 0x02]);
  });
});

describe("codepages", () => {
  it("mapea PC858/CP850/WPC1252 a su ESC t n", () => {
    expect(CODEPAGE_ESC_POS).toEqual({ PC858: 19, CP850: 2, WPC1252: 16 });
  });

  it("codifica acentos y ñ con golden bytes reales por codepage (nunca UTF-8)", () => {
    const text = "Café ñandú ¿¡";
    // PC858 y CP850 comparten tabla salvo el euro (0xD5).
    const esperadoCp850 = [0x43, 0x61, 0x66, 0x82, 0x20, 0xa4, 0x61, 0x6e, 0x64, 0xa3, 0x20, 0xa8, 0xad];
    const esperadoWpc1252 = [0x43, 0x61, 0x66, 0xe9, 0x20, 0xf1, 0x61, 0x6e, 0x64, 0xfa, 0x20, 0xbf, 0xa1];
    expect([...encodeText(text, "PC858")]).toEqual(esperadoCp850);
    expect([...encodeText(text, "CP850")]).toEqual(esperadoCp850);
    expect([...encodeText(text, "WPC1252")]).toEqual(esperadoWpc1252);
    // Mayúsculas, diéresis, cedilla y grado según CP850.TXT oficial.
    const symbols = "ÁÉÍÓÚÜÇ°";
    expect([...encodeText(symbols, "CP850")]).toEqual([0xb5, 0x90, 0xd6, 0xe0, 0xe9, 0x9a, 0x80, 0xf8]);
    expect([...encodeText(symbols, "PC858")]).toEqual([0xb5, 0x90, 0xd6, 0xe0, 0xe9, 0x9a, 0x80, 0xf8]);
  });

  it("resuelve el euro según el codepage", () => {
    expect([...encodeText("€", "PC858")]).toEqual([0xd5]);
    expect([...encodeText("€", "WPC1252")]).toEqual([0x80]);
    expect([...encodeText("€", "CP850")]).toEqual([0x3f]);
  });

  it("degrada caracteres desconocidos a ? y no trunca fallbacks expandidos", () => {
    expect([...encodeText("日本", "PC858")]).toEqual([0x3f, 0x3f]);
    expect([...encodeText("…", "PC858")]).toEqual([0x2e, 0x2e, 0x2e]);
    expect([...encodeText("A…B", "WPC1252")]).toEqual([0x41, 0x2e, 0x2e, 0x2e, 0x42]);
  });
});

describe("encoder de documento", () => {
  it("inicia con ESC @ + codepage y termina con corte", () => {
    const doc: PrintDoc = { blocks: [{ text: "Hola" }] };
    const bytes = encodeDocument(doc, { codepage: "PC858", paperWidthMm: 80 });
    expect([...bytes.subarray(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect([...bytes.subarray(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
    expect(bytes.toString("latin1")).toContain("Hola\n");
  });

  it("aplica estilos por bloque y los restaura", () => {
    const bytes = encodeDocument(
      { blocks: [{ text: "Grande", align: "center", bold: true, doubleHeight: true, doubleWidth: true, feedAfter: 2 }] },
      { codepage: "CP850" },
    );
    const hex = [...bytes];
    expect(hex).toContain(0x1b);
    expect(bytes.includes(Buffer.from([0x1b, 0x61, 0x01]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1b, 0x45, 0x01]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1b, 0x21, 0x30]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1b, 0x21, 0x00]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1b, 0x45, 0x00]))).toBe(true);
    expect(bytes.includes(Buffer.from([0x1b, 0x64, 2]))).toBe(true);
  });

  it("emite pulso de cajón antes del corte", () => {
    const bytes = encodeDocument(
      { blocks: [{ text: "Caja" }], openDrawer: true, cut: "partial" },
      { codepage: "PC858" },
    );
    const drawerAt = bytes.indexOf(Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]));
    const cutAt = bytes.indexOf(Buffer.from([0x1d, 0x56, 0x42, 0x00]));
    expect(drawerAt).toBeGreaterThan(-1);
    expect(cutAt).toBeGreaterThan(drawerAt);
  });

  it("respeta cut none y cut full", () => {
    const none = encodeDocument({ blocks: [{ text: "x" }], cut: "none" }, { codepage: "PC858" });
    expect(none.includes(Buffer.from([0x1d, 0x56]))).toBe(false);
    const full = encodeDocument({ blocks: [{ text: "x" }], cut: "full" }, { codepage: "PC858" });
    expect(full.subarray(-3)).toEqual(Buffer.from([0x1d, 0x56, 0x00]));
  });

  it("cuenta columnas por ancho de papel", () => {
    expect(columnsForWidth(80)).toBe(48);
    expect(columnsForWidth(58)).toBe(32);
  });

  it("genera preview de texto plano", () => {
    expect(docToText({ blocks: [{ text: "uno" }, { text: "dos" }] })).toBe("uno\ndos");
  });
});
