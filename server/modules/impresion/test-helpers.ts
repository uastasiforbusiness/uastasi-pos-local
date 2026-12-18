/**
 * Utilidades de prueba del módulo Impresión (no forma parte del runtime):
 * SQLite en memoria y socket TCP falso.
 */

import { createRequire } from "node:module";
import type { SqliteDb } from "./repo";
import type { PrinterSocket, SocketFactory } from "./tcp";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => unknown };

export function createTestDatabase(): SqliteDb {
  return new DatabaseSync(":memory:") as SqliteDb;
}

export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("waitUntil: timeout");
    await delay(5);
  }
}

export type MockConnection = { host: string; port: number; written: Buffer[] };

export type MockSocketFactory = {
  factory: SocketFactory;
  connections: MockConnection[];
  readonly maxActive: number;
  readonly active: number;
};

export function createMockSocketFactory(
  onWrite?: (data: Buffer, connectionIndex: number) => void | Promise<void>,
): MockSocketFactory {
  const connections: MockConnection[] = [];
  let active = 0;
  let maxActive = 0;

  const factory: SocketFactory = async ({ host, port }) => {
    const connection: MockConnection = { host, port, written: [] };
    connections.push(connection);
    const index = connections.length - 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active -= 1;
    };
    const socket: PrinterSocket = {
      write: async (data) => {
        connection.written.push(Buffer.from(data));
        await onWrite?.(data, index);
      },
      readByte: async () => null,
      end: async () => release(),
      destroy: () => release(),
    };
    return socket;
  };

  return {
    factory,
    connections,
    get maxActive() {
      return maxActive;
    },
    get active() {
      return active;
    },
  };
}
