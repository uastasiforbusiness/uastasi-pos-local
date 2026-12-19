import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { assertIntegerCents, formatMoney, percentOfCents, roundHalfUp, sumCents, toCents } from "../../shared/money";
import {
  openSharedDatabase,
  releaseSharedDatabase,
  type PosDbClient,
  type PosTransaction,
} from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { migrateV1ToV2 } from "../db/migrations/v2Migration";
import { disposePrintRuntime } from "../trpc/printRuntime";
import {
  ConfiguracionError,
  DEFAULT_ACTIVE_PROFILE,
  getActiveProfile,
  getSetting,
  initializeConfiguration,
  resolvePrinterRoute,
  resolveProfileFeatureFlags,
} from "../modules/configuracion/service";
import {
  closeEmployeeSessionsAndAttendance,
  createSessionForEmployee,
  invalidateAllSessions,
  logout as logoutSession,
  resume as resumeSession,
} from "../modules/acceso/service";
import { mirrorLegacyEmployee } from "../modules/personal/service";
import { initializePaymentMethods } from "../modules/ventas/service";
import { PrintEvents, type PrintEvent } from "../modules/impresion/events";
import { PrintJobsRepo } from "../modules/impresion/repo";
import { createPrintService, createSqlitePrinterRegistry, type EnqueueJobInput, type PrintService } from "../modules/impresion/service";
import { render, type ExpoTicketData } from "../modules/impresion/templates";
import { createPostCloseBackup, createPreCloseBackup } from "../modules/respaldos/service";
import type { DocumentType, PrintDoc, PrinterStation } from "../modules/impresion/types";

export type Role = "admin" | "cashier" | "waiter" | "kitchen" | "courier";
export type Station = "kitchen" | "bar";
export type OrderStatus = "pending" | "preparing" | "ready" | "delivered" | "cancelled";
export type PaymentMethod = "cash" | "card" | "transfer" | "mixed";
/** Captura de pago en la frontera: acepta centavos o pesos legacy; el dominio guarda centavos. */
export type PaymentInput = { method: Exclude<PaymentMethod, "mixed">; amount?: number; amountCents?: number; label?: string };
export type PaymentAllocation = { method: Exclude<PaymentMethod, "mixed">; amountCents: number; label?: string };
export type BusinessProfile = "taqueria" | "cafe" | "restaurant" | "bar";
export type BusinessFeatures = { tables: boolean; delivery: boolean; pickup: boolean; kitchenStation: boolean; barStation: boolean };
export type BusinessSettings = { businessName: string; taxRate: number; currency: string; deliveryFeeCents: number; profile: BusinessProfile; features: BusinessFeatures; setupCompleted: boolean; ticketDisclaimer: string; lanAddress: string };

export type Employee = {
  id: string;
  name: string;
  role: Role;
  pinHash: string;
  active: boolean;
  hourlyRateCents: number;
};

export type Product = {
  id: string;
  sku: string;
  name: string;
  type: "sellable" | "ingredient";
  category: string;
  priceCents: number;
  costCents: number;
  stock: number;
  minStock: number;
  station: Station;
  active: boolean;
  emoji: string;
  recipe: Array<{ ingredientId: string; qty: number }>;
};

/** Captura de producto en la frontera: acepta centavos o pesos legacy. */
export type SaveProductInput = Partial<Omit<Product, "priceCents" | "costCents">> & {
  id?: string;
  price?: number;
  cost?: number;
  priceCents?: number;
  costCents?: number;
};

export type RestaurantTable = {
  id: string;
  name: string;
  zone: "Salón" | "Terraza" | "Barra" | "Bar";
  capacity: number;
  openedAt: string | null;
};

export type OrderItem = {
  productId: string;
  name: string;
  qty: number;
  priceCents: number;
  costCents: number;
  /** Tasa de IVA congelada al crear la comanda (RN-DAT-02). */
  taxRatePct: number;
  note?: string;
};

export type Order = {
  id: string;
  code: string;
  groupId: string;
  origin: "direct" | "table" | "delivery" | "pickup";
  station: Station;
  status: OrderStatus;
  /** Secuencia de cambios de estado de esta comanda (F2-05/F3-02). */
  statusSeq: number;
  tableId: string | null;
  tableName: string | null;
  deliveryId: string | null;
  customerName: string;
  note: string;
  items: OrderItem[];
  createdAt: string;
  createdBy: string;
  paymentStatus: "unpaid" | "paid";
  paymentMethod: PaymentMethod | null;
  paidAt: string | null;
};

export type Delivery = {
  id: string;
  code: string;
  type: "delivery" | "pickup";
  customerName: string;
  phone: string;
  address: string;
  status: "received" | "preparing" | "ready" | "on_route" | "delivered" | "cancelled";
  courierId: string | null;
  createdAt: string;
  feeCents: number;
  paymentStatus: "unpaid" | "paid";
  paymentMethod: PaymentMethod | null;
};

export type Sale = {
  id: string;
  code: string;
  orderIds: string[];
  totalCents: number;
  subtotalCents: number;
  taxCents: number;
  costCents: number;
  paymentMethod: PaymentMethod;
  payments: PaymentAllocation[];
  /** Efectivo que cubre la venta (RN-PAG-07), en centavos. */
  cashAssignedCents: number;
  /** Efectivo que entrega físicamente el cliente, en centavos. */
  cashTenderedCents: number;
  createdAt: string;
  employeeId: string;
};

export type Shift = {
  id: string;
  code: string;
  openedBy: string;
  openedAt: string;
  openingFloatCents: number;
  status: "open" | "closed";
  closedAt: string | null;
  countedCashCents: number | null;
  differenceCents: number | null;
};

export type CashMovement = {
  id: string;
  shiftId: string;
  type: "in" | "out";
  amountCents: number;
  reason: string;
  createdAt: string;
  employeeId: string;
};

export type InventoryMovement = {
  id: string;
  productId: string;
  productName: string;
  type: "in" | "out" | "sale" | "adjustment";
  qty: number;
  reason: string;
  createdAt: string;
  employeeId: string;
  resultingStock: number;
};

export type Attendance = {
  id: string;
  employeeId: string;
  employeeName: string;
  checkIn: string;
  checkOut: string | null;
};

export type AuditEntry = {
  id: string;
  createdAt: string;
  actor: string;
  event: string;
  detail: string;
};

type Data = {
  /** Marca el blob propio del store con importes en centavos enteros (F2-16). */
  moneyVersion: 2;
  settings: BusinessSettings;
  employees: Employee[];
  products: Product[];
  tables: RestaurantTable[];
  orders: Order[];
  deliveries: Delivery[];
  sales: Sale[];
  shifts: Shift[];
  cashMovements: CashMovement[];
  inventoryMovements: InventoryMovement[];
  attendance: Attendance[];
  audit: AuditEntry[];
  counters: Record<string, number>;
};

export type LocalSession = {
  token: string;
  employee: Omit<Employee, "pinHash">;
};

export type CreateOrderInput = {
  origin: "direct" | "table" | "delivery" | "pickup";
  tableId?: string;
  customerName?: string;
  phone?: string;
  address?: string;
  note?: string;
  items: Array<{ productId: string; qty: number; note?: string }>;
  paymentMethod?: PaymentMethod;
  /** Idempotencia de los jobs de impresión de este comando (`RN-IMP-02`). */
  commandId?: string;
};

/** Hora local `hh:mm` para las plantillas de comandas y tickets. */
const hhmm = (iso: string) => {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};
const PAYMENT_TICKET_LABELS: Record<string, string> = { cash: "Efectivo", card: "Tarjeta", transfer: "Transferencia" };
const paymentTicketLabel = (payment: PaymentAllocation) => {
  const method = PAYMENT_TICKET_LABELS[payment.method] || payment.method;
  return payment.label ? `${payment.label} · ${method}` : method;
};

type TicketLine = { qty: number; name: string; totalCents: number; note?: string };

/** Une los ítems de varias comandas en líneas de ticket por producto. */
function aggregateTicketLines(orders: Order[]): TicketLine[] {
  const lines = new Map<string, TicketLine>();
  for (const order of orders) {
    for (const item of order.items) {
      const existing = lines.get(item.productId);
      const lineTotalCents = item.priceCents * item.qty;
      if (existing) {
        existing.qty += item.qty;
        existing.totalCents += lineTotalCents;
        if (item.note) existing.note = existing.note ? `${existing.note}; ${item.note}` : item.note;
      } else {
        lines.set(item.productId, { qty: item.qty, name: item.name, totalCents: lineTotalCents, note: item.note });
      }
    }
  }
  return Array.from(lines.values());
}

/** Conexión síncrona que comparten el store y los repositorios de los módulos. */
type StoreDb = PosTransaction["connection"];

/** Job de impresión pendiente de encolar en la transacción de la mutación (`RN-IMP-02`). */
type PrintJobPlan = {
  commandId: string;
  station: PrinterStation;
  documentType: DocumentType;
  documentId: string;
  openDrawer?: boolean;
  /** Se evalúa dentro de la transacción; `null` omite el job (p. ej. expo desactivado). */
  build: (db: StoreDb) => PrintDoc | null;
};

const now = () => new Date().toISOString();
const profileDefaults: Record<BusinessProfile, { label: string; features: BusinessFeatures }> = {
  taqueria: { label: "Taquería / comida rápida", features: { tables: false, delivery: true, pickup: true, kitchenStation: true, barStation: false } },
  cafe: { label: "Cafetería", features: { tables: true, delivery: true, pickup: true, kitchenStation: true, barStation: true } },
  restaurant: { label: "Restaurante con mesas", features: { tables: true, delivery: true, pickup: true, kitchenStation: true, barStation: true } },
  bar: { label: "Bar", features: { tables: true, delivery: false, pickup: false, kitchenStation: false, barStation: true } },
};
const defaultBusinessSettings: BusinessSettings = { businessName: "UastasiProject POS", taxRate: 0.16, currency: "$", deliveryFeeCents: 0, profile: "restaurant", features: profileDefaults.restaurant.features, setupCompleted: false, ticketDisclaimer: "Comprobante operativo no fiscal", lanAddress: "" };

const profileTableLayout: Record<BusinessProfile, Array<[string, RestaurantTable["zone"], number]>> = {
  taqueria: [],
  cafe: [["Mesa 1", "Salón", 2], ["Mesa 2", "Salón", 2], ["Mesa 3", "Salón", 4], ["Barra 1", "Barra", 2], ["Terraza 1", "Terraza", 2]],
  restaurant: [["Mesa 1", "Salón", 4], ["Mesa 2", "Salón", 2], ["Mesa 3", "Salón", 4], ["Mesa 4", "Salón", 6], ["Terraza 1", "Terraza", 4], ["Terraza 2", "Terraza", 2], ["Barra 1", "Barra", 2], ["Barra 2", "Barra", 3], ["Bar 1", "Bar", 2]],
  bar: [["Mesa 1", "Salón", 4], ["Mesa 2", "Salón", 4], ["Barra 1", "Barra", 2], ["Barra 2", "Barra", 2], ["Bar 1", "Bar", 3], ["Bar 2", "Bar", 3]],
};

function tablesForProfile(profile: BusinessProfile) {
  return profileTableLayout[profile].map(([name, zone, capacity], index) => ({ id: `${profile}-table-${index + 1}`, name, zone, capacity, openedAt: null }));
}

export function hashPin(pin: string) {
  // Sal aleatoria por empleado: impide tablas precomputadas entre usuarios e instalaciones.
  const salt = randomBytes(16).toString("hex");
  return `scrypt2:${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
}

function legacyHashPin(pin: string) {
  return createHash("sha256").update(`uastasi-local-pos:${pin}`).digest("hex");
}

function verifyPin(pin: string, pinHash: string) {
  if (pinHash.startsWith("scrypt2:")) {
    const [, salt, digest] = pinHash.split(":");
    const expected = Buffer.from(digest, "hex");
    const actual = scryptSync(pin, salt, 32);
    return { valid: expected.length === actual.length && timingSafeEqual(expected, actual), legacy: false };
  }
  if (pinHash.startsWith("scrypt:")) {
    return { valid: scryptSync(pin, "uastasi-local-pos:v2", 32).toString("hex") === pinHash.slice("scrypt:".length), legacy: true };
  }
  return { valid: legacyHashPin(pin) === pinHash, legacy: true };
}

type LooseRecord = Record<string, unknown>;

function asRecord(value: unknown): LooseRecord {
  return typeof value === "object" && value !== null ? (value as LooseRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function numberFrom(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function centsFrom(value: unknown, sourceCents: unknown): number {
  return typeof sourceCents === "number" && Number.isSafeInteger(sourceCents)
    ? sourceCents
    : toCents(numberFrom(value));
}

/**
 * Normaliza el blob persistido: acepta el formato v1 decimal histórico y el
 * formato propio con `moneyVersion: 2` (todos los importes en centavos).
 * Ambas rutas terminan con un `Data` en centavos; nunca se persiste un float.
 */
function normalizeStoreData(parsed: unknown): Data {
  const raw = asRecord(parsed);
  const cents = raw.moneyVersion === 2;
  const settingsRaw = asRecord(raw.settings);
  const profile =
    typeof settingsRaw.profile === "string" && settingsRaw.profile in profileDefaults
      ? (settingsRaw.profile as BusinessProfile)
      : "restaurant";
  const featuresRaw = asRecord(settingsRaw.features);
  const defaultFeatures = profileDefaults[profile].features;
  const features: BusinessFeatures = {
    tables: typeof featuresRaw.tables === "boolean" ? featuresRaw.tables : defaultFeatures.tables,
    delivery: typeof featuresRaw.delivery === "boolean" ? featuresRaw.delivery : defaultFeatures.delivery,
    pickup: typeof featuresRaw.pickup === "boolean" ? featuresRaw.pickup : defaultFeatures.pickup,
    kitchenStation:
      typeof featuresRaw.kitchenStation === "boolean" ? featuresRaw.kitchenStation : defaultFeatures.kitchenStation,
    barStation:
      typeof featuresRaw.barStation === "boolean" ? featuresRaw.barStation : defaultFeatures.barStation,
  };
  const deliveryFeeCents = cents
    ? numberFrom(settingsRaw.deliveryFeeCents)
    : centsFrom(settingsRaw.deliveryFee, null);
  const settings: BusinessSettings = {
    ...defaultBusinessSettings,
    businessName:
      typeof settingsRaw.businessName === "string"
        ? settingsRaw.businessName
        : defaultBusinessSettings.businessName,
    taxRate: typeof settingsRaw.taxRate === "number" ? settingsRaw.taxRate : defaultBusinessSettings.taxRate,
    currency: typeof settingsRaw.currency === "string" ? settingsRaw.currency : defaultBusinessSettings.currency,
    deliveryFeeCents,
    profile,
    features,
    setupCompleted:
      typeof settingsRaw.setupCompleted === "boolean"
        ? settingsRaw.setupCompleted
        : defaultBusinessSettings.setupCompleted,
    ticketDisclaimer:
      typeof settingsRaw.ticketDisclaimer === "string"
        ? settingsRaw.ticketDisclaimer
        : defaultBusinessSettings.ticketDisclaimer,
    lanAddress: typeof settingsRaw.lanAddress === "string" ? settingsRaw.lanAddress : "",
  };

  const employees: Employee[] = asArray(raw.employees).map(value => {
    const source = asRecord(value);
    return {
      id: String(source.id ?? ""),
      name: String(source.name ?? ""),
      role: source.role as Role,
      pinHash: String(source.pinHash ?? ""),
      active: source.active !== false,
      hourlyRateCents: cents
        ? numberFrom(source.hourlyRateCents)
        : centsFrom(source.hourlyRate, null),
    };
  });

  const products: Product[] = asArray(raw.products).map(value => {
    const source = asRecord(value);
    return {
      id: String(source.id ?? ""),
      sku: String(source.sku ?? ""),
      name: String(source.name ?? ""),
      type: source.type === "ingredient" ? "ingredient" : "sellable",
      category: String(source.category ?? ""),
      priceCents: cents ? numberFrom(source.priceCents) : centsFrom(source.price, null),
      costCents: cents ? numberFrom(source.costCents) : centsFrom(source.cost, null),
      stock: numberFrom(source.stock),
      minStock: numberFrom(source.minStock),
      station: source.station === "bar" ? "bar" : "kitchen",
      active: source.active !== false,
      emoji: typeof source.emoji === "string" && source.emoji ? source.emoji : "🍽️",
      recipe: asArray(source.recipe).map(line => {
        const recipeLine = asRecord(line);
        return { ingredientId: String(recipeLine.ingredientId ?? ""), qty: numberFrom(recipeLine.qty) };
      }),
    };
  });

  const taxRatePct = roundHalfUp(settings.taxRate * 100);
  const orders: Order[] = asArray(raw.orders).map(value => {
    const source = asRecord(value);
    const items: OrderItem[] = asArray(source.items).map(line => {
      const item = asRecord(line);
      return {
        productId: String(item.productId ?? ""),
        name: String(item.name ?? ""),
        qty: numberFrom(item.qty),
        priceCents: cents ? numberFrom(item.priceCents) : centsFrom(item.price, null),
        costCents: cents ? numberFrom(item.costCents) : centsFrom(item.cost, null),
        taxRatePct: typeof item.taxRatePct === "number" ? item.taxRatePct : taxRatePct,
        ...(typeof item.note === "string" ? { note: item.note } : {}),
      };
    });
    return {
      id: String(source.id ?? ""),
      code: String(source.code ?? ""),
      groupId:
        typeof source.groupId === "string" && source.groupId.trim()
          ? source.groupId
          : String(source.id ?? ""),
      origin: (source.origin ?? "direct") as Order["origin"],
      station: source.station === "bar" ? "bar" : "kitchen",
      status: (source.status ?? "pending") as OrderStatus,
      statusSeq:
        typeof source.statusSeq === "number" && Number.isInteger(source.statusSeq) && source.statusSeq >= 0
          ? source.statusSeq
          : 0,
      tableId: typeof source.tableId === "string" ? source.tableId : null,
      tableName: typeof source.tableName === "string" ? source.tableName : null,
      deliveryId: typeof source.deliveryId === "string" ? source.deliveryId : null,
      customerName: typeof source.customerName === "string" ? source.customerName : "Mostrador",
      note: typeof source.note === "string" ? source.note : "",
      items,
      createdAt: String(source.createdAt ?? now()),
      createdBy: typeof source.createdBy === "string" ? source.createdBy : "Sistema",
      paymentStatus: source.paymentStatus === "paid" ? "paid" : "unpaid",
      paymentMethod:
        source.paymentMethod === "cash" ||
        source.paymentMethod === "card" ||
        source.paymentMethod === "transfer" ||
        source.paymentMethod === "mixed"
          ? source.paymentMethod
          : null,
      paidAt: typeof source.paidAt === "string" ? source.paidAt : null,
    };
  });

  const deliveries: Delivery[] = asArray(raw.deliveries).map(value => {
    const source = asRecord(value);
    return {
      id: String(source.id ?? ""),
      code: String(source.code ?? ""),
      type: source.type === "pickup" ? "pickup" : "delivery",
      customerName: String(source.customerName ?? ""),
      phone: typeof source.phone === "string" ? source.phone : "Sin teléfono",
      address: typeof source.address === "string" ? source.address : "Retiro en local",
      status: (source.status ?? "received") as Delivery["status"],
      courierId: typeof source.courierId === "string" ? source.courierId : null,
      createdAt: String(source.createdAt ?? now()),
      feeCents: cents ? numberFrom(source.feeCents) : centsFrom(source.fee, null),
      paymentStatus: source.paymentStatus === "paid" ? "paid" : "unpaid",
      paymentMethod:
        source.paymentMethod === "cash" ||
        source.paymentMethod === "card" ||
        source.paymentMethod === "transfer" ||
        source.paymentMethod === "mixed"
          ? source.paymentMethod
          : null,
    };
  });

  const sales: Sale[] = asArray(raw.sales).map(value => {
    const source = asRecord(value);
    const subtotalCents = cents
      ? numberFrom(source.subtotalCents)
      : centsFrom(source.subtotal, null);
    const taxCentsValue = cents ? numberFrom(source.taxCents) : centsFrom(source.tax, null);
    const costCents = cents ? numberFrom(source.costCents) : centsFrom(source.cost, null);
    const totalCents = cents ? numberFrom(source.totalCents) : centsFrom(source.total, null);
    let payments: PaymentAllocation[] = asArray(source.payments).map(line => {
      const payment = asRecord(line);
      return {
        method: payment.method as PaymentAllocation["method"],
        amountCents: cents ? numberFrom(payment.amountCents) : centsFrom(payment.amount, null),
        ...(typeof payment.label === "string" && payment.label ? { label: payment.label } : {}),
      };
    });
    if (!payments.length) {
      const fallbackMethod =
        source.paymentMethod === "cash" ||
        source.paymentMethod === "card" ||
        source.paymentMethod === "transfer"
          ? source.paymentMethod
          : "cash";
      payments = [{ method: fallbackMethod, amountCents: totalCents }];
    }
    const cashAssignedFromPayments = sumCents(
      payments.filter(payment => payment.method === "cash").map(payment => payment.amountCents),
    );
    const cashAssignedCents =
      typeof source.cashAssignedCents === "number" && Number.isSafeInteger(source.cashAssignedCents)
        ? source.cashAssignedCents
        : cashAssignedFromPayments;
    const cashTenderedCents =
      typeof source.cashTenderedCents === "number" && Number.isSafeInteger(source.cashTenderedCents)
        ? source.cashTenderedCents
        : cashAssignedCents;
    return {
      id: String(source.id ?? ""),
      code: String(source.code ?? ""),
      orderIds: asArray(source.orderIds).map(orderId => String(orderId)),
      subtotalCents,
      taxCents: taxCentsValue,
      costCents,
      totalCents,
      paymentMethod: (source.paymentMethod ?? "cash") as PaymentMethod,
      payments,
      cashAssignedCents,
      cashTenderedCents,
      createdAt: String(source.createdAt ?? now()),
      employeeId: String(source.employeeId ?? ""),
    };
  });

  const shifts: Shift[] = asArray(raw.shifts).map(value => {
    const source = asRecord(value);
    const countedRaw = cents ? source.countedCashCents : source.countedCash;
    const differenceRaw = cents ? source.differenceCents : source.difference;
    return {
      id: String(source.id ?? ""),
      code: String(source.code ?? ""),
      openedBy: String(source.openedBy ?? ""),
      openedAt: String(source.openedAt ?? now()),
      openingFloatCents: cents
        ? numberFrom(source.openingFloatCents)
        : centsFrom(source.openingFloat, null),
      status: source.status === "closed" ? "closed" : "open",
      closedAt: typeof source.closedAt === "string" ? source.closedAt : null,
      countedCashCents:
        countedRaw === null || countedRaw === undefined
          ? null
          : cents
            ? numberFrom(countedRaw)
            : centsFrom(countedRaw, null),
      differenceCents:
        differenceRaw === null || differenceRaw === undefined
          ? null
          : cents
            ? numberFrom(differenceRaw)
            : centsFrom(differenceRaw, null),
    };
  });

  const cashMovements: CashMovement[] = asArray(raw.cashMovements).map(value => {
    const source = asRecord(value);
    return {
      id: String(source.id ?? ""),
      shiftId: String(source.shiftId ?? ""),
      type: source.type === "out" ? "out" : "in",
      amountCents: cents ? numberFrom(source.amountCents) : centsFrom(source.amount, null),
      reason: String(source.reason ?? ""),
      createdAt: String(source.createdAt ?? now()),
      employeeId: String(source.employeeId ?? ""),
    };
  });

  return {
    moneyVersion: 2,
    settings,
    employees,
    products,
    tables: asArray(raw.tables) as RestaurantTable[],
    orders,
    deliveries,
    sales,
    shifts,
    cashMovements,
    inventoryMovements: asArray(raw.inventoryMovements) as InventoryMovement[],
    attendance: asArray(raw.attendance) as Attendance[],
    audit: asArray(raw.audit) as AuditEntry[],
    counters: {
      order: numberFrom(asRecord(raw.counters).order),
      delivery: numberFrom(asRecord(raw.counters).delivery),
      sale: numberFrom(asRecord(raw.counters).sale),
      shift: numberFrom(asRecord(raw.counters).shift),
    },
  };
}

function seedData(): Data {
  const bootstrapPin = process.env.UASTASI_INITIAL_ADMIN_PIN || (process.env.NODE_ENV === "production" ? undefined : "1234");
  if (!/^\d{4}$/.test(bootstrapPin || "")) throw new Error("Define UASTASI_INITIAL_ADMIN_PIN con cuatro dígitos seguros antes de crear una instalación nueva.");
  const employees: Employee[] = [
    { id: "emp-admin", name: "Administrador inicial", role: "admin", pinHash: hashPin(bootstrapPin as string), active: true, hourlyRateCents: 0 },
  ];
  const productSeed: Array<[string, string, string, number, number, number, number, Station, string]> = [
    ["ENT-001", "Ensalada César", "Entradas", 8.5, 3.2, 25, 8, "kitchen", "🥗"],
    ["ENT-002", "Sopa de Tomate", "Entradas", 6, 2, 30, 10, "kitchen", "🍲"],
    ["PLA-001", "Hamburguesa Clásica", "Platos fuertes", 12, 4.5, 30, 10, "kitchen", "🍔"],
    ["PLA-002", "Pizza Margarita", "Platos fuertes", 14, 5, 20, 8, "kitchen", "🍕"],
    ["PLA-003", "Pasta Boloñesa", "Platos fuertes", 13.5, 4.8, 22, 8, "kitchen", "🍝"],
    ["BEB-001", "Limonada", "Bebidas", 3, 0.8, 45, 15, "bar", "🍋"],
    ["BEB-002", "Café helado", "Bebidas", 4, 1, 35, 10, "bar", "☕"],
    ["BEB-003", "Cerveza artesanal", "Bebidas", 5.5, 2.2, 24, 12, "bar", "🍺"],
    ["POS-001", "Pastel de chocolate", "Postres", 6, 2.2, 16, 6, "kitchen", "🍰"],
  ];
  const sellableProducts: Product[] = productSeed.map(([sku, name, category, price, cost, stock, minStock, station, emoji]) => ({
    id: `prd-${sku.toLowerCase()}`,
    sku,
    name,
    type: "sellable",
    category,
    priceCents: toCents(price),
    costCents: toCents(cost),
    stock,
    minStock,
    station,
    active: true,
    emoji,
    recipe: [],
  }));
  const ingredients: Product[] = [
    { id: "ing-brioche", sku: "ING-001", name: "Pan brioche", type: "ingredient", category: "Insumos", priceCents: 0, costCents: toCents(0.45), stock: 120, minStock: 24, station: "kitchen", active: true, emoji: "🥖", recipe: [] },
    { id: "ing-beef", sku: "ING-002", name: "Carne de res 150g", type: "ingredient", category: "Insumos", priceCents: 0, costCents: toCents(1.8), stock: 80, minStock: 20, station: "kitchen", active: true, emoji: "🥩", recipe: [] },
    { id: "ing-coffee", sku: "ING-003", name: "Café molido", type: "ingredient", category: "Insumos", priceCents: 0, costCents: toCents(0.28), stock: 95, minStock: 18, station: "bar", active: true, emoji: "☕", recipe: [] },
  ];
  sellableProducts.find(product => product.sku === "PLA-001")!.recipe = [{ ingredientId: "ing-brioche", qty: 1 }, { ingredientId: "ing-beef", qty: 1 }];
  sellableProducts.find(product => product.sku === "BEB-002")!.recipe = [{ ingredientId: "ing-coffee", qty: 1 }];
  const products = [...sellableProducts, ...ingredients];
  const tables = tablesForProfile("restaurant");
  const inventoryMovements = products.map(product => ({
    id: randomUUID(), productId: product.id, productName: product.name, type: "in" as const, qty: product.stock,
    reason: "Stock inicial", createdAt: now(), employeeId: "system", resultingStock: product.stock,
  }));
  return {
    moneyVersion: 2,
    settings: { ...defaultBusinessSettings, features: { ...defaultBusinessSettings.features } },
    employees, products, tables, orders: [], deliveries: [], sales: [], shifts: [], cashMovements: [], inventoryMovements, attendance: [], audit: [],
    counters: { order: 0, delivery: 0, sale: 0, shift: 0 },
  };
}

function rolePermissions(role: Role) {
  const all = ["pos", "tables", "kds", "delivery", "cash", "products", "inventory", "personal", "reports", "admin"];
  const permissions: Record<Role, string[]> = {
    admin: all,
    cashier: ["pos", "tables", "delivery", "cash", "reports"],
    waiter: ["pos", "tables"],
    kitchen: ["kds"],
    courier: ["delivery"],
  };
  return permissions[role];
}

export class LocalPosStore {
  private data: Data = seedData();
  private readonly dataPath: string;
  private readonly legacyJsonPath: string;
  private client: PosDbClient | null = null;
  private readonly startedAt = now();
  private connectedStations = 0;
  private serverPort = 3000;
  /** Reenvía cada evento de impresión al suscriptor único (Socket.io). */
  private readonly printEvents = new PrintEvents(event => this.printEventListener?.(event));
  private printEventListener: ((event: PrintEvent) => void) | null = null;
  private printService: PrintService | null = null;

  constructor(dataPath = process.env.POS_DATA_FILE || resolve(process.cwd(), "data", "uastasi-pos.local.db")) {
    this.dataPath = dataPath.endsWith(".json") ? dataPath.replace(/\.json$/i, ".db") : dataPath;
    this.legacyJsonPath = dataPath.endsWith(".json") ? dataPath : this.dataPath.replace(/\.db$/i, ".json");
  }

  close() {
    const client = this.client;
    this.client = null;
    this.printService = null;
    if (!client) return;
    disposePrintRuntime(client);
    releaseSharedDatabase(client);
    if (!client.isClosed) client.close();
  }

  /** Conexión SQLite compartida con tRPC y el worker de impresión (F1-07). */
  getDatabaseClient(): PosDbClient {
    if (!this.client) throw new Error("La base local todavía no está disponible.");
    return this.client;
  }

  /** Gateway de tiempo real: Socket.io se suscribe a `print:jobUpdated` / `printer:statusChanged` (`RN-RT-03`). */
  setPrintEventListener(listener: ((event: PrintEvent) => void) | null) {
    this.printEventListener = listener;
  }

  /** Emisor de eventos de impresión (worker ESC/POS o pruebas). */
  getPrintEvents(): PrintEvents {
    return this.printEvents;
  }

  initialize() {
    this.openDatabase();
    const saved = this.client!.connection.prepare("SELECT payload FROM pos_state WHERE id = 1").get() as { payload?: string } | undefined;
    let recoveredFromCorruptState = false;
    if (saved?.payload) {
      try { this.data = normalizeStoreData(JSON.parse(saved.payload)); return; }
      catch {
        this.quarantineCorruptState(saved.payload);
        recoveredFromCorruptState = true;
      }
    }
    this.data = this.loadLegacyJson() || seedData();
    if (existsSync(this.legacyJsonPath)) this.audit("Sistema", "MIGRACIÓN", "Datos migrados desde el archivo JSON local a SQLite.");
    if (recoveredFromCorruptState) this.audit("Sistema", "RECUPERACIÓN", "El estado guardado estaba corrupto; se preservó en la carpeta recovered y se creó una base nueva.");
    this.persist();
  }

  private quarantineCorruptState(payload: string) {
    const recoveryDirectory = resolve(dirname(this.dataPath), "recovered");
    mkdirSync(recoveryDirectory, { recursive: true });
    const stamp = now().replace(/[:.]/g, "-");
    try {
      writeFileSync(resolve(recoveryDirectory, `uastasi-pos-corrupt-${stamp}.json`), payload, "utf8");
      copyFileSync(this.dataPath, resolve(recoveryDirectory, `uastasi-pos-corrupt-${stamp}.db`));
    } catch {
      // Si la cuarentena falla (disco lleno, permisos), se continúa el arranque sin bloquear el restaurante.
    }
  }

  private persist(printJobs: PrintJobPlan[] = []) {
    if (!this.client) this.openDatabase();
    this.client!.withTransaction(tx => {
      tx.connection.prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updatedAt = excluded.updatedAt").run(JSON.stringify(this.data), now());
      this.enqueuePrintJobs(tx, printJobs);
    });
  }

  private openDatabase() {
    this.client = openSharedDatabase(this.dataPath);
    this.client.connection.exec("CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)");
    applyCoreSchema(this.client.connection);
    // Semilla de configuración en arranque fresco (settings/feature_flags/business_profile).
    initializeConfiguration(this.client, { actorId: "system", actorName: "Sistema", updatedAt: now() });
    // Métodos de pago canónicos en arranque fresco: sin ellos el paso 6 del
    // onboarding era imposible en una base v2 nueva (Pagos solo edita existentes).
    initializePaymentMethods(this.client, { actorId: "system", actorName: "Sistema", updatedAt: now() });
    // Única invocación de la migración v1→v2 en el arranque.
    migrateV1ToV2(this.client);
    this.printService = this.createPrintService(this.client.connection);
  }

  private createPrintService(db: StoreDb): PrintService {
    // `PrintJobsRepo` declara su propia interfaz de conexión; en ejecución es la misma `DatabaseSync` compartida.
    const repo = new PrintJobsRepo(db as unknown as ConstructorParameters<typeof PrintJobsRepo>[0]);
    repo.ensureSchema();
    return createPrintService({
      repo,
      printers: createSqlitePrinterRegistry(db),
      events: this.printEvents,
    });
  }

  private loadLegacyJson(): Data | null {
    if (!existsSync(this.legacyJsonPath)) return null;
    try {
      const raw = asRecord(JSON.parse(readFileSync(this.legacyJsonPath, "utf8")));
      return Array.isArray(raw.employees) &&
        raw.employees.length &&
        Array.isArray(raw.products) &&
        raw.products.length
        ? normalizeStoreData(raw)
        : null;
    } catch {
      return null;
    }
  }

  private audit(actor: string, event: string, detail: string) {
    this.data.audit.unshift({ id: randomUUID(), createdAt: now(), actor, event, detail });
    this.data.audit = this.data.audit.slice(0, 500);
  }

  private nextCode(key: "order" | "delivery" | "sale" | "shift", prefix: string) {
    this.data.counters[key] = (this.data.counters[key] || 0) + 1;
    return `${prefix}-${String(this.data.counters[key]).padStart(5, "0")}`;
  }

  private employee(employeeId: string) {
    const employee = this.data.employees.find(item => item.id === employeeId && item.active);
    if (!employee) throw new Error("La sesión ya no corresponde a un empleado activo.");
    return employee;
  }

  private hasRole(employeeId: string, roles: Role[], allowDuringSetup = false) {
    const employee = this.employee(employeeId);
    if (!this.data.settings.setupCompleted && !allowDuringSetup) throw new Error("Completa la activación inicial antes de operar el POS.");
    if (!roles.includes(employee.role)) throw new Error("No tienes permiso para esta operación.");
    return employee;
  }

  private checkIn(employee: Employee) {
    const existing = this.data.attendance.find(entry => entry.employeeId === employee.id && !entry.checkOut);
    if (existing) return;
    this.data.attendance.unshift({ id: randomUUID(), employeeId: employee.id, employeeName: employee.name, checkIn: now(), checkOut: null });
    this.audit(employee.name, "ASISTENCIA", "Inicio de turno automático");
  }

  private checkOut(employeeId: string) {
    const attendance = this.data.attendance.find(entry => entry.employeeId === employeeId && !entry.checkOut);
    if (attendance) attendance.checkOut = now();
  }

  authenticate(pin: string): LocalSession {
    if (!/^\d{4}$/.test(pin)) throw new Error("El PIN debe tener cuatro dígitos.");
    const employee = this.data.employees.find(item => item.active && verifyPin(pin, item.pinHash).valid);
    if (!employee) throw new Error("PIN inválido o empleado inactivo.");
    if (!this.data.settings.setupCompleted && employee.role !== "admin") throw new Error("La instalación inicial debe completarse con el administrador antes de abrir estaciones.");
    if (!employee.pinHash.startsWith("scrypt2:")) {
      employee.pinHash = hashPin(pin);
      this.audit(employee.name, "SEGURIDAD", "Migró el PIN local a hash con sal aleatoria.");
    }
    // F3-01: la sesión se persiste en `sessions` (hash SHA-256, idle por rol) y
    // el empleado legado se espeja en `employees` v2 para cumplir la FK.
    const client = this.getDatabaseClient();
    const createdAt = now();
    const session = client.withTransaction(tx => {
      const mirrored = mirrorLegacyEmployee(
        tx,
        { actorId: employee.id, actorName: employee.name, updatedAt: createdAt, deviceId: "caja", ip: null },
        {
          id: employee.id,
          name: employee.name,
          role: employee.role,
          pinHash: employee.pinHash,
          active: employee.active,
          rateCentsPerHour: employee.hourlyRateCents,
          updatedAt: createdAt,
        },
      );
      return createSessionForEmployee(
        tx,
        { deviceId: "caja", ip: null, updatedAt: createdAt, commandId: randomUUID() },
        mirrored,
      );
    });
    this.checkIn(employee);
    this.audit(employee.name, "ACCESO", "Inicio de sesión por PIN");
    this.persist();
    const { pinHash: _pinHash, ...publicEmployee } = employee;
    return { token: session.token, employee: publicEmployee };
  }

  resume(token: string): LocalSession {
    const client = this.getDatabaseClient();
    const session = resumeSession(client.connection, { token, updatedAt: now() });
    const employee = this.employee(session.employee.id);
    const { pinHash: _pinHash, ...publicEmployee } = employee;
    return { token: session.token, employee: publicEmployee };
  }

  logout(token: string) {
    const client = this.getDatabaseClient();
    const result = client.withTransaction(tx =>
      logoutSession(
        tx,
        { deviceId: "caja", ip: null, updatedAt: now(), commandId: randomUUID() },
        { token },
      ),
    );
    if (!result.loggedOut || !result.employeeId) return;
    const employee = this.data.employees.find(item => item.id === result.employeeId);
    if (employee) this.audit(employee.name, "ACCESO", "Cierre de sesión y cierre de turno");
    this.checkOut(result.employeeId);
    this.persist();
  }

  getEmployeeFromToken(token: string) {
    const client = this.getDatabaseClient();
    const session = resumeSession(client.connection, { token, updatedAt: now() });
    return this.employee(session.employee.id);
  }

  setConnectedStations(count: number) {
    this.connectedStations = Math.max(0, Number(count) || 0);
  }

  setServerPort(port: number) {
    this.serverPort = Math.max(1, Math.floor(Number(port) || 3000));
  }

  createBackup(employeeId: string) {
    const actor = this.hasRole(employeeId, ["admin"]);
    if (!this.client) throw new Error("La base local todavía no está disponible.");
    const backupDirectory = resolve(dirname(this.dataPath), "backups");
    mkdirSync(backupDirectory, { recursive: true });
    this.client.connection.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const fileName = `uastasi-pos-${now().replace(/[:.]/g, "-")}.db`;
    copyFileSync(this.dataPath, resolve(backupDirectory, fileName));
    this.audit(actor.name, "RESPALDO", `Creó el respaldo ${fileName}.`);
    this.persist();
    return { fileName, createdAt: now() };
  }

  listBackups() {
    const backupDirectory = resolve(dirname(this.dataPath), "backups");
    if (!existsSync(backupDirectory)) return [];
    return readdirSync(backupDirectory).filter(file => file.endsWith(".db")).map(fileName => {
      const info = statSync(resolve(backupDirectory, fileName));
      return { fileName, createdAt: info.mtime.toISOString(), size: info.size };
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  restoreBackup(employeeId: string, fileName: string) {
    const actor = this.hasRole(employeeId, ["admin"]);
    const safeFileName = basename(fileName);
    if (!safeFileName.endsWith(".db") || safeFileName !== fileName) throw new Error("El respaldo seleccionado no es válido.");
    const backupPath = resolve(dirname(this.dataPath), "backups", safeFileName);
    if (!existsSync(backupPath)) throw new Error("El respaldo ya no está disponible.");
    const previous = this.client;
    this.client = null;
    this.printService = null;
    if (previous) {
      disposePrintRuntime(previous);
      releaseSharedDatabase(previous);
      if (!previous.isClosed) previous.close();
    }
    copyFileSync(backupPath, this.dataPath);
    this.openDatabase();
    const saved = this.client!.connection.prepare("SELECT payload FROM pos_state WHERE id = 1").get() as { payload?: string } | undefined;
    if (!saved?.payload) throw new Error("El respaldo no contiene datos válidos.");
    this.data = normalizeStoreData(JSON.parse(saved.payload));
    // F3-01: las sesiones restauradas del respaldo se invalidan (no se reabren
    // tokens previos) sin tocar los fichajes abiertos.
    this.client!.withTransaction(tx =>
      invalidateAllSessions(
        tx,
        { actorId: actor.id, actorName: actor.name, updatedAt: now(), deviceId: "server", ip: null },
        { reason: "backup_restore", message: "Respaldo restaurado." },
      ),
    );
    this.audit(actor.name, "RESTAURACIÓN", `Restauró el respaldo ${safeFileName}.`);
    this.persist();
    return this.publicState();
  }

  configureBusiness(employeeId: string, input: { businessName: string; profile: BusinessProfile; taxRate: number; deliveryFee: number; lanAddress?: string }) {
    const actor = this.hasRole(employeeId, ["admin"], true);
    if (!input.businessName?.trim()) throw new Error("Indica el nombre del negocio.");
    if (!Object.prototype.hasOwnProperty.call(profileDefaults, input.profile)) throw new Error("Selecciona un perfil de negocio válido.");
    const taxRate = Number(input.taxRate);
    const deliveryFee = Number(input.deliveryFee);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) throw new Error("La tasa de impuesto no es válida.");
    if (!Number.isFinite(deliveryFee) || deliveryFee < 0) throw new Error("La tarifa de delivery no es válida.");
    const pendingOrders = this.data.orders.some(order => order.paymentStatus === "unpaid" && order.status !== "cancelled");
    if (pendingOrders && input.profile !== this.data.settings.profile) throw new Error("Cierra o cobra las comandas pendientes antes de cambiar el perfil de negocio.");
    const preset = profileDefaults[input.profile];
    this.data.tables = tablesForProfile(input.profile);
    this.data.settings = {
      ...this.data.settings,
      businessName: input.businessName.trim(),
      profile: input.profile,
      features: { ...preset.features },
      taxRate,
      deliveryFeeCents: toCents(deliveryFee),
      lanAddress: input.lanAddress?.trim() || "",
      setupCompleted: true,
    };
    this.audit(actor.name, "CONFIGURACIÓN", `Aplicó el perfil ${preset.label}.`);
    this.persist();
    return this.data.settings;
  }

  completeInitialSetup(employeeId: string, input: { businessName: string; profile: BusinessProfile; taxRate: number; deliveryFee: number; lanAddress?: string; adminPin: string; staff: Array<{ name: string; role: "cashier" | "kitchen"; pin: string; hourlyRate?: number }> }) {
    if (this.data.settings.setupCompleted) throw new Error("La instalación inicial ya fue completada.");
    const admin = this.hasRole(employeeId, ["admin"], true);
    if (!/^\d{4}$/.test(input.adminPin || "")) throw new Error("Define un PIN de administrador de cuatro dígitos.");
    const staff = input.staff || [];
    if (!staff.some(employee => employee.role === "cashier") || !staff.some(employee => employee.role === "kitchen")) throw new Error("Crea al menos un usuario de Caja y uno de Cocina para activar la operación.");
    if (staff.some(employee => !employee.name?.trim() || !/^\d{4}$/.test(employee.pin || ""))) throw new Error("Cada integrante inicial debe tener nombre y PIN de cuatro dígitos.");
    if (new Set(staff.map(employee => employee.pin)).size !== staff.length || staff.some(employee => employee.pin === input.adminPin)) throw new Error("Cada PIN inicial debe ser diferente.");
    admin.pinHash = hashPin(input.adminPin);
    const settings = this.configureBusiness(admin.id, input);
    this.data.employees.push(...staff.map(employee => ({
      id: randomUUID(),
      name: employee.name.trim(),
      role: employee.role,
      pinHash: hashPin(employee.pin),
      active: true,
      hourlyRateCents: toCents(Math.max(0, Number(employee.hourlyRate) || 0)),
    })));
    this.audit(admin.name, "SEGURIDAD", "Completó la instalación inicial y reemplazó el PIN temporal.");
    this.persist();
    return settings;
  }

  publicState() {
    const publicEmployees = this.data.employees.map(({ pinHash: _pinHash, ...employee }) => employee);
    const activeTableIds = new Set(this.data.orders.filter(order => order.tableId && order.status !== "cancelled" && order.paymentStatus === "unpaid").map(order => order.tableId));
    const tables = this.data.tables.map(table => ({ ...table, status: activeTableIds.has(table.id) ? "occupied" as const : "free" as const }));
    const reports = this.buildReports();
    const openShift = this.data.shifts.find(shift => shift.status === "open") || null;
    return {
      settings: this.data.settings,
      employees: publicEmployees,
      permissions: Object.fromEntries((["admin", "cashier", "waiter", "kitchen", "courier"] as Role[]).map(role => [role, rolePermissions(role)])),
      products: this.data.products,
      tables,
      orders: this.data.orders,
      deliveries: this.data.deliveries,
      sales: this.data.sales,
      shifts: this.data.shifts,
      cashMovements: this.data.cashMovements,
      inventoryMovements: this.data.inventoryMovements.slice(0, 100),
      attendance: this.data.attendance,
      audit: this.data.audit.slice(0, 80),
      reports,
      openShift,
      server: { startedAt: this.startedAt, connectedStations: this.connectedStations, port: this.serverPort, dataLocation: this.dataPath, ticketDisclaimer: this.data.settings.ticketDisclaimer, backups: this.listBackups(), legacyPins: this.data.employees.filter(employee => !employee.pinHash.startsWith("scrypt2:")).length },
      generatedAt: now(),
    };
  }

  createOrder(employeeId: string, input: CreateOrderInput) {
    const actor = this.hasRole(employeeId, ["admin", "cashier", "waiter"]);
    if (!input.items?.length) throw new Error("Agrega al menos un producto a la orden.");
    if (input.paymentMethod && !["cash", "card", "transfer", "mixed"].includes(input.paymentMethod)) {
      throw new Error(`Método de pago desconocido: ${String(input.paymentMethod)}`);
    }
    if (input.origin === "table" && !this.data.settings.features.tables) throw new Error("El perfil actual no tiene mesas activas.");
    if (input.origin === "delivery" && !this.data.settings.features.delivery) throw new Error("El perfil actual no tiene delivery activo.");
    if (input.origin === "pickup" && !this.data.settings.features.pickup) throw new Error("El perfil actual no tiene retiro activo.");
    if (["table", "delivery", "pickup"].includes(input.origin) && !input.customerName?.trim() && input.origin !== "table") throw new Error("Indica el nombre del cliente.");
    let table: RestaurantTable | undefined;
    if (input.origin === "table") {
      table = this.data.tables.find(item => item.id === input.tableId);
      if (!table) throw new Error("Selecciona una mesa válida.");
      if (!table.openedAt) table.openedAt = now();
    }
    const normalizedItems = input.items.map(line => {
      const product = this.data.products.find(item => item.id === line.productId && item.active && item.type === "sellable");
      if (!product) throw new Error("Uno de los productos ya no está disponible para venta.");
      const qty = Math.floor(Number(line.qty));
      if (!Number.isFinite(qty) || qty < 1) throw new Error("La cantidad solicitada no es válida.");
      if (product.stock < qty) throw new Error(`Stock insuficiente de ${product.name}.`);
      return { product, qty, note: line.note?.trim() };
    });
    const needs = new Map<string, number>();
    const ingredientNeeds = new Map<string, number>();
    normalizedItems.forEach(line => {
      needs.set(line.product.id, (needs.get(line.product.id) || 0) + line.qty);
      line.product.recipe.forEach(recipeLine => {
        ingredientNeeds.set(recipeLine.ingredientId, (ingredientNeeds.get(recipeLine.ingredientId) || 0) + recipeLine.qty * line.qty);
      });
    });
    for (const [ingredientId, qty] of Array.from(ingredientNeeds.entries())) needs.set(ingredientId, (needs.get(ingredientId) || 0) + qty);
    for (const [productId, qty] of Array.from(needs.entries())) {
      const product = this.data.products.find(item => item.id === productId)!;
      if (product.stock < qty) throw new Error(`Stock insuficiente de ${product.name}.`);
    }
    let delivery: Delivery | null = null;
    if (input.origin === "delivery" || input.origin === "pickup") {
      delivery = {
        id: randomUUID(), code: this.nextCode("delivery", "DEL"), type: input.origin === "delivery" ? "delivery" : "pickup",
        customerName: input.customerName!.trim(), phone: input.phone?.trim() || "Sin teléfono", address: input.address?.trim() || "Retiro en local",
        status: "received", courierId: null, createdAt: now(), feeCents: input.origin === "delivery" ? this.data.settings.deliveryFeeCents : 0,
        paymentStatus: input.paymentMethod ? "paid" : "unpaid", paymentMethod: input.paymentMethod || null,
      };
      this.data.deliveries.unshift(delivery);
    }
    const groupId = randomUUID();
    const groups = new Map<Station, OrderItem[]>();
    const lineTaxRatePct = roundHalfUp(this.data.settings.taxRate * 100);
    normalizedItems.forEach(({ product, qty, note }) => {
      const line: OrderItem = {
        productId: product.id,
        name: product.name,
        qty,
        priceCents: product.priceCents,
        costCents: product.costCents,
        taxRatePct: lineTaxRatePct,
        note,
      };
      const destination: Station = !this.data.settings.features.barStation && product.station === "bar" ? "kitchen" : !this.data.settings.features.kitchenStation && product.station === "kitchen" ? "bar" : product.station;
      const lines = groups.get(destination) || [];
      lines.push(line);
      groups.set(destination, lines);
      product.stock -= qty;
      this.data.inventoryMovements.unshift({
        id: randomUUID(), productId: product.id, productName: product.name, type: "sale", qty: -qty, reason: "Orden enviada", createdAt: now(), employeeId,
        resultingStock: product.stock,
      });
    });
    for (const [ingredientId, qty] of Array.from(ingredientNeeds.entries())) {
      const ingredient = this.data.products.find(product => product.id === ingredientId && product.type === "ingredient");
      if (!ingredient) throw new Error("Una receta contiene un insumo que ya no está disponible.");
      ingredient.stock -= qty;
      this.data.inventoryMovements.unshift({ id: randomUUID(), productId: ingredient.id, productName: ingredient.name, type: "sale", qty: -qty, reason: "Consumo por receta", createdAt: now(), employeeId, resultingStock: ingredient.stock });
    }
    const orderIds: string[] = [];
    const createdOrders: Order[] = [];
    for (const [station, items] of Array.from(groups.entries())) {
      const order: Order = {
        id: randomUUID(), code: this.nextCode("order", "ORD"), groupId, origin: input.origin, station, status: "pending", statusSeq: 0,
        tableId: table?.id || null, tableName: table?.name || null, deliveryId: delivery?.id || null,
        customerName: input.customerName?.trim() || table?.name || "Mostrador", note: input.note?.trim() || "", items,
        createdAt: now(), createdBy: actor.name, paymentStatus: input.paymentMethod ? "paid" : "unpaid", paymentMethod: input.paymentMethod || null, paidAt: input.paymentMethod ? now() : null,
      };
      this.data.orders.unshift(order);
      orderIds.push(order.id);
      createdOrders.push(order);
    }
    if (input.paymentMethod) this.registerSale(actor, orderIds, input.paymentMethod, delivery?.feeCents ?? 0);
    this.audit(actor.name, "ORDEN", `Creó ${orderIds.length} comanda(s) para ${input.origin}.`);
    const commandId = input.commandId?.trim() || randomUUID();
    this.persist(this.orderPrintPlans(createdOrders, commandId));
    return { orderIds, deliveryId: delivery?.id || null };
  }

  /**
   * F3-03: garantiza un `order_delta` de respaldo para la estación cuando su
   * KDS está offline. Usa la misma llave idempotente que el ticket normal
   * (`commandId` + impresora + `order_delta`), así que no duplica impresiones.
   * Sin impresora configurada devuelve error claro sin bloquear la comanda.
   */
  ensureKdsFallbackPrint(order: Order, commandId?: string) {
    const db = this.getDatabaseClient().connection;
    const printerId = this.resolveRoute(db, order.station);
    if (!printerId) {
      return {
        queued: false,
        jobId: null as string | null,
        printerId: null as string | null,
        error: `MISSING_PRINTER: No hay impresora activa para la estación ${order.station}.`,
      };
    }
    const fallbackCommandId = commandId?.trim() || `kds-fallback:${order.id}`;
    const plan = this.orderPrintPlans([order], fallbackCommandId).find(
      item => item.documentType === "order_delta",
    );
    if (!plan) {
      return {
        queued: false,
        jobId: null as string | null,
        printerId,
        error: `MISSING_PRINTER: No se pudo construir el ticket de la estación ${order.station}.`,
      };
    }
    const doc = plan.build(db);
    if (!doc) {
      return {
        queued: false,
        jobId: null as string | null,
        printerId,
        error: `MISSING_PRINTER: No se pudo construir el ticket de la estación ${order.station}.`,
      };
    }
    let jobIds: string[] = [];
    this.getDatabaseClient().withTransaction(tx => {
      const service = this.printService ?? (this.printService = this.createPrintService(tx.connection));
      jobIds = service.enqueueJobs(fallbackCommandId, [
        {
          printerId,
          documentType: "order_delta",
          documentId: order.id,
          doc,
          meta: { kdsFallback: true, station: order.station, station_id: order.station },
        },
      ]);
    });
    return {
      queued: jobIds.length > 0,
      jobId: jobIds[0] ?? null,
      printerId,
    };
  }

  updateOrderStatus(employeeId: string, orderId: string, status: OrderStatus, commandId?: string) {
    const actor = this.hasRole(employeeId, ["admin", "kitchen"]);
    const order = this.data.orders.find(item => item.id === orderId);
    if (!order) throw new Error("La comanda ya no existe.");
    const allowed: Record<OrderStatus, OrderStatus[]> = { pending: ["preparing", "cancelled"], preparing: ["ready"], ready: ["delivered"], delivered: [], cancelled: [] };
    if (!allowed[order.status].includes(status)) throw new Error("Ese cambio de estado no está permitido.");
    const alreadyPrepared = order.status === "ready" || order.status === "delivered";
    if (status === "cancelled") this.restoreOrderStock(order, employeeId);
    order.status = status;
    order.statusSeq = (order.statusSeq || 0) + 1;
    if (order.deliveryId) this.syncDeliveryFromOrders(order.deliveryId);
    this.audit(actor.name, "KDS", `${order.code} cambió a ${status}.`);
    const command = commandId?.trim() || randomUUID();
    this.persist(status === "cancelled" ? [this.voidPlan(order, actor, alreadyPrepared, command)] : []);
  }

  updateDelivery(employeeId: string, deliveryId: string, input: { status?: Delivery["status"]; courierId?: string | null }) {
    const actor = this.hasRole(employeeId, ["admin", "cashier", "courier"]);
    const delivery = this.data.deliveries.find(item => item.id === deliveryId);
    if (!delivery) throw new Error("El pedido de reparto ya no existe.");
    if (input.courierId !== undefined) {
      if (input.courierId) this.hasRole(input.courierId, ["courier"]);
      delivery.courierId = input.courierId;
    }
    if (input.status) {
      const allowed: Record<Delivery["status"], Delivery["status"][]> = {
        received: ["preparing", "cancelled"], preparing: ["ready", "cancelled"], ready: ["on_route", "cancelled"], on_route: ["delivered"], delivered: [], cancelled: [],
      };
      if (!allowed[delivery.status].includes(input.status)) throw new Error("Ese cambio de estado de reparto no está permitido.");
      if (actor.role === "courier" && delivery.courierId !== actor.id) throw new Error("Solo puedes actualizar pedidos que te han sido asignados.");
      delivery.status = input.status;
    }
    this.audit(actor.name, "DELIVERY", `${delivery.code} actualizado.`);
    this.persist();
  }

  checkoutTable(employeeId: string, tableId: string, paymentMethod: PaymentMethod, payments?: PaymentInput[], commandId?: string, cashTenderedCents?: number) {
    const actor = this.hasRole(employeeId, ["admin", "cashier"]);
    const orders = this.data.orders.filter(order => order.tableId === tableId && order.paymentStatus === "unpaid" && order.status !== "cancelled");
    if (!orders.length) throw new Error("Esta mesa no tiene comandas pendientes de cobro.");
    // F2-17: validar y construir la venta antes de marcar órdenes o mesa.
    const sale = this.registerSale(actor, orders.map(order => order.id), paymentMethod, 0, payments, cashTenderedCents);
    orders.forEach(order => { order.paymentStatus = "paid"; order.paymentMethod = paymentMethod; order.paidAt = now(); });
    const table = this.data.tables.find(item => item.id === tableId);
    if (table) table.openedAt = null;
    this.audit(actor.name, "COBRO", `Cobró la mesa ${table?.name || ""} con ${paymentMethod}.`);
    const command = commandId?.trim() || randomUUID();
    this.persist([this.salePlan(sale, orders, `${table?.name ?? "Mostrador"} · Cajero: ${actor.name}`, command)]);
    return sale;
  }

  transferTable(employeeId: string, fromTableId: string, toTableId: string) {
    const actor = this.hasRole(employeeId, ["admin", "cashier", "waiter"]);
    if (fromTableId === toTableId) throw new Error("Selecciona una mesa diferente para transferir la comanda.");
    const source = this.data.tables.find(table => table.id === fromTableId);
    const destination = this.data.tables.find(table => table.id === toTableId);
    if (!source || !destination) throw new Error("La mesa de origen o destino ya no existe.");
    const orders = this.data.orders.filter(order => order.tableId === source.id && order.paymentStatus === "unpaid" && order.status !== "cancelled");
    if (!orders.length) throw new Error("La mesa de origen no tiene comandas pendientes.");
    const destinationOrders = this.data.orders.filter(order => order.tableId === destination.id && order.paymentStatus === "unpaid" && order.status !== "cancelled");
    if (destinationOrders.length) throw new Error("La mesa destino ya tiene una comanda activa. Cobra o usa una mesa libre.");
    orders.forEach(order => { order.tableId = destination.id; order.tableName = destination.name; });
    destination.openedAt = source.openedAt || now();
    source.openedAt = null;
    this.audit(actor.name, "MESA", `Transfirió ${orders.length} comanda(s) de ${source.name} a ${destination.name}.`);
    this.persist();
    return { fromTableId, toTableId, orderIds: orders.map(order => order.id) };
  }

  checkoutDelivery(employeeId: string, deliveryId: string, paymentMethod: PaymentMethod, payments?: PaymentInput[], commandId?: string, cashTenderedCents?: number) {
    const actor = this.hasRole(employeeId, ["admin", "cashier"]);
    const delivery = this.data.deliveries.find(item => item.id === deliveryId);
    if (!delivery) throw new Error("El pedido no existe.");
    const orders = this.data.orders.filter(order => order.deliveryId === deliveryId && order.paymentStatus === "unpaid" && order.status !== "cancelled");
    if (!orders.length) throw new Error("Este pedido no tiene saldo pendiente.");
    // F2-17: validar y construir la venta antes de marcar órdenes o delivery.
    const sale = this.registerSale(actor, orders.map(order => order.id), paymentMethod, delivery.feeCents, payments, cashTenderedCents);
    orders.forEach(order => { order.paymentStatus = "paid"; order.paymentMethod = paymentMethod; order.paidAt = now(); });
    delivery.paymentStatus = "paid";
    delivery.paymentMethod = paymentMethod;
    this.audit(actor.name, "COBRO", `Cobró ${delivery.code} con ${paymentMethod}.`);
    const command = commandId?.trim() || randomUUID();
    const context = `${delivery.type === "delivery" ? "Delivery" : "Pickup"} ${delivery.code} · Cajero: ${actor.name}`;
    this.persist([this.salePlan(sale, orders, context, command), this.deliveryPlan(delivery, sale, orders, command)]);
    return sale;
  }

  private registerSale(actor: Employee, orderIds: string[], paymentMethod: PaymentMethod, serviceFeeCents: number, suppliedPayments?: PaymentInput[], cashTenderedCents?: number) {
    if (!["cash", "card", "transfer", "mixed"].includes(paymentMethod)) {
      throw new Error(`Método de pago desconocido: ${String(paymentMethod)}`);
    }
    const orders = this.data.orders.filter(order => orderIds.includes(order.id));
    const items = orders.flatMap(order => order.items);
    const taxRatePct = roundHalfUp(this.data.settings.taxRate * 100);
    const subtotalCents = sumCents([
      ...items.map(item => item.priceCents * item.qty),
      serviceFeeCents,
    ]);
    const taxCentsValue = sumCents([
      ...items.map(item => percentOfCents(item.priceCents * item.qty, item.taxRatePct)),
      percentOfCents(serviceFeeCents, taxRatePct),
    ]);
    const costCents = sumCents(items.map(item => item.costCents * item.qty));
    const totalCents = subtotalCents + taxCentsValue;
    const normalizeAllocation = (payment: PaymentInput): PaymentAllocation => {
      const amountCents =
        typeof payment.amountCents === "number"
          ? payment.amountCents
          : Number.isFinite(Number(payment.amount))
            ? toCents(Number(payment.amount))
            : NaN;
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !["cash", "card", "transfer"].includes(payment.method)) {
        throw new Error("INVALID_PAYMENT_SPLIT: Cada aportación debe ser cash/card/transfer con importe positivo.");
      }
      return { method: payment.method, amountCents, label: payment.label?.trim() || undefined };
    };
    let payments: PaymentAllocation[];
    if (paymentMethod === "mixed") {
      if (!suppliedPayments?.length) {
        throw new Error("El desglose de pago no coincide con el total de la venta.");
      }
      payments = suppliedPayments.map(normalizeAllocation);
    } else if (suppliedPayments?.length) {
      payments = suppliedPayments.map(payment => {
        if (payment.method !== paymentMethod) {
          throw new Error("INVALID_PAYMENT_SPLIT: Cada aportación debe corresponder al método de pago.");
        }
        return normalizeAllocation(payment);
      });
    } else {
      payments = [{ method: paymentMethod as Exclude<PaymentMethod, "mixed">, amountCents: totalCents }];
    }
    if (payments.length === 0) throw new Error("El desglose de pago no coincide con el total de la venta.");
    for (const payment of payments) assertIntegerCents(payment.amountCents, "amountCents");
    const paidCents = sumCents(payments.map(payment => payment.amountCents));
    if (paidCents !== totalCents) throw new Error("El desglose de pago no coincide con el total de la venta.");
    const cashAssignedCents = sumCents(
      payments.filter(payment => payment.method === "cash").map(payment => payment.amountCents),
    );
    let tenderedCents = cashAssignedCents;
    if (cashTenderedCents !== undefined) {
      if (!Number.isSafeInteger(cashTenderedCents) || cashTenderedCents < 0) {
        throw new Error("INVALID_PAYMENT_SPLIT: El efectivo entregado debe ser un entero de centavos mayor o igual a cero.");
      }
      if (cashAssignedCents === 0 && cashTenderedCents > 0) {
        throw new Error("INVALID_PAYMENT_SPLIT: El cobro no tiene parte en efectivo.");
      }
      if (cashTenderedCents < cashAssignedCents) {
        throw new Error("INSUFFICIENT_CASH_TENDERED: El efectivo entregado no cubre la parte en efectivo de la venta.");
      }
      tenderedCents = cashTenderedCents;
    }
    const sale: Sale = {
      id: randomUUID(),
      code: this.nextCode("sale", "VTA"),
      orderIds,
      subtotalCents,
      taxCents: taxCentsValue,
      costCents,
      totalCents,
      paymentMethod,
      payments,
      cashAssignedCents,
      cashTenderedCents: tenderedCents,
      createdAt: now(),
      employeeId: actor.id,
    };
    this.data.sales.unshift(sale);
    return sale;
  }

  openShift(employeeId: string, openingFloat: number) {
    const actor = this.hasRole(employeeId, ["admin", "cashier"]);
    if (this.data.shifts.some(shift => shift.status === "open")) throw new Error("Ya existe una caja abierta.");
    const amount = Number(openingFloat);
    if (!Number.isFinite(amount) || amount < 0) throw new Error("El fondo inicial debe ser cero o mayor.");
    const openingFloatCents = toCents(amount);
    const shift: Shift = {
      id: randomUUID(),
      code: this.nextCode("shift", "TUR"),
      openedBy: actor.id,
      openedAt: now(),
      openingFloatCents,
      status: "open",
      closedAt: null,
      countedCashCents: null,
      differenceCents: null,
    };
    this.data.shifts.unshift(shift);
    this.audit(actor.name, "CAJA", `Abrió ${shift.code} con fondo ${formatMoney(openingFloatCents)}.`);
    this.persist();
    return shift;
  }

  addCashMovement(employeeId: string, input: { type: "in" | "out"; amount: number; reason: string }) {
    const actor = this.hasRole(employeeId, ["admin", "cashier"]);
    const shift = this.data.shifts.find(item => item.status === "open");
    if (!shift) throw new Error("Abre una caja antes de registrar movimientos.");
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !input.reason?.trim()) throw new Error("Indica un importe y un motivo válidos.");
    const amountCents = toCents(amount);
    this.data.cashMovements.unshift({ id: randomUUID(), shiftId: shift.id, type: input.type, amountCents, reason: input.reason.trim(), createdAt: now(), employeeId: actor.id });
    this.audit(actor.name, "CAJA", `${input.type === "in" ? "Entrada" : "Salida"} de caja: ${formatMoney(amountCents)}.`);
    this.persist();
  }

  closeShift(employeeId: string, countedCash: number) {
    const actor = this.hasRole(employeeId, ["admin", "cashier"]);
    const shift = this.data.shifts.find(item => item.status === "open");
    if (!shift) throw new Error("No hay una caja abierta.");
    // F2-18: solo el titular del turno o Admin pueden cerrarlo (RN-CAJ-07).
    const ownerId = typeof shift.openedBy === "string" ? shift.openedBy.trim() : "";
    const isOwner = ownerId.length > 0 && ownerId === actor.id;
    if (!isOwner && actor.role !== "admin") {
      throw new Error("SHIFT_NOT_OWNER: Solo el titular del turno o un administrador puede cerrarlo.");
    }
    const closesForeignShift = !isOwner;
    const counted = Number(countedCash);
    if (!Number.isFinite(counted) || counted < 0) throw new Error("Ingresa el efectivo contado.");
    // F3-04: respaldo pre-cierre antes de mutar/persistir el cierre del turno.
    const closeBackupContext = {
      actorId: actor.id,
      actorName: actor.name,
      updatedAt: now(),
      commandId: randomUUID(),
      deviceId: "caja",
      ip: null,
    };
    const shouldBackupClose = this.client && this.client.path !== ":memory:";
    if (shouldBackupClose) {
      try {
        createPreCloseBackup(this.getDatabaseClient(), closeBackupContext, shift.id);
      } catch (error) {
        console.error(
          "[backup-close] No fue posible crear el respaldo pre-cierre:",
          error instanceof Error ? error.message : error,
        );
      }
    }
    shift.closedAt = now();
    // Solo cuentan las ventas cobradas dentro de la ventana del turno; las ventas fuera de turno
    // quedan fuera del efectivo esperado y se revelan como diferencia explicable en el corte.
    const cashSalesCents = sumCents(
      this.data.sales
        .filter(sale => sale.createdAt >= shift.openedAt && sale.createdAt <= shift.closedAt!)
        .flatMap(sale =>
          sale.payments.filter(payment => payment.method === "cash").map(payment => payment.amountCents),
        ),
    );
    const movements = this.data.cashMovements.filter(movement => movement.shiftId === shift.id);
    const entriesCents = sumCents(
      movements.filter(movement => movement.type === "in").map(movement => movement.amountCents),
    );
    const exitsCents = sumCents(
      movements.filter(movement => movement.type === "out").map(movement => movement.amountCents),
    );
    const expectedCents = shift.openingFloatCents + cashSalesCents + entriesCents - exitsCents;
    const countedCents = toCents(counted);
    const differenceCents = countedCents - expectedCents;
    shift.status = "closed";
    shift.closedAt = now();
    shift.countedCashCents = countedCents;
    shift.differenceCents = differenceCents;
    // F3-01: cerrar turno revoca las sesiones del titular y cierra su fichaje
    // (`RN-PER-02`); el admin que cierra un turno ajeno conserva su sesión.
    const sessionOwnerId = ownerId || actor.id;
    this.getDatabaseClient().withTransaction(tx =>
      closeEmployeeSessionsAndAttendance(
        tx,
        { actorId: actor.id, actorName: actor.name, updatedAt: now(), deviceId: "caja", ip: null, commandId: randomUUID() },
        { employeeId: sessionOwnerId, note: "Cierre de turno" },
      ),
    );
    if (this.data.employees.some(item => item.id === sessionOwnerId)) this.checkOut(sessionOwnerId);
    this.audit(actor.name, "CAJA", `Cerró ${shift.code} con diferencia ${formatMoney(differenceCents)}.`);
    if (closesForeignShift) {
      this.audit(
        actor.name,
        "CAJA",
        `Excepción de Admin: cerró el turno ${shift.code} abierto por ${ownerId || "sin titular"}.`,
      );
    }
    this.persist();
    if (shouldBackupClose) {
      try {
        createPostCloseBackup(
          this.getDatabaseClient(),
          { ...closeBackupContext, updatedAt: now() },
          shift.id,
        );
      } catch (error) {
        console.error(
          "[backup-close] No fue posible crear el respaldo post-cierre:",
          error instanceof Error ? error.message : error,
        );
      }
    }
    return { shift, expectedCents };
  }

  saveProduct(employeeId: string, input: SaveProductInput) {
    const actor = this.hasRole(employeeId, ["admin"]);
    let product = input.id ? this.data.products.find(item => item.id === input.id) : undefined;
    const name = (input.name ?? product?.name ?? "").trim();
    const sku = (input.sku ?? product?.sku ?? "").trim();
    const category = (input.category ?? product?.category ?? "").trim();
    const type = input.type ?? product?.type;
    const station = input.station ?? product?.station;
    if (
      !name ||
      !category ||
      !sku ||
      (station !== "kitchen" && station !== "bar") ||
      (type !== "sellable" && type !== "ingredient")
    ) {
      throw new Error("Completa nombre, SKU, tipo, categoría y estación.");
    }
    const stock = Number(input.stock ?? product?.stock);
    const minStock = Number(input.minStock ?? product?.minStock);
    const priceCents =
      input.price !== undefined
        ? Number.isFinite(Number(input.price)) && Number(input.price) >= 0
          ? toCents(Number(input.price))
          : NaN
        : input.priceCents !== undefined
          ? input.priceCents
          : (product?.priceCents ?? 0);
    const costCents =
      input.cost !== undefined
        ? Number.isFinite(Number(input.cost)) && Number(input.cost) >= 0
          ? toCents(Number(input.cost))
          : NaN
        : input.costCents !== undefined
          ? input.costCents
          : (product?.costCents ?? 0);
    if (![stock, minStock].every(Number.isFinite) || stock < 0 || minStock < 0) throw new Error("Revisa los valores numéricos del producto.");
    if (!Number.isSafeInteger(priceCents) || priceCents < 0 || !Number.isSafeInteger(costCents) || costCents < 0) throw new Error("Revisa los valores numéricos del producto.");
    if (product) {
      const previousStock = product.stock;
      Object.assign(product, {
        sku,
        name,
        type,
        category,
        priceCents,
        costCents,
        stock: Math.floor(stock),
        minStock: Math.floor(minStock),
        station,
        active: input.active ?? true,
        emoji: input.emoji?.trim() || product.emoji || "🍽️",
        recipe: input.recipe || product.recipe || [],
      });
      const stockChange = product.stock - previousStock;
      if (stockChange !== 0) {
        this.data.inventoryMovements.unshift({ id: randomUUID(), productId: product.id, productName: product.name, type: "adjustment", qty: stockChange, reason: "Edición de producto", createdAt: now(), employeeId: actor.id, resultingStock: product.stock });
      }
      this.audit(actor.name, "PRODUCTO", `Actualizó ${product.name}.`);
    } else {
      if (this.data.products.some(item => item.sku.toLowerCase() === sku.toLowerCase())) throw new Error("El SKU ya está en uso.");
      product = {
        id: randomUUID(),
        sku,
        name,
        type,
        category,
        priceCents,
        costCents,
        stock: Math.floor(stock),
        minStock: Math.floor(minStock),
        station,
        active: true,
        emoji: input.emoji?.trim() || "🍽️",
        recipe: input.recipe || [],
      };
      this.data.products.unshift(product);
      this.audit(actor.name, "PRODUCTO", `Creó ${product.name}.`);
    }
    this.persist();
    return product;
  }

  saveRecipe(employeeId: string, productId: string, recipe: Array<{ ingredientId: string; qty: number }>) {
    const actor = this.hasRole(employeeId, ["admin"]);
    const product = this.data.products.find(item => item.id === productId && item.type === "sellable");
    if (!product) throw new Error("Selecciona un producto vendible para definir la receta.");
    const normalized = recipe.filter(item => item.ingredientId && Number(item.qty) > 0).map(item => ({ ingredientId: item.ingredientId, qty: Number(item.qty) }));
    const totals = new Map<string, number>();
    normalized.forEach(item => totals.set(item.ingredientId, (totals.get(item.ingredientId) || 0) + item.qty));
    for (const [ingredientId, qty] of Array.from(totals.entries())) {
      const ingredient = this.data.products.find(item => item.id === ingredientId && item.active && item.type === "ingredient");
      if (!ingredient) throw new Error("La receta solo puede usar insumos activos.");
      if (!Number.isFinite(qty) || qty <= 0) throw new Error("La cantidad de cada insumo debe ser mayor a cero.");
    }
    product.recipe = Array.from(totals.entries()).map(([ingredientId, qty]) => ({ ingredientId, qty }));
    this.audit(actor.name, "RECETA", `Actualizó la receta de ${product.name} con ${product.recipe.length} insumo(s).`);
    this.persist();
    return product;
  }

  adjustInventory(employeeId: string, productId: string, input: { qty: number; reason: string }) {
    const actor = this.hasRole(employeeId, ["admin"]);
    const product = this.data.products.find(item => item.id === productId);
    if (!product) throw new Error("El producto no existe.");
    const qty = Math.floor(Number(input.qty));
    if (!Number.isFinite(qty) || qty === 0 || !input.reason?.trim()) throw new Error("Indica un ajuste y un motivo válidos.");
    if (product.stock + qty < 0) throw new Error("El ajuste dejaría stock negativo.");
    product.stock += qty;
    this.data.inventoryMovements.unshift({ id: randomUUID(), productId: product.id, productName: product.name, type: qty > 0 ? "in" : "out", qty, reason: input.reason.trim(), createdAt: now(), employeeId: actor.id, resultingStock: product.stock });
    this.audit(actor.name, "INVENTARIO", `Ajustó ${product.name} en ${qty}.`);
    this.persist();
  }

  saveEmployee(employeeId: string, input: { id?: string; name: string; role: Role; hourlyRate: number; active?: boolean; pin?: string }) {
    const actor = this.hasRole(employeeId, ["admin"]);
    if (!input.name?.trim() || !["admin", "cashier", "waiter", "kitchen", "courier"].includes(input.role)) throw new Error("Indica un nombre y un rol válidos.");
    const hourlyRate = Number(input.hourlyRate);
    if (!Number.isFinite(hourlyRate) || hourlyRate < 0) throw new Error("La tarifa por hora no es válida.");
    const hourlyRateCents = toCents(hourlyRate);
    if (input.pin && !/^\d{4}$/.test(input.pin)) throw new Error("El PIN debe tener cuatro dígitos.");
    const current = input.id ? this.data.employees.find(employee => employee.id === input.id) : undefined;
    if (current) {
      current.name = input.name.trim(); current.role = input.role; current.hourlyRateCents = hourlyRateCents; current.active = input.active ?? true;
      if (input.pin) current.pinHash = hashPin(input.pin);
      this.audit(actor.name, "PERSONAL", `Actualizó a ${current.name}.`);
      this.persist();
      const { pinHash: _pinHash, ...publicEmployee } = current;
      return publicEmployee;
    }
    if (!input.pin) throw new Error("Indica un PIN de cuatro dígitos para el nuevo empleado.");
    const employee: Employee = { id: randomUUID(), name: input.name.trim(), role: input.role, pinHash: hashPin(input.pin), active: input.active ?? true, hourlyRateCents };
    this.data.employees.unshift(employee);
    this.audit(actor.name, "PERSONAL", `Creó a ${employee.name}.`);
    this.persist();
    const { pinHash: _pinHash, ...publicEmployee } = employee;
    return publicEmployee;
  }

  private enqueuePrintJobs(tx: PosTransaction, plans: PrintJobPlan[]) {
    if (!plans.length) return;
    const db = tx.connection;
    const service = this.printService ?? (this.printService = this.createPrintService(db));
    const byCommand = new Map<string, EnqueueJobInput[]>();
    for (const plan of plans) {
      const doc = plan.build(db);
      if (!doc) continue;
      const printerId = this.resolveRoute(db, plan.station);
      if (!printerId) continue;
      const jobs = byCommand.get(plan.commandId) ?? [];
      jobs.push({
        printerId,
        documentType: plan.documentType,
        documentId: plan.documentId,
        doc: plan.openDrawer ? { ...doc, openDrawer: true } : doc,
      });
      byCommand.set(plan.commandId, jobs);
    }
    for (const [commandId, jobs] of Array.from(byCommand.entries())) service.enqueueJobs(commandId, jobs);
  }

  /** Ruta base (`category_id = NULL`); sin impresora activa se omite el job sin bloquear la venta. */
  private resolveRoute(db: StoreDb, station: PrinterStation): string | null {
    try {
      return resolvePrinterRoute(db, { categoryId: null, categoryStation: station }).printerId;
    } catch (error) {
      if (error instanceof ConfiguracionError && error.code === "MISSING_PRINTER") return null;
      throw error;
    }
  }

  private orderPrintPlans(orders: Order[], commandId: string): PrintJobPlan[] {
    const plans: PrintJobPlan[] = orders.map((order, index): PrintJobPlan => {
      const delivery = order.deliveryId ? this.data.deliveries.find(item => item.id === order.deliveryId) : undefined;
      return {
        commandId,
        station: order.station,
        documentType: "order_delta",
        documentId: order.id,
        build: () => render("order_delta", {
          station: order.station,
          orderId: order.code,
          tableLabel: order.tableName ?? undefined,
          waiterName: order.createdBy,
          sentAt: hhmm(order.createdAt),
          sendNumber: index + 1,
          items: order.items.map(item => ({ qty: item.qty, name: item.name, note: item.note })),
          orderNote: order.note || undefined,
          channel: delivery ? { id: delivery.code, customerName: delivery.customerName, channel: delivery.type } : undefined,
        }),
      };
    });
    const first = orders[0];
    if (first) {
      plans.push({
        commandId,
        station: "expo",
        documentType: "expo_ticket",
        documentId: first.id,
        build: db => (this.expoAlwaysEnabled(db) ? render("expo_ticket", this.expoTicketData(orders)) : null),
      });
    }
    return plans;
  }

  private expoAlwaysEnabled(db: StoreDb): boolean {
    const profile = getActiveProfile(db)?.id ?? DEFAULT_ACTIVE_PROFILE;
    if (!resolveProfileFeatureFlags(db, profile)["expo.enabled"]) return false;
    return getSetting(db, "print.expo_always")?.value === true;
  }

  private expoTicketData(orders: Order[]): ExpoTicketData {
    const first = orders[0]!;
    const delivery = first.deliveryId ? this.data.deliveries.find(item => item.id === first.deliveryId) : undefined;
    const groups = (["kitchen", "bar"] as const)
      .map(station => ({
        station,
        items: orders
          .filter(order => order.station === station)
          .flatMap(order => order.items.map(item => ({ qty: item.qty, name: item.name, note: item.note }))),
      }))
      .filter(group => group.items.length > 0);
    return {
      orderId: first.code,
      tableLabel: first.tableName ?? undefined,
      createdAt: hhmm(first.createdAt),
      customerLabel: first.tableName ?? first.customerName,
      waiterName: first.createdBy,
      groups,
      totalItems: orders.reduce((total, order) => total + order.items.reduce((sum, item) => sum + item.qty, 0), 0),
      sentAt: hhmm(first.createdAt),
      groupId: first.groupId.slice(0, 4),
      channel: delivery
        ? { customerName: delivery.customerName, channel: delivery.type, address: delivery.type === "delivery" ? delivery.address : undefined }
        : undefined,
    };
  }

  private voidPlan(order: Order, actor: Employee, alreadyPrepared: boolean, commandId: string): PrintJobPlan {
    const delivery = order.deliveryId ? this.data.deliveries.find(item => item.id === order.deliveryId) : undefined;
    return {
      commandId,
      station: order.station,
      documentType: "void_ticket",
      documentId: order.id,
      build: () => render("void_ticket", {
        orderId: order.code,
        station: order.station,
        tableLabel: order.tableName ?? undefined,
        occurredAt: hhmm(now()),
        cancelledBy: { name: actor.name, role: actor.role },
        items: order.items.map(item => ({ qty: item.qty, name: item.name, note: item.note })),
        alreadyPrepared,
        channel: delivery ? { id: delivery.code, customerName: delivery.customerName } : undefined,
      }),
    };
  }

  private salePlan(sale: Sale, orders: Order[], context: string, commandId: string): PrintJobPlan {
    return {
      commandId,
      station: "cashier",
      documentType: "sale_ticket",
      documentId: sale.id,
      openDrawer: sale.payments.some(payment => payment.method === "cash"),
      build: () => render("sale_ticket", {
        business: { name: this.data.settings.businessName, legend: this.data.settings.ticketDisclaimer },
        saleId: sale.code,
        date: new Date(sale.createdAt),
        context,
        items: aggregateTicketLines(orders),
        subtotalCents: sale.subtotalCents,
        taxCents: sale.taxCents,
        taxRatePct: orders.flatMap(order => order.items)[0]?.taxRatePct ?? roundHalfUp(this.data.settings.taxRate * 100),
        totalCents: sale.totalCents,
        payments: this.ticketPayments(sale),
      }),
    };
  }

  private deliveryPlan(delivery: Delivery, sale: Sale, orders: Order[], commandId: string): PrintJobPlan {
    return {
      commandId,
      station: "cashier",
      documentType: "delivery_ticket",
      documentId: delivery.id,
      build: db => render("delivery_ticket", {
        channel: delivery.type,
        deliveryId: delivery.code,
        createdAt: new Date(delivery.createdAt),
        customer: {
          name: delivery.customerName,
          phone: delivery.phone,
          address: delivery.type === "delivery" ? delivery.address : undefined,
        },
        items: aggregateTicketLines(orders).map(line => ({ qty: line.qty, name: line.name, note: line.note })),
        shippingCents: delivery.feeCents,
        subtotalCents: sale.subtotalCents,
        taxCents: sale.taxCents,
        taxRatePct: orders.flatMap(order => order.items)[0]?.taxRatePct ?? roundHalfUp(this.data.settings.taxRate * 100),
        totalCents: sale.totalCents,
        payments: this.ticketPayments(sale),
        paid: true,
        packingNotes: this.settingText(db, "print.packing_notes"),
      }),
    };
  }

  private ticketPayments(sale: Sale) {
    return sale.payments.map(payment => ({ label: paymentTicketLabel(payment), amountCents: payment.amountCents }));
  }

  private settingText(db: StoreDb, key: string): string | undefined {
    const value = getSetting(db, key)?.value;
    return typeof value === "string" && value.trim() ? value : undefined;
  }

  private restoreOrderStock(order: Order, employeeId: string) {
    for (const item of order.items) {
      const product = this.data.products.find(candidate => candidate.id === item.productId);
      if (product) {
        product.stock += item.qty;
        this.data.inventoryMovements.unshift({ id: randomUUID(), productId: product.id, productName: product.name, type: "in", qty: item.qty, reason: `Cancelación de ${order.code}`, createdAt: now(), employeeId, resultingStock: product.stock });
      }
      for (const recipeLine of product?.recipe || []) {
        const ingredient = this.data.products.find(candidate => candidate.id === recipeLine.ingredientId && candidate.type === "ingredient");
        if (!ingredient) continue;
        const returnedQty = recipeLine.qty * item.qty;
        ingredient.stock += returnedQty;
        this.data.inventoryMovements.unshift({ id: randomUUID(), productId: ingredient.id, productName: ingredient.name, type: "in", qty: returnedQty, reason: `Devolución por receta · ${order.code}`, createdAt: now(), employeeId, resultingStock: ingredient.stock });
      }
    }
  }

  private syncDeliveryFromOrders(deliveryId: string) {
    const delivery = this.data.deliveries.find(item => item.id === deliveryId);
    if (!delivery || ["on_route", "delivered", "cancelled"].includes(delivery.status)) return;
    const orders = this.data.orders.filter(item => item.deliveryId === deliveryId && item.status !== "cancelled");
    if (orders.every(order => order.status === "ready" || order.status === "delivered")) delivery.status = "ready";
    else if (orders.some(order => order.status === "preparing")) delivery.status = "preparing";
  }

  private buildReports() {
    const sales = this.data.sales;
    const revenueCents = sumCents(sales.map(sale => sale.totalCents));
    const costCents = sumCents(sales.map(sale => sale.costCents));
    const orders = this.data.orders.filter(order => order.status !== "cancelled").length;
    const avgTicketCents = sales.length ? roundHalfUp(revenueCents / sales.length) : 0;
    const lowStock = this.data.products.filter(product => product.stock <= product.minStock).length;
    const laborCents = roundHalfUp(this.data.attendance.reduce((total, entry) => {
      const employee = this.data.employees.find(item => item.id === entry.employeeId);
      const end = entry.checkOut ? new Date(entry.checkOut).getTime() : Date.now();
      const hours = Math.max(0, end - new Date(entry.checkIn).getTime()) / 3_600_000;
      return total + hours * (employee?.hourlyRateCents || 0);
    }, 0));
    return {
      revenueCents,
      costCents,
      profitCents: revenueCents - costCents - laborCents,
      orders,
      avgTicketCents,
      lowStock,
      laborCents,
    };
  }
}
