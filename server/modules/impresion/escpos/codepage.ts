/**
 * Codepages de impresora (`docs/modulo-impresion.md` §4.2).
 *
 * Regla: nunca enviar UTF-8 crudo. Cada string se mapea a un byte por carácter
 * (Latin-1 + excepciones puntuales) y se entrega a la impresora con `ESC t n`.
 */

import type { Codepage } from "../types";

/** Valor de `n` para `ESC t n`. */
export const CODEPAGE_ESC_POS: Record<Codepage, number> = {
  PC858: 19,
  CP850: 2,
  WPC1252: 16,
};

/**
 * Caracteres fuera de Latin-1 con representación conocida.
 * `€` existe en PC858 (0xD5) y Windows-1252 (0x80); CP850 no lo tiene.
 */
const SPECIAL: Record<Codepage, Record<string, number>> = {
  PC858: { "\u20ac": 0xd5 },
  CP850: { "\u20ac": 0x45 }, // "E"
  WPC1252: { "\u20ac": 0x80 },
};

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

/**
 * Codifica texto a bytes para el codepage indicado.
 * Acentos, `ñ`, `¿`, `¡`, `ü` están en Latin-1 y pasan tal cual.
 */
export function encodeText(text: string, codepage: Codepage): Buffer {
  const normalized = text.normalize("NFC");
  const special = SPECIAL[codepage];
  const out = Buffer.alloc(normalized.length);
  let length = 0;
  for (const char of Array.from(normalized)) {
    const fallback = ASCII_FALLBACK[char];
    const source = fallback ?? char;
    if (source.length > 1) {
      for (const c of Array.from(source)) {
        const code = c.codePointAt(0)!;
        out[length++] = code <= 0xff ? code : 0x3f;
      }
      continue;
    }
    const code = source.codePointAt(0)!;
    if (code <= 0xff) {
      out[length++] = code;
    } else if (special[source] !== undefined) {
      out[length++] = special[source];
    } else {
      out[length++] = 0x3f; // "?"
    }
  }
  return out.subarray(0, length);
}
