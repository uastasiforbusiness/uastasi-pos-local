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

// ---------------------------------------------------------------------------
// Tipos de dominio (F2)
//
// Reflejan `docs/esquema-v2.md` §1 en camelCase. El dinero siempre va en
// centavos enteros (`*Cents`, RN-DAT-01); los repos traducen snake_case ⇄
// camelCase y la UI formatea solo al presentar.
// ---------------------------------------------------------------------------

export const PAYMENT_STATUSES = ["unpaid", "paid"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DELIVERY_STATUSES = [
  "received",
  "preparing",
  "ready",
  "on_route",
  "delivered",
  "cancelled",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_TYPES = ["delivery", "pickup"] as const;
export type DeliveryType = (typeof DELIVERY_TYPES)[number];

/** Estado de mesa derivado de Comandas (`v_table_status`); nunca se persiste. */
export const TABLE_STATUSES = ["free", "occupied"] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const SHIFT_STATUSES = ["open", "closed"] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

export const CASH_MOVEMENT_TYPES = ["in", "out"] as const;
export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];

export const INVENTORY_MOVEMENT_TYPES = ["in", "out", "sale", "adjustment"] as const;
export type InventoryMovementType = (typeof INVENTORY_MOVEMENT_TYPES)[number];

export const PRINT_JOB_STATUSES = [
  "queued",
  "printing",
  "done",
  "failed",
  "retry",
  "dead_letter",
] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const PRINT_DOCUMENT_TYPES = [
  "order_delta",
  "void_ticket",
  "expo_ticket",
  "sale_ticket",
  "delivery_ticket",
  "test_print",
] as const;
export type PrintDocumentType = (typeof PRINT_DOCUMENT_TYPES)[number];

/**
 * Sobre obligatorio de todo evento server→client (`docs/reglas.md` §8):
 * identidad del evento, comando que lo originó, estación, actor, hora del
 * servidor y secuencia global para el watermark del KDS.
 */
export type EventEnvelope = {
  eventId: string;
  commandId: string | null;
  deviceId: string;
  actor: string;
  timestamp: string;
  seq: number;
};

/**
 * Aportación de un pago dividido (RN-PAG-02). `mixed` no es una aportación:
 * describe el total y siempre se desglosa en estos métodos.
 */
export type PaymentAllocation = {
  method: Exclude<PaymentMethod, "mixed">;
  amountCents: number;
  label?: string;
};

export type Product = {
  id: string;
  sku: string;
  name: string;
  categoryId: string;
  /** Se vende en el POS. */
  sellable: boolean;
  /** Es insumo de recetas. */
  ingredient: boolean;
  trackStock: boolean;
  stationOverride: Station | null;
  priceCents: number;
  costCents: number;
  minStock: number;
  emoji: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

/**
 * Proyección de existencias. La verdad vive en el ledger de Inventario
 * (`inventory_movements`), nunca dentro de `Product` (RN-DAT-03).
 */
export type ProductStock = {
  productId: string;
  stock: number;
};

export type OrderItem = {
  id: string;
  orderId: string;
  productId: string;
  categoryId: string;
  /** Snapshot del nombre al confirmar la comanda. */
  name: string;
  qty: number;
  /** Precio, costo e IVA congelados por línea (RN-DAT-02). */
  unitPriceCents: number;
  unitCostCents: number;
  taxRatePct: number;
  station: Station;
  note: string | null;
  createdAt: string;
};

export type Order = {
  id: string;
  code: string;
  groupId: string;
  origin: OrderOrigin;
  station: Station;
  status: OrderStatus;
  /** Marca de agua del KDS (RN-KDS-06). */
  statusSeq: number;
  tableId: string | null;
  tableName: string | null;
  deliveryId: string | null;
  customerName: string;
  note: string;
  cancelReason: string | null;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  saleId: string | null;
  paidAt: string | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  items: OrderItem[];
};

export type Sale = {
  id: string;
  code: string;
  shiftId: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  costCents: number;
  serviceFeeCents: number;
  paymentMethod: PaymentMethod;
  /** Efectivo que cubre la venta (suma de aportaciones en efectivo), en centavos. */
  cashAssignedCents: number | null;
  /** Efectivo que el cliente entrega físicamente, en centavos (RN-PAG-07). */
  cashTenderedCents: number | null;
  /** Vuelto = entregado − asignado (≥ 0), en centavos. */
  changeCents: number;
  employeeId: string;
  createdAt: string;
  /** Órdenes liquidadas por esta venta (`orders.sale_id`). */
  orderIds: string[];
  payments: PaymentAllocation[];
};

export type Shift = {
  id: string;
  code: string;
  openedBy: string;
  openedAt: string;
  openingFloatCents: number;
  status: ShiftStatus;
  closedAt: string | null;
  countedCashCents: number | null;
  expectedCashCents: number | null;
  differenceCents: number | null;
};

/**
 * Empleado sin credenciales: `pin_hash` nunca sale del servidor
 * (RN-PER-03, RN-AUD-06).
 */
export type Employee = {
  id: string;
  name: string;
  role: Role;
  active: boolean;
  rateCentsPerHour: number;
  hireDate: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Table = {
  id: string;
  zoneId: string;
  number: string;
  name: string | null;
  capacity: number;
  positionX: number;
  positionY: number;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
  /** Proyección de solo lectura (`v_table_status`), no columna. */
  status?: TableStatus;
};

export type Delivery = {
  id: string;
  code: string;
  type: DeliveryType;
  customerName: string;
  phone: string;
  address: string;
  zoneId: string | null;
  status: DeliveryStatus;
  courierId: string | null;
  feeCents: number;
  promisedAt: string | null;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  createdAt: string;
  updatedAt: string;
};

export type CashMovement = {
  id: string;
  shiftId: string;
  type: CashMovementType;
  amountCents: number;
  reason: string;
  employeeId: string;
  createdAt: string;
};

export type AuditEntry = {
  id: string;
  createdAt: string;
  actorId: string;
  actorName: string;
  module: string;
  entity: string;
  entityId: string | null;
  action: string;
  detail: string | null;
  /** JSON ya redactado antes de persistir (RN-AUD-06). */
  previousValue: string | null;
  newValue: string | null;
  reason: string | null;
  commandId: string | null;
  deviceId: string | null;
  ip: string | null;
};

export type PrintJob = {
  id: string;
  printerId: string;
  documentType: PrintDocumentType;
  documentId: string;
  status: PrintJobStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  commandId: string;
  createdAt: string;
  updatedAt: string;
};

export type BackupMeta = {
  /** Nombre del archivo `.db`; actúa como identificador estable. */
  fileId: string;
  sizeBytes: number;
  createdAt: string;
  /** Duración de la creación, cuando el servicio la reporta. */
  durationMs?: number;
  /** Verificación de integridad posterior a la copia. */
  verified?: boolean;
};

/**
 * Sesión autenticada tal como la recibe el cliente. El servidor persiste solo
 * el hash del token (`sessions.token_hash`); el token en claro nunca se guarda
 * ni se escribe en auditoría.
 */
export type Session = {
  token: string;
  employee: Employee;
  idleMinutes: number;
  expiresAt: string;
};

/** Watermark persistido por pantalla KDS (`kds_acks`, RN-KDS-06). */
export type KdsAck = {
  screenId: string;
  lastSeq: number;
  updatedAt: string;
};
