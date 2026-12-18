/**
 * Transporte TCP:9100 real. La interfaz `SocketFactory` permite sustituirlo en
 * pruebas por un servidor `node:net` local o un doble en memoria.
 */

import net from "node:net";

export interface PrinterSocket {
  write(data: Buffer): Promise<void>;
  /** Siguiente byte recibido o `null` si vence `timeoutMs`. */
  readByte(timeoutMs: number): Promise<number | null>;
  end(): Promise<void>;
  destroy(): void;
}

export type SocketConnectOptions = { host: string; port: number; timeoutMs: number };
export type SocketFactory = (options: SocketConnectOptions) => Promise<PrinterSocket>;

export function createTcpSocketFactory(): SocketFactory {
  return ({ host, port, timeoutMs }) =>
    new Promise<PrinterSocket>((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      const connectTimer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`TCP connect timeout ${host}:${port}`));
      }, timeoutMs);

      socket.once("error", (error) => {
        clearTimeout(connectTimer);
        reject(error);
      });

      socket.once("connect", () => {
        clearTimeout(connectTimer);
        let buffer = Buffer.alloc(0);
        let waiter: { resolve: (value: number | null) => void; timer: NodeJS.Timeout } | null = null;

        const settleWaiter = (value: number | null) => {
          if (!waiter) return;
          const current = waiter;
          waiter = null;
          clearTimeout(current.timer);
          current.resolve(value);
        };

        const flush = () => {
          if (!waiter || buffer.length === 0) return;
          const byte = buffer[0];
          buffer = buffer.subarray(1);
          settleWaiter(byte);
        };

        socket.on("data", (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          flush();
        });
        socket.once("close", () => settleWaiter(null));
        socket.on("error", () => settleWaiter(null));

        resolve({
          write: (data) =>
            new Promise<void>((res, rej) => {
              socket.write(data, (error) => (error ? rej(error) : res()));
            }),
          readByte: (ms) =>
            new Promise<number | null>((res) => {
              if (buffer.length > 0) {
                const byte = buffer[0];
                buffer = buffer.subarray(1);
                res(byte);
                return;
              }
              waiter = { resolve: res, timer: setTimeout(() => settleWaiter(null), ms) };
            }),
          end: () =>
            new Promise<void>((res) => {
              if (socket.destroyed) {
                res();
                return;
              }
              socket.end(() => res());
              socket.once("close", () => res());
            }),
          destroy: () => socket.destroy(),
        });
      });
    });
}
