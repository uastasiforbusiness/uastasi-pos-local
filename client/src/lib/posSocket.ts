import { io } from "socket.io-client";

export type SocketResult<T> = { ok: boolean; data?: T; error?: string; code?: string };

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const deviceId = randomId();

// Sin conexión automática: Socket.io exige token de sesión en el handshake.
export const posSocket = io({
  autoConnect: false,
  transports: ["websocket", "polling"],
});

/** Conecta (o reconecta) el socket enviando el token de sesión en `auth`. */
export function connectPosSocket(token: string): void {
  posSocket.auth = { token };
  if (!posSocket.connected) posSocket.connect();
}

/** Cierra el socket y limpia el token de `auth`. */
export function disconnectPosSocket(): void {
  posSocket.auth = {};
  posSocket.disconnect();
}

/** Login por PIN vía HTTP; devuelve la sesión con el token para el handshake. */
export async function loginWithPin<T>(pin: string): Promise<T> {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-device-id": deviceId },
    body: JSON.stringify({ pin }),
  });
  const payload = (await response.json().catch(() => null)) as SocketResult<T> | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || "No se pudo iniciar sesión.");
  }
  return payload.data as T;
}

/**
 * Garantiza que el `commandId` se genere ANTES del primer intento del cliente
 * (no en un reintento) y se preserve si el llamador ya lo envió. Así un replay
 * del mismo comando reutiliza el id y el servidor responde idempotente; una
 * reutilización con otro payload se rechaza con CONFLICT.
 */
function withCommandId(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { commandId: randomId() };
  }
  const record = payload as Record<string, unknown>;
  const current = record.commandId;
  if (typeof current === "string" && current.trim().length > 0) return payload;
  return { ...record, commandId: randomId() };
}

export function requestPos<T>(event: string, payload: unknown = {}): Promise<T> {
  const requestPayload = withCommandId(payload);
  return new Promise((resolve, reject) => {
    posSocket.emit(event, requestPayload, (result: SocketResult<T>) => {
      if (result.ok) resolve(result.data as T);
      else reject(new Error(result.error || "No fue posible completar la operación."));
    });
  });
}
