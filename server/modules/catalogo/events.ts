/**
 * Contratos de eventos del módulo Catálogo (API pública, RT-12).
 *
 * No conoce Socket.io: el gateway de Tiempo Real conecta los listeners.
 */

export const CatalogoEvents = {} as const;

/**
 * Catálogo no publica eventos en docs/reglas.md §8: Comandas e Impresión leen
 * precios, estaciones y ruteo por `service.ts`. Si se agrega un evento, primero
 * se actualizan §8 y docs/esquema-v2.md §4.
 */
export type CatalogoEventName = keyof typeof CatalogoEvents;
export type CatalogoEvent = never;
