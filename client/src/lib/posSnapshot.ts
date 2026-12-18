/**
 * Adaptadores de presentación para `state:snapshot` (F2-08).
 *
 * El snapshot del servidor conserva la forma del store legado durante la
 * transición v1→v2. Aquí se normaliza a tipos canónicos de `shared/types.ts` y
 * centavos enteros para que las vistas no conozcan campos legacy ni hagan
 * conversiones de dinero sueltas (RT-13).
 */

import { toCents, roundHalfUp } from "@shared/money";
import {
  ROLES,
  STATIONS,
  type Delivery,
  type DeliveryStatus,
  type Employee,
  type InventoryMovementType,
  type Order,
  type OrderItem,
  type OrderOrigin,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type Role,
  type Station,
} from "@shared/types";

export type SnapshotFeatureFlags = {
  tables: boolean;
  delivery: boolean;
  pickup: boolean;
  kitchenStation: boolean;
  barStation: boolean;
};

export type SnapshotSettings = {
  businessName: string;
  /** Fracción decimal legacy (0.16 = 16 %). */
  taxRate: number;
  currency: string;
  deliveryFee: number;
  features: SnapshotFeatureFlags;
  setupCompleted: boolean;
  ticketDisclaimer: string;
  lanAddress: string;
};

export const DEFAULT_SNAPSHOT_SETTINGS: SnapshotSettings = {
  businessName: "Uastasi POS Local",
  taxRate: 0.16,
  currency: "MXN",
  deliveryFee: 0,
  features: {
    tables: true,
    delivery: true,
    pickup: true,
    kitchenStation: true,
    barStation: true,
  },
  setupCompleted: true,
  ticketDisclaimer: "Comprobante operativo no fiscal",
  lanAddress: "",
};

export type SnapshotProduct = {
  id: string;
  sku?: string;
  name: string;
  type?: "sellable" | "ingredient";
  category?: string;
  categoryId?: string;
  price?: number;
  priceCents?: number;
  cost?: number;
  costCents?: number;
  stock?: number;
  minStock?: number;
  station?: string;
  stationOverride?: string | null;
  active?: boolean;
  emoji?: string;
  sellable?: boolean;
  ingredient?: boolean;
  trackStock?: boolean;
};

export type PosProductView = {
  id: string;
  sku: string;
  name: string;
  category: string;
  categoryId: string | null;
  priceCents: number;
  costCents: number;
  stock: number;
  minStock: number;
  station: Station;
  active: boolean;
  sellable: boolean;
  ingredient: boolean;
  trackStock: boolean;
  emoji: string;
};

export type SnapshotOrderItem = {
  productId: string;
  name: string;
  qty: number;
  price?: number;
  priceCents?: number;
  cost?: number;
  costCents?: number;
  note?: string;
};

export type SnapshotOrder = {
  id: string;
  code: string;
  groupId?: string;
  origin?: OrderOrigin;
  station?: string;
  status?: OrderStatus;
  statusSeq?: number;
  tableId?: string | null;
  tableName?: string | null;
  deliveryId?: string | null;
  customerName?: string;
  note?: string;
  cancelReason?: string | null;
  paymentStatus?: PaymentStatus;
  paymentMethod?: PaymentMethod | null;
  saleId?: string | null;
  paidAt?: string | null;
  createdAt: string;
  createdBy?: string;
  updatedAt?: string;
  items?: SnapshotOrderItem[];
};

export type SnapshotDelivery = {
  id: string;
  code: string;
  type?: "delivery" | "pickup";
  customerName: string;
  phone?: string;
  address?: string;
  zoneId?: string | null;
  status: DeliveryStatus;
  courierId?: string | null;
  fee?: number;
  feeCents?: number;
  promisedAt?: string | null;
  paymentStatus?: PaymentStatus;
  paymentMethod?: PaymentMethod | null;
  createdAt: string;
  updatedAt?: string;
};

export type SnapshotEmployee = {
  id: string;
  name: string;
  role: Role;
  active?: boolean;
};

export type SnapshotInventoryMovement = {
  id: string;
  productId: string;
  productName: string;
  type?: string;
  qty: number;
  reason: string;
  resultingStock: number;
  createdAt: string;
};

export type PosSnapshot = {
  settings?: Partial<SnapshotSettings> & { features?: Partial<SnapshotFeatureFlags> };
  products?: SnapshotProduct[];
  orders?: SnapshotOrder[];
  deliveries?: SnapshotDelivery[];
  employees?: SnapshotEmployee[];
  inventoryMovements?: SnapshotInventoryMovement[];
  generatedAt?: string;
  seq?: number;
};

export type EmployeeLite = Pick<Employee, "id" | "name" | "role" | "active">;

export type InventoryMovementView = {
  id: string;
  productId: string;
  productName: string;
  type: InventoryMovementType;
  qty: number;
  reason: string;
  resultingStock: number;
  createdAt: string;
};

function safeToCents(value: unknown): number {
  const pesos = Number(value ?? 0);
  return Number.isFinite(pesos) ? toCents(pesos) : 0;
}

function normalizeStation(value: unknown): Station {
  return value === "bar" ? "bar" : "kitchen";
}

function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && ["pending", "preparing", "ready", "delivered", "cancelled"].includes(value);
}

function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return (
    typeof value === "string" &&
    ["received", "preparing", "ready", "on_route", "delivered", "cancelled"].includes(value)
  );
}

function isPaymentStatus(value: unknown): value is PaymentStatus {
  return value === "unpaid" || value === "paid";
}

function isPaymentMethod(value: unknown): value is PaymentMethod {
  return value === "cash" || value === "card" || value === "transfer" || value === "mixed";
}

function isOrderOrigin(value: unknown): value is OrderOrigin {
  return value === "direct" || value === "table" || value === "delivery" || value === "pickup";
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

function isInventoryMovementType(value: unknown): value is InventoryMovementType {
  return value === "in" || value === "out" || value === "sale" || value === "adjustment";
}

function isStation(value: unknown): value is Station {
  return typeof value === "string" && (STATIONS as readonly string[]).includes(value);
}

export function snapshotSettings(snapshot: PosSnapshot | null): SnapshotSettings {
  const raw = snapshot?.settings ?? {};
  const features = raw.features ?? {};
  return {
    ...DEFAULT_SNAPSHOT_SETTINGS,
    ...raw,
    businessName: typeof raw.businessName === "string" ? raw.businessName : DEFAULT_SNAPSHOT_SETTINGS.businessName,
    taxRate: typeof raw.taxRate === "number" ? raw.taxRate : DEFAULT_SNAPSHOT_SETTINGS.taxRate,
    currency: typeof raw.currency === "string" ? raw.currency : DEFAULT_SNAPSHOT_SETTINGS.currency,
    deliveryFee: typeof raw.deliveryFee === "number" ? raw.deliveryFee : DEFAULT_SNAPSHOT_SETTINGS.deliveryFee,
    features: { ...DEFAULT_SNAPSHOT_SETTINGS.features, ...features },
    setupCompleted: typeof raw.setupCompleted === "boolean" ? raw.setupCompleted : true,
    ticketDisclaimer: typeof raw.ticketDisclaimer === "string" ? raw.ticketDisclaimer : "",
    lanAddress: typeof raw.lanAddress === "string" ? raw.lanAddress : "",
  };
}

/** Tasa de IVA en puntos porcentuales para cálculos de presentación. */
export function snapshotTaxRatePct(snapshot: PosSnapshot | null): number {
  const rate = snapshotSettings(snapshot).taxRate;
  if (!Number.isFinite(rate)) return 16;
  return roundHalfUp(rate <= 1 ? rate * 100 : rate);
}

export function snapshotDeliveryFeeCents(snapshot: PosSnapshot | null): number {
  return safeToCents(snapshotSettings(snapshot).deliveryFee);
}

export function snapshotProducts(snapshot: PosSnapshot | null): PosProductView[] {
  return (snapshot?.products ?? []).map(source => {
    const sellable = typeof source.sellable === "boolean" ? source.sellable : source.type !== "ingredient";
    const ingredient = typeof source.ingredient === "boolean" ? source.ingredient : source.type === "ingredient";
    const station = isStation(source.stationOverride)
      ? source.stationOverride
      : normalizeStation(source.station);
    return {
      id: source.id,
      sku: source.sku ?? "",
      name: source.name,
      category: source.category ?? "Sin categoría",
      categoryId: typeof source.categoryId === "string" ? source.categoryId : null,
      priceCents:
        typeof source.priceCents === "number" && Number.isSafeInteger(source.priceCents)
          ? source.priceCents
          : safeToCents(source.price),
      costCents:
        typeof source.costCents === "number" && Number.isSafeInteger(source.costCents)
          ? source.costCents
          : safeToCents(source.cost),
      stock: Number.isFinite(Number(source.stock)) ? Number(source.stock) : 0,
      minStock: Number.isFinite(Number(source.minStock)) ? Number(source.minStock) : 0,
      station,
      active: source.active !== false,
      sellable,
      ingredient,
      trackStock: source.trackStock !== false,
      emoji: source.emoji ?? "🍽️",
    };
  });
}

export function sellableProducts(snapshot: PosSnapshot | null): PosProductView[] {
  return snapshotProducts(snapshot).filter(
    product => product.active && product.sellable && (!product.trackStock || product.stock > 0),
  );
}

export function ordersFromSnapshot(snapshot: PosSnapshot | null): Order[] {
  const taxRatePct = snapshotTaxRatePct(snapshot);
  return (snapshot?.orders ?? []).map(source => {
    const items: OrderItem[] = (source.items ?? []).map((item, index) => {
      const unitPriceCents =
        typeof item.priceCents === "number" && Number.isSafeInteger(item.priceCents)
          ? item.priceCents
          : safeToCents(item.price);
      const unitCostCents =
        typeof item.costCents === "number" && Number.isSafeInteger(item.costCents)
          ? item.costCents
          : safeToCents(item.cost);
      return {
        id: `${source.id}-item-${index}`,
        orderId: source.id,
        productId: item.productId,
        categoryId: "",
        name: item.name,
        qty: Number(item.qty) || 0,
        unitPriceCents,
        unitCostCents,
        taxRatePct,
        station: normalizeStation(source.station),
        note: item.note ?? null,
        createdAt: source.createdAt,
      };
    });
    const origin = isOrderOrigin(source.origin) ? source.origin : "direct";
    const status = isOrderStatus(source.status) ? source.status : "pending";
    const paymentStatus = isPaymentStatus(source.paymentStatus) ? source.paymentStatus : "unpaid";
    return {
      id: source.id,
      code: source.code,
      groupId: source.groupId ?? source.id,
      origin,
      station: normalizeStation(source.station),
      status,
      statusSeq: typeof source.statusSeq === "number" ? source.statusSeq : 0,
      tableId: source.tableId ?? null,
      tableName: source.tableName ?? null,
      deliveryId: source.deliveryId ?? null,
      customerName: source.customerName ?? "Mostrador",
      note: source.note ?? "",
      cancelReason: source.cancelReason ?? null,
      paymentStatus,
      paymentMethod: isPaymentMethod(source.paymentMethod) ? source.paymentMethod : null,
      saleId: source.saleId ?? null,
      paidAt: source.paidAt ?? null,
      createdAt: source.createdAt,
      createdBy: source.createdBy ?? "",
      updatedAt: source.updatedAt ?? source.createdAt,
      items,
    };
  });
}

export function deliveriesFromSnapshot(snapshot: PosSnapshot | null): Delivery[] {
  return (snapshot?.deliveries ?? []).map(source => ({
    id: source.id,
    code: source.code,
    type: source.type === "pickup" ? "pickup" : "delivery",
    customerName: source.customerName,
    phone: source.phone ?? "Sin teléfono",
    address: source.address ?? "Retiro en local",
    zoneId: source.zoneId ?? null,
    status: isDeliveryStatus(source.status) ? source.status : "received",
    courierId: source.courierId ?? null,
    feeCents:
      typeof source.feeCents === "number" && Number.isSafeInteger(source.feeCents)
        ? source.feeCents
        : safeToCents(source.fee),
    promisedAt: source.promisedAt ?? null,
    paymentStatus: isPaymentStatus(source.paymentStatus) ? source.paymentStatus : "unpaid",
    paymentMethod: isPaymentMethod(source.paymentMethod) ? source.paymentMethod : null,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt ?? source.createdAt,
  }));
}

export function employeesFromSnapshot(snapshot: PosSnapshot | null): EmployeeLite[] {
  return (snapshot?.employees ?? [])
    .filter(employee => isRole(employee.role))
    .map(employee => ({
      id: employee.id,
      name: employee.name,
      role: employee.role,
      active: employee.active !== false,
    }));
}

export function inventoryMovementsFromSnapshot(snapshot: PosSnapshot | null): InventoryMovementView[] {
  return (snapshot?.inventoryMovements ?? []).map(source => ({
    id: source.id,
    productId: source.productId,
    productName: source.productName,
    type: isInventoryMovementType(source.type) ? source.type : "adjustment",
    qty: Number(source.qty) || 0,
    reason: source.reason,
    resultingStock: Number(source.resultingStock) || 0,
    createdAt: source.createdAt,
  }));
}
