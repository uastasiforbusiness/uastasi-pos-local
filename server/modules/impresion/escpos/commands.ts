/**
 * Comandos ESC/POS en bytes crudos (`docs/modulo-impresion.md` §4.1).
 * Nada aquí conoce reglas de negocio: solo secuencias del protocolo.
 */

import type { Align } from "../types";

const ESC = 0x1b;
const GS = 0x1d;
const DLE = 0x10;
const EOT = 0x04;

export function init(): Buffer {
  return Buffer.from([ESC, 0x40]);
}

/** `ESC t n` */
export function selectCodepage(n: number): Buffer {
  return Buffer.from([ESC, 0x74, n & 0xff]);
}

const ALIGN_BYTE: Record<Align, number> = { left: 0, center: 1, right: 2 };

/** `ESC a n` */
export function align(value: Align): Buffer {
  return Buffer.from([ESC, 0x61, ALIGN_BYTE[value]]);
}

/** `ESC E n` */
export function bold(on: boolean): Buffer {
  return Buffer.from([ESC, 0x45, on ? 1 : 0]);
}

/** `ESC ! n` */
export function printMode(n: number): Buffer {
  return Buffer.from([ESC, 0x21, n & 0xff]);
}

export function doubleHeight(): Buffer {
  return printMode(0x10);
}

export function doubleWidth(): Buffer {
  return printMode(0x20);
}

export function doubleHeightWidth(): Buffer {
  return printMode(0x30);
}

export function sizeNormal(): Buffer {
  return printMode(0x00);
}

/** `ESC d n` (1..8) */
export function feed(lines: number): Buffer {
  const n = Math.max(0, Math.min(255, Math.trunc(lines)));
  return Buffer.from([ESC, 0x64, n]);
}

/** `GS V 66 0` corte parcial. */
export function cutPartial(): Buffer {
  return Buffer.from([GS, 0x56, 0x42, 0x00]);
}

/** `GS V 0` corte total. */
export function cutFull(): Buffer {
  return Buffer.from([GS, 0x56, 0x00]);
}

/** `ESC p pin 25 250` (50 ms on / 500 ms off). */
export function drawerPulse(pin: 2 | 5 = 2): Buffer {
  return Buffer.from([ESC, 0x70, pin === 2 ? 0x00 : 0x01, 0x19, 0xfa]);
}

/** `ESC B 3 2` (solo si `settings.print.beep=true`). */
export function beep(): Buffer {
  return Buffer.from([ESC, 0x42, 0x03, 0x02]);
}

/** `DLE EOT n` */
export function dleEot(n: 1 | 2 | 3 | 4): Buffer {
  return Buffer.from([DLE, EOT, n]);
}

export const NEWLINE = Buffer.from([0x0a]);

export const ESCPOS_BYTES = {
  ESC,
  GS,
  DLE,
  EOT,
} as const;
