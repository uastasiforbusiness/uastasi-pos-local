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
