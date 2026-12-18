/**
 * Contratos de eventos del módulo Personal (API pública, RT-12).
 *
 * Nombres y payloads canónicos: docs/reglas.md §8, docs/esquema-v2.md §4.3 y
 * docs/eventos.md. No conoce Socket.io: el gateway de Tiempo Real conecta los
 * listeners.
 */

import type { EventEnvelope } from "../../../shared/types";

export const PersonalEvents = {
  EmployeesUpdated: "employees:updated",
} as const;

export type EmployeesUpdatedAction = "create" | "update" | "deactivate";

export type EmployeesUpdatedPayload = EventEnvelope & {
  employeeId: string;
  action: EmployeesUpdatedAction;
};

export type PersonalEvent = {
  type: typeof PersonalEvents.EmployeesUpdated;
  payload: EmployeesUpdatedPayload;
};
