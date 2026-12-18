/**
 * Sesión local (login PIN, token Bearer), socket incrementales y snapshot
 * filtrado por rol (`state:request` → `state:snapshot`).
 *
 * - sessionStorage guarda solo el token mínimo (RT-01); el empleado se
 *   recupera con `auth:resume` contra el socket autenticado.
 * - No existe broadcast de estado completo: la reconexión pide un snapshot
 *   puntual (`state:request` → `state:snapshot`) y luego escucha eventos
 *   incrementales desde el último `seq` conocido.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Employee } from "@shared/types";
import {
  connectPosSocket,
  disconnectPosSocket,
  loginWithPin,
  posSocket,
  requestPos,
  requestStateSnapshot,
} from "@/lib/posSocket";
import {
  POS_INCREMENTAL_EVENTS,
  applySnapshotEvent,
  eventSeq,
  requiresSnapshotRefresh,
  type PosRealtimeEvent,
  type PosRealtimeEventType,
} from "@/lib/posEvents";
import type { PosSnapshot } from "@/lib/posSnapshot";
import { trpc } from "@/lib/trpc";

const SESSION_STORAGE_KEY = "uastasi-local-session";

export type PosSessionEmployee = Pick<Employee, "id" | "name" | "role" | "active"> & {
  hourlyRateCents?: number;
};

export type PosSession = {
  token: string;
  employee: PosSessionEmployee;
};

export function readStoredToken(): string | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed.token === "string" && parsed.token.trim() ? parsed.token : null;
  } catch {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    return null;
  }
}

function storeToken(token: string): void {
  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token }));
}

function clearToken(): void {
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

export function usePosSession() {
  const [session, setSession] = useState<PosSession | null>(null);
  const [snapshot, setSnapshot] = useState<PosSnapshot | null>(null);
  const [connected, setConnected] = useState(posSocket.connected);
  const [sessionMessage, setSessionMessage] = useState("");
  const [kdsFallbackNotice, setKdsFallbackNotice] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const lastSeqRef = useRef(0);
  const snapshotTimerRef = useRef<number | null>(null);
  const utils = trpc.useUtils();

  const requestSnapshot = useCallback(() => {
    if (!posSocket.connected) return;
    void requestStateSnapshot(lastSeqRef.current).catch(() => undefined);
  }, []);

  const scheduleSnapshot = useCallback(() => {
    if (snapshotTimerRef.current !== null) window.clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null;
      requestSnapshot();
    }, 120);
  }, [requestSnapshot]);

  const clearLocalSession = useCallback((message?: string) => {
    clearToken();
    disconnectPosSocket();
    lastSeqRef.current = 0;
    setSession(null);
    setSnapshot(null);
    if (message) setSessionMessage(message);
  }, []);

  useEffect(() => {
    const onSnapshot = (payload: PosSnapshot) => {
      const seq = typeof payload?.seq === "number" ? payload.seq : lastSeqRef.current;
      lastSeqRef.current = Math.max(lastSeqRef.current, seq);
      setSnapshot(payload);
      // La base del snapshot refleja el estado al momento de reconectar.
      void utils.invalidate();
    };

    const onResume = async () => {
      const token = readStoredToken();
      if (!token) return;
      try {
        const active = await requestPos<PosSession>("auth:resume", { token });
        storeToken(active.token);
        setSession(active);
        setSessionMessage("");
      } catch {
        clearLocalSession("La sesión expiró. Ingresa tu PIN nuevamente.");
      }
    };

    const onConnect = () => {
      setConnected(true);
      void onResume().finally(requestSnapshot);
    };
    const onDisconnect = () => setConnected(false);
    const onConnectError = (error: Error) => {
      setConnected(false);
      if (error.message.includes("AUTH_FAILED") || error.message.includes("ORIGIN_NOT_ALLOWED")) {
        clearLocalSession("La sesión expiró. Ingresa tu PIN nuevamente.");
      }
    };
    const onExpired = (payload: { message?: string } | undefined) => {
      clearLocalSession(payload?.message || "La sesión expiró. Ingresa tu PIN nuevamente.");
    };

    const onIncremental = (type: PosRealtimeEventType) => (payload: Record<string, unknown>) => {
      const event: PosRealtimeEvent = { type, payload: payload ?? {} };
      const seq = eventSeq(payload);
      // Dedupe por seq: un replay/reintento con seq ya procesado no duplica efectos.
      if (seq !== null && seq <= lastSeqRef.current) return;
      if (seq !== null) lastSeqRef.current = seq;
      if (type === "kds:fallback_activated") {
        const station =
          typeof payload?.station === "string"
            ? payload.station
            : typeof payload?.station_id === "string"
              ? payload.station_id
              : "KDS";
        const label = station === "bar" ? "Barra" : station === "kitchen" ? "Cocina" : station;
        const message =
          payload?.fallbackStatus === "missing_printer"
            ? `KDS ${label} sin conexión y sin impresora configurada: la comanda quedó sin respaldo de papel.`
            : `KDS ${label} sin conexión: comanda enviada a la impresora de la estación.`;
        setKdsFallbackNotice({ id: seq ?? Date.now(), message });
      }
      setSnapshot(current => applySnapshotEvent(current, event));
      void utils.invalidate();
      if (requiresSnapshotRefresh(event)) scheduleSnapshot();
    };

    const listeners = POS_INCREMENTAL_EVENTS.map(type => {
      const listener = onIncremental(type);
      posSocket.on(type, listener);
      return [type, listener] as const;
    });

    posSocket.on("state:snapshot", onSnapshot);
    posSocket.on("connect", onConnect);
    posSocket.on("disconnect", onDisconnect);
    posSocket.on("connect_error", onConnectError);
    posSocket.on("auth:expired", onExpired);

    const initialToken = readStoredToken();
    if (initialToken) connectPosSocket(initialToken);

    return () => {
      if (snapshotTimerRef.current !== null) window.clearTimeout(snapshotTimerRef.current);
      posSocket.off("state:snapshot", onSnapshot);
      posSocket.off("connect", onConnect);
      posSocket.off("disconnect", onDisconnect);
      posSocket.off("connect_error", onConnectError);
      posSocket.off("auth:expired", onExpired);
      for (const [type, listener] of listeners) posSocket.off(type, listener);
    };
  }, [clearLocalSession, requestSnapshot, scheduleSnapshot, utils]);

  const login = useCallback(async (pin: string) => {
    const active = await loginWithPin<PosSession>(pin);
    storeToken(active.token);
    setSessionMessage("");
    setSession(active);
    connectPosSocket(active.token);
  }, []);

  const logout = useCallback(async () => {
    try {
      if (posSocket.connected) await requestPos("auth:logout");
    } catch {
      // La interfaz siempre debe poder cerrar una sesión local.
    }
    clearLocalSession();
  }, [clearLocalSession]);

  return {
    session,
    snapshot,
    connected,
    sessionMessage,
    kdsFallbackNotice,
    login,
    logout,
    refreshSnapshot: requestSnapshot,
  };
}
