import { io } from "socket.io-client";
import { newCommandId } from "./commandId";

export type SocketResult<T> = { ok: boolean; data?: T; error?: string; code?: string };

const deviceId = newCommandId();

/** Identidad estable de esta pantalla para el watermark KDS (`kds_acks`). */
export const posClientId = deviceId;

// Sin conexión automática: Socket.io exige token de sesión en el handshake.
export const posSocket = io({
  autoConnect: false,
  transports: ["websocket", "polling"],
});

/** Conecta (o reconecta) el socket enviando el token de sesión en `auth`. */
export function connectPosSocket(token: string): void {
  posSocket.auth = { token, deviceId, screenId: deviceId };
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
    return { commandId: newCommandId() };
  }
  const record = payload as Record<string, unknown>;
  const current = record.commandId;
  if (typeof current === "string" && current.trim().length > 0) return payload;
  return { ...record, commandId: newCommandId() };
}

/**
 * Pide el snapshot filtrado por rol (`state:request` → `state:snapshot`).
 * El snapshot llega por evento `state:snapshot` solo a este socket; el ack
 * confirma que el servidor atendió la solicitud.
 */
export function requestStateSnapshot(lastSeq = 0): Promise<void> {
  return requestPos<void>("state:request", { lastSeq, screenId: deviceId });
}

/** Confirma hasta `lastSeq` procesado por esta pantalla KDS (`kds:ack`). */
export function acknowledgeKds(lastSeq: number): Promise<{ ackedSeq: number }> {
  return requestPos<{ ackedSeq: number }>("kds:ack", { screenId: deviceId, lastSeq });
}

/** Heartbeat explícito de la pantalla KDS (`kds:heartbeat`, F3-03). */
export function sendKdsHeartbeat(): Promise<{ at: string; thresholdSeconds: number }> {
  return requestPos<{ at: string; thresholdSeconds: number }>("kds:heartbeat", {
    screenId: deviceId,
  });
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
