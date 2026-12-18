/**
 * Tipos canónicos compartidos entre servidor y clientes (`docs/reglas.md` §0.1).
 *
 * Solo tipos y constantes puros: sin lógica de negocio con estado.
 */

export const ROLES = ["admin", "cashier", "waiter", "kitchen", "courier"] as const;
export type Role = (typeof ROLES)[number];

/** Estaciones de preparación (cocina/barra). */
export const STATIONS = ["kitchen", "bar"] as const;
export type Station = (typeof STATIONS)[number];

/** Estaciones de impresora y ruteo. */
export const PRINTER_STATIONS = ["kitchen", "bar", "cashier", "expo"] as const;
export type PrinterStation = (typeof PRINTER_STATIONS)[number];

export const BUSINESS_PROFILES = ["restaurante", "bar", "taqueria", "cafeteria"] as const;
export type BusinessProfile = (typeof BUSINESS_PROFILES)[number];

export const ORDER_STATUSES = ["pending", "preparing", "ready", "delivered", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_METHODS = ["cash", "card", "transfer", "mixed"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const ORDER_ORIGINS = ["direct", "table", "delivery", "pickup"] as const;
export type OrderOrigin = (typeof ORDER_ORIGINS)[number];
