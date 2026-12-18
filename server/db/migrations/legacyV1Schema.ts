/**
 * Validación Zod del blob legado `pos_state` v1 (`docs/esquema-v2.md` §3).
 *
 * Solo describe la forma observada del estado JSON; la conversión a tablas v2
 * vive en `v2MigrationMapping.ts`.
 */

import { z } from "zod";

const LegacyFeaturesSchema = z
  .object({
    tables: z.boolean().optional(),
    delivery: z.boolean().optional(),
    pickup: z.boolean().optional(),
    kitchenStation: z.boolean().optional(),
    barStation: z.boolean().optional(),
  })
  .default({});

const LegacySettingsSchema = z.object({
  businessName: z.string().min(1),
  taxRate: z.number().min(0).max(1),
  currency: z.string().default("$"),
  deliveryFee: z.number().min(0).default(0),
  profile: z
    .enum(["taqueria", "cafe", "restaurant", "bar", "restaurante", "cafeteria"])
    .default("restaurant"),
  features: LegacyFeaturesSchema,
  setupCompleted: z.boolean().default(false),
  ticketDisclaimer: z.string().default("Comprobante operativo no fiscal"),
  lanAddress: z.string().default(""),
});

const LegacyEmployeeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["admin", "cashier", "waiter", "kitchen", "courier"]),
  pinHash: z.string().min(1),
  active: z.boolean().default(true),
  hourlyRate: z.number().min(0).default(0),
});

const LegacyRecipeLineSchema = z.object({
  ingredientId: z.string().min(1),
  qty: z.number().positive(),
});

const LegacyProductSchema = z.object({
  id: z.string().min(1),
  sku: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(["sellable", "ingredient"]).default("sellable"),
  category: z.string().min(1),
  price: z.number().min(0),
  cost: z.number().min(0),
  stock: z.number().min(0),
  minStock: z.number().min(0),
  station: z.enum(["kitchen", "bar"]),
  active: z.boolean().default(true),
  emoji: z.string().default("🍽️"),
  recipe: z.array(LegacyRecipeLineSchema).default([]),
});

const LegacyTableSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  zone: z.string().min(1),
  capacity: z.number().positive(),
  openedAt: z.string().nullable().optional(),
});

const LegacyOrderItemSchema = z.object({
  productId: z.string().min(1),
  name: z.string().min(1),
  qty: z.number().int().positive(),
  price: z.number().min(0),
  cost: z.number().min(0),
  /** Presente en blobs nuevos con importes en centavos; v1 histórico no lo guarda. */
  taxRatePct: z.number().int().min(0).max(100).optional(),
  note: z.string().nullable().optional(),
});

const LegacyOrderSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  groupId: z.string().min(1).optional(),
  origin: z.enum(["direct", "table", "delivery", "pickup"]),
  station: z.enum(["kitchen", "bar"]),
  status: z.enum(["pending", "preparing", "ready", "delivered", "cancelled"]),
  tableId: z.string().nullable().optional(),
  tableName: z.string().nullable().optional(),
  deliveryId: z.string().nullable().optional(),
  customerName: z.string().default("Mostrador"),
  note: z.string().default(""),
  items: z.array(LegacyOrderItemSchema),
  createdAt: z.string().min(1),
  createdBy: z.string().default("Sistema"),
  paymentStatus: z.enum(["unpaid", "paid"]).default("unpaid"),
  paymentMethod: z.enum(["cash", "card", "transfer", "mixed"]).nullable().optional(),
  paidAt: z.string().nullable().optional(),
});

const LegacyDeliverySchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  type: z.enum(["delivery", "pickup"]),
  customerName: z.string().min(1),
  phone: z.string().default("Sin teléfono"),
  address: z.string().default("Retiro en local"),
  status: z.enum(["received", "preparing", "ready", "on_route", "delivered", "cancelled"]),
  courierId: z.string().nullable().optional(),
  createdAt: z.string().min(1),
  fee: z.number().min(0).default(0),
  paymentStatus: z.enum(["unpaid", "paid"]).default("unpaid"),
  paymentMethod: z.enum(["cash", "card", "transfer", "mixed"]).nullable().optional(),
});

const LegacyPaymentAllocationSchema = z.object({
  method: z.enum(["cash", "card", "transfer"]),
  amount: z.number().min(0),
  label: z.string().nullable().optional(),
});

const LegacySaleSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  orderIds: z.array(z.string()).default([]),
  total: z.number().min(0),
  subtotal: z.number().min(0),
  tax: z.number().min(0),
  cost: z.number().min(0),
  paymentMethod: z.enum(["cash", "card", "transfer", "mixed"]),
  payments: z.array(LegacyPaymentAllocationSchema).default([]),
  createdAt: z.string().min(1),
  employeeId: z.string().min(1),
});

const LegacyShiftSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  openedBy: z.string().min(1),
  openedAt: z.string().min(1),
  openingFloat: z.number().min(0),
  status: z.enum(["open", "closed"]),
  closedAt: z.string().nullable().optional(),
  countedCash: z.number().nullable().optional(),
  difference: z.number().nullable().optional(),
});

const LegacyCashMovementSchema = z.object({
  id: z.string().min(1),
  shiftId: z.string().min(1),
  type: z.enum(["in", "out"]),
  amount: z.number().positive(),
  reason: z.string().min(1),
  createdAt: z.string().min(1),
  employeeId: z.string().min(1),
});

const LegacyInventoryMovementSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  productName: z.string().min(1),
  type: z.enum(["in", "out", "sale", "adjustment"]),
  qty: z.number(),
  reason: z.string().min(1),
  createdAt: z.string().min(1),
  employeeId: z.string().min(1),
  resultingStock: z.number(),
});

const LegacyAttendanceSchema = z.object({
  id: z.string().min(1),
  employeeId: z.string().min(1),
  employeeName: z.string().min(1),
  checkIn: z.string().min(1),
  checkOut: z.string().nullable().optional(),
});

const LegacyAuditEntrySchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  actor: z.string().min(1),
  event: z.string().min(1),
  detail: z.string().default(""),
});

const LegacyCountersSchema = z
  .object({
    order: z.number().int().nonnegative().default(0),
    delivery: z.number().int().nonnegative().default(0),
    sale: z.number().int().nonnegative().default(0),
    shift: z.number().int().nonnegative().default(0),
  })
  .default({ order: 0, delivery: 0, sale: 0, shift: 0 });

export const LegacyStateSchema = z.object({
  settings: LegacySettingsSchema,
  employees: z.array(LegacyEmployeeSchema).min(1),
  products: z.array(LegacyProductSchema),
  tables: z.array(LegacyTableSchema).default([]),
  orders: z.array(LegacyOrderSchema).default([]),
  deliveries: z.array(LegacyDeliverySchema).default([]),
  sales: z.array(LegacySaleSchema).default([]),
  shifts: z.array(LegacyShiftSchema).default([]),
  cashMovements: z.array(LegacyCashMovementSchema).default([]),
  inventoryMovements: z.array(LegacyInventoryMovementSchema).default([]),
  attendance: z.array(LegacyAttendanceSchema).default([]),
  audit: z.array(LegacyAuditEntrySchema).default([]),
  counters: LegacyCountersSchema,
});

export type LegacyState = z.infer<typeof LegacyStateSchema>;
export type LegacySettings = z.infer<typeof LegacySettingsSchema>;
export type LegacyProduct = z.infer<typeof LegacyProductSchema>;
export type LegacyOrder = z.infer<typeof LegacyOrderSchema>;
export type LegacySale = z.infer<typeof LegacySaleSchema>;
export type LegacyShift = z.infer<typeof LegacyShiftSchema>;
export type LegacyEmployee = z.infer<typeof LegacyEmployeeSchema>;
