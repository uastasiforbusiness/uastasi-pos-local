import { io } from "socket.io-client";

export type SocketResult<T> = { ok: boolean; data?: T; error?: string };

export const posSocket = io({
  autoConnect: true,
  transports: ["websocket", "polling"],
});

export function requestPos<T>(event: string, payload: unknown = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    posSocket.emit(event, payload, (result: SocketResult<T>) => {
      if (result.ok) resolve(result.data as T);
      else reject(new Error(result.error || "No fue posible completar la operación."));
    });
  });
}
