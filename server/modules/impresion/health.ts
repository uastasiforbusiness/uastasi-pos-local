/**
 * Salud de impresora con `DLE EOT` y caché en memoria TTL 30 s
 * (`docs/modulo-impresion.md` §5, RN-IMP-08).
 *
 * Degradación elegante:
 * - `supports_dle_eot=false` → solo se prueba TCP:9100.
 * - Sin respuesta dentro del timeout pero TCP acepta → `unknown`, nunca `offline`.
 * - Máximo 4 comandos consecutivos sin respuesta.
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

      const [general, offlineCause, errorCause, paper] = responses;
      const hasBit = (byte: number | null | undefined, bit: number): boolean =>
        byte !== null && byte !== undefined && (byte & (1 << bit)) !== 0;

      let status: PrinterStatusValue = "online";
      if (hasBit(offlineCause, 0)) status = "open_cover";
      else if (hasBit(errorCause, 1)) status = "cutter_error";
      else if (hasBit(offlineCause, 3) || hasBit(paper, 2) || hasBit(paper, 3)) status = "no_paper";
      else if (hasBit(general, 1)) status = "offline";

      return {
        ...base,
        status,
        tcpReachable: true,
        paperNearEnd: hasBit(paper, 0) || hasBit(paper, 1),
        drawerOpen: hasBit(general, 0),
      };
    } finally {
      socket.destroy();
    }
  }
}
