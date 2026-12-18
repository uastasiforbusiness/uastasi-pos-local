/**
 * Contratos de eventos del módulo Acceso y Sesiones (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

export const AccesoEvents = {
  AuthExpired: "auth:expired",
} as const;

export type AuthExpiredReason = "idle" | "logout" | "backup_restore";

/**
 * `auth:expired` se envía a la estación afectada (o a todas tras restaurar un
 * respaldo) y no lleva sobre `EventEnvelope`.
 */
export type AuthExpiredPayload = {
  reason: AuthExpiredReason;
  message?: string;
  /** Empleado afectado (el gateway lo usa para dirigir el aviso a sus sockets). */
  employeeId?: string;
};

export type AccesoEvent = {
  type: typeof AccesoEvents.AuthExpired;
  payload: AuthExpiredPayload;
};

export type AccesoEventListener = (event: AccesoEvent) => void;

/** Emisor tipado del módulo; el servicio no conoce a los consumidores. */
export class AccesoEventEmitter {
  constructor(private readonly listener?: AccesoEventListener) {}

  authExpired(payload: AuthExpiredPayload): void {
    this.listener?.({ type: AccesoEvents.AuthExpired, payload });
  }
}
