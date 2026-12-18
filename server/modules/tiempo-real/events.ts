/**
 * Contratos de eventos del módulo Tiempo Real (API pública, RT-12).
 *
 * No conoce Socket.io: el gateway de Tiempo Real conecta los listeners.
 * Declara el sobre de eventos incrementales (`type`, `seq`, `payload`,
 * `role_visible`) y los eventos de sistema `state:request` / `state:snapshot`
 * (`docs/reglas.md` §8, `docs/esquema-v2.md` §4.3).
 */

import type { Role } from "../../../shared/types";

export const TiempoRealEvents = {
  StateRequest: "state:request",
  StateSnapshot: "state:snapshot",
} as const;

export type StateRequestPayload = {
  /** Último `seq` conocido por la pantalla; si falta, el cliente pide estado completo. */
  lastSeq?: number;
};

export type StateSnapshotPayload = {
  generatedAt: string;
  seq: number;
  [key: string]: unknown;
};

/**
 * Evento incremental listo para despachar: nombre canónico, secuencia global
 * monotónica, payload canónico y roles a los que puede entregarse.
 */
export type RealtimeEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> = {
  type: string;
  seq: number;
  payload: TPayload;
  role_visible: readonly Role[];
};

export type RealtimeEventListener = (event: RealtimeEvent) => void;
