/**
 * Contratos de eventos del módulo Mesas (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const MesasEvents = {
  TablesUpdated: "tables:updated",
} as const;

export type TablesUpdatedAction = "create" | "update" | "deactivate" | "move";

export type TablesUpdatedPayload = EventEnvelope & {
  zoneId?: string;
  tableId: string;
  action: TablesUpdatedAction;
};

export type MesasEvent = {
  type: typeof MesasEvents.TablesUpdated;
  payload: TablesUpdatedPayload;
};

export type MesasEventListener = (event: MesasEvent) => void;

const globalListeners = new Set<MesasEventListener>();

/**
 * Suscribe el adaptador de Tiempo Real (Socket.io) a los eventos del módulo.
 * El servicio sigue sin conocer Socket.io; el composition root conecta ambos.
 */
export function subscribeMesasEvents(listener: MesasEventListener): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

/**
 * Emisor tipado del módulo. El servicio solo lo invoca; los consumidores se
 * conectan por listener (el outbox/gateway es de Tiempo Real, F2-08).
 */
export class MesasEventEmitter {
  constructor(private readonly listener?: MesasEventListener) {}

  private dispatch(event: MesasEvent): void {
    this.listener?.(event);
    for (const listener of Array.from(globalListeners)) listener(event);
  }

  tablesUpdated(payload: TablesUpdatedPayload): void {
    this.dispatch({ type: MesasEvents.TablesUpdated, payload });
  }
}
