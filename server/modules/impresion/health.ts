/**
 * Salud de impresora con `DLE EOT` y caché en memoria TTL 30 s
 * (`docs/modulo-impresion.md` §5, RN-IMP-08).
 *
 * Máscaras reales (Epson TM):
 * - Todo byte DLE EOT válido tiene bits fijos: bit0=0, bit1=1, bit4=1, bit7=0
 *   (`(b & 0x12) === 0x12 && (b & 0x81) === 0`). Sano = 0x12.
 * - EOT1: bit3 (0x08) = offline; bit2 (0x04) = cajón (pin 3 high en el conector
 *   RJ12/RJ11; la polaridad real depende del cableado de cada instalación, por
 *   eso se expone como `drawerOpen` sin afectar el estado online).
 * - EOT2: bit2 (0x04) = tapa abierta; bit5 (0x20) = fin de papel.
 * - EOT3: bit3 (0x08) = error de cutter.
 * - EOT4: bits5-6 (0x60) = fin de papel; bits2-3 (0x0C) = near-end.
 *   Se comprueba fin de papel ANTES que near-end (near-end no es "sin papel").
 *
 * Degradación elegante:
 * - `supports_dle_eot=false` → solo se prueba TCP:9100.
 * - Sin respuesta dentro del timeout pero TCP acepta → `unknown`, nunca `offline`.
 * - Máximo 4 comandos consecutivos sin respuesta.
 * - Un byte inválido (p. ej. 0x00) no se considera estado sano.
 */

import { dleEot } from "./escpos/commands";
import type { SocketFactory } from "./tcp";
import type { PrinterConfig, PrinterStatus, PrinterStatusValue } from "./types";

export type HealthMonitorOptions = {
  connect: SocketFactory;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
  maxCommands?: number;
};

const DEFAULT_TIMEOUT_MS = 1800;
const DEFAULT_TTL_MS = 30_000;
const DEFAULT_MAX_COMMANDS = 4;

/** Bits fijos de una respuesta DLE EOT válida: bit1=1, bit4=1, bit0=0, bit7=0. */
export function isValidDleEotByte(byte: number | null | undefined): byte is number {
  if (byte === null || byte === undefined) return false;
  return (byte & 0x12) === 0x12 && (byte & 0x81) === 0;
}

function hasBit(byte: number | null | undefined, mask: number): boolean {
  return isValidDleEotByte(byte) && (byte & mask) !== 0;
}

export class PrinterHealthMonitor {
  private readonly cache = new Map<string, PrinterStatus>();
  private readonly connect: SocketFactory;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly maxCommands: number;

  constructor(options: HealthMonitorOptions) {
    this.connect = options.connect;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxCommands = options.maxCommands ?? DEFAULT_MAX_COMMANDS;
  }

  getCached(printerId: string): PrinterStatus | undefined {
    return this.cache.get(printerId);
  }

  invalidate(printerId?: string): void {
    if (printerId) this.cache.delete(printerId);
    else this.cache.clear();
  }

  async getStatus(printer: PrinterConfig, options: { force?: boolean } = {}): Promise<PrinterStatus> {
    const cached = this.cache.get(printer.id);
    const now = this.now();
    if (!options.force && cached && now - cached.checkedAt < this.ttlMs) {
      return { ...cached, cached: true };
    }
    const status = await this.probe(printer);
    this.cache.set(printer.id, status);
    return status;
  }

  private async probe(printer: PrinterConfig): Promise<PrinterStatus> {
    const checkedAt = this.now();
    const base = {
      printerId: printer.id,
      dleEotSupported: printer.supportsDleEot,
      checkedAt,
      cached: false,
    };

    let socket;
    try {
      socket = await this.connect({ host: printer.ip, port: printer.port, timeoutMs: this.timeoutMs });
    } catch {
      return { ...base, status: "offline", tcpReachable: false };
    }

    try {
      if (!printer.supportsDleEot) {
        return { ...base, status: "online", tcpReachable: true };
      }

      const responses: Array<number | null> = [];
      let consecutiveTimeouts = 0;
      for (const n of [1, 2, 3, 4] as const) {
        if (consecutiveTimeouts >= this.maxCommands) break;
        await socket.write(dleEot(n));
        const response = await socket.readByte(this.timeoutMs);
        responses.push(response);
        consecutiveTimeouts = response === null ? consecutiveTimeouts + 1 : 0;
      }

      if (responses.every((response) => response === null)) {
        return {
          ...base,
          status: "unknown",
          tcpReachable: true,
          error: "DLE EOT timeout",
        };
      }

      if (!responses.some((response) => isValidDleEotByte(response))) {
        return {
          ...base,
          status: "unknown",
          tcpReachable: true,
          error: "DLE EOT inválido",
        };
      }

      const [eot1, eot2, eot3, eot4] = responses;
      const drawerOpen = hasBit(eot1, 0x04);
      const offline = hasBit(eot1, 0x08);
      const coverOpen = hasBit(eot2, 0x04);
      const coverPaperEnd = hasBit(eot2, 0x20);
      const cutterError = hasBit(eot3, 0x08);
      // EOT4: fin de papel (bits 5-6) se comprueba antes que near-end (bits 2-3).
      const paperEnd = coverPaperEnd || hasBit(eot4, 0x60);
      const paperNearEnd = hasBit(eot4, 0x0c);

      let status: PrinterStatusValue = "online";
      if (coverOpen) status = "open_cover";
      else if (cutterError) status = "cutter_error";
      else if (paperEnd) status = "no_paper";
      else if (offline) status = "offline";

      return {
        ...base,
        status,
        tcpReachable: true,
        paperNearEnd,
        drawerOpen,
      };
    } finally {
      socket.destroy();
    }
  }
}
