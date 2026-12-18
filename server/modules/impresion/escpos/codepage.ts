/**
 * Codepages de impresora (`docs/modulo-impresion.md` §4.2).
 *
 * Regla: nunca enviar UTF-8 crudo. Cada string se mapea a un byte por carácter
 * SEGÚN EL CODEPAGE seleccionado con `ESC t n`:
 * - WPC1252: Latin-1 (<=0xFF) y `€` = 0x80.
 * - CP850: tabla oficial `CP850.TXT` del Unicode Consortium (bytes 0x80–0xFF).
 * - PC858: igual que CP850 salvo `€` = 0xD5 (sustituye al punto sin punto U+0131).
 * - Carácter no mapeado → `?` (0x3F).
 *
 * Latin-1 solo coincide con WPC1252: en CP850/PC858 los acentos y la `ñ`
 * tienen otro byte (p. ej. `ñ` = 0xA4; enviar Latin-1 0xF1 imprime `±`).
 */

import type { Codepage } from "../types";

/** Valor de `n` para `ESC t n`. */
export const CODEPAGE_ESC_POS: Record<Codepage, number> = {
  PC858: 19,
  CP850: 2,
  WPC1252: 16,
};

/**
 * Tabla oficial CP850 (`CP850.TXT`, Unicode Consortium) para los bytes
 * 0x80–0xFF en orden: el índice `byte - 0x80` contiene el code point Unicode.
 */
const CP850_HIGH_CODE_POINTS = [
  0x00c7, 0x00fc, 0x00e9, 0x00e2, 0x00e4, 0x00e0, 0x00e5, 0x00e7,
  0x00ea, 0x00eb, 0x00e8, 0x00ef, 0x00ee, 0x00ec, 0x00c4, 0x00c5,
  0x00c9, 0x00e6, 0x00c6, 0x00f4, 0x00f6, 0x00f2, 0x00fb, 0x00f9,
  0x00ff, 0x00d6, 0x00dc, 0x00f8, 0x00a3, 0x00d8, 0x00d7, 0x0192,
  0x00e1, 0x00ed, 0x00f3, 0x00fa, 0x00f1, 0x00d1, 0x00aa, 0x00ba,
  0x00bf, 0x00ae, 0x00ac, 0x00bd, 0x00bc, 0x00a1, 0x00ab, 0x00bb,
  0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x00c1, 0x00c2, 0x00c0,
  0x00a9, 0x2563, 0x2551, 0x2557, 0x255d, 0x00a2, 0x00a5, 0x2510,
  0x2514, 0x2534, 0x252c, 0x251c, 0x2500, 0x253c, 0x00e3, 0x00c3,
  0x255a, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256c, 0x00a4,
  0x00f0, 0x00d0, 0x00ca, 0x00cb, 0x00c8, 0x0131, 0x00cd, 0x00ce,
  0x00cf, 0x2518, 0x250c, 0x2588, 0x2584, 0x00a6, 0x00cc, 0x2580,
  0x00d3, 0x00df, 0x00d4, 0x00d2, 0x00f5, 0x00d5, 0x00b5, 0x00fe,
  0x00de, 0x00da, 0x00db, 0x00d9, 0x00fd, 0x00dd, 0x00af, 0x00b4,
  0x00ad, 0x00b1, 0x2017, 0x00be, 0x00b6, 0x00a7, 0x00f7, 0x00b8,
  0x00b0, 0x00a8, 0x00b7, 0x00b9, 0x00b3, 0x00b2, 0x25a0, 0x00a0,
] as const;

function buildHighMap(): Map<number, number> {
  const map = new Map<number, number>();
  CP850_HIGH_CODE_POINTS.forEach((codePoint, index) => {
    if (codePoint !== 0x0131) map.set(codePoint, 0x80 + index);
  });
  return map;
}

const CP850_HIGH_MAP = buildHighMap();

/** PC858 = CP850 con el byte 0xD5 reservado para `€` (sin punto sin punto). */
const PC858_HIGH_MAP: Map<number, number> = (() => {
  const map = buildHighMap();
  map.set(0x20ac, 0xd5);
  return map;
})();

/** Puntuación tipográfica que los tickets usan y que se degrada a ASCII. */
const ASCII_FALLBACK: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2013": "-",
  "\u2014": "-",
  "\u2026": "...",
  "\u00a0": " ",
  // Aviso de fallback de impresión: Latin-1 no tiene ⚠.
  "\u26a0": "!",
};

function encodeCodePoint(codePoint: number, codepage: Codepage): number {
  if (codepage === "WPC1252") {
    if (codePoint <= 0xff) return codePoint;
    if (codePoint === 0x20ac) return 0x80;
    return 0x3f;
  }
  if (codePoint <= 0x7f) return codePoint;
  const map = codepage === "PC858" ? PC858_HIGH_MAP : CP850_HIGH_MAP;
  return map.get(codePoint) ?? 0x3f;
}

/** Codifica texto a bytes reales del codepage indicado (nunca UTF-8). */
export function encodeText(text: string, codepage: Codepage): Buffer {
  const normalized = text.normalize("NFC");
  const bytes: number[] = [];
  for (const char of Array.from(normalized)) {
    const source = ASCII_FALLBACK[char] ?? char;
    for (const c of Array.from(source)) {
      bytes.push(encodeCodePoint(c.codePointAt(0)!, codepage));
    }
  }
  return Buffer.from(bytes);
}
