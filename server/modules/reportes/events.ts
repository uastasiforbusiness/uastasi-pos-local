/**
 * Contratos de eventos del módulo Reportes (API pública, RT-12).
 *
 * No conoce Socket.io: el gateway de Tiempo Real conecta los listeners.
 */

export const ReportesEvents = {} as const;

/**
 * Reportes es solo lectura (RT-16): no muta datos ni publica eventos. Sus
 * consumidores piden proyecciones por `service.ts`.
 */
export type ReportesEventName = keyof typeof ReportesEvents;
export type ReportesEvent = never;
