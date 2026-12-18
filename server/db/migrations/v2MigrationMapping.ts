/**
 * Mapeo del blob legado v1 a las tablas relacionales v2
 * (`docs/esquema-v2.md` §3, `docs/reglas.md` §5.3).
 *
 * Se ejecuta dentro de la transacción `BEGIN IMMEDIATE` del migrador.
 * Dinero siempre en centavos con `half-up`; stock conserva decimales.
 */

import { randomUUID } from "node:crypto";
import { toCents } from "../../../shared/money";
import {
  getDefaultFeatureFlag,
  type BusinessProfile as CanonicalProfile,
  type FeatureFlagKey,
} from "../../../shared/feature-flags";
import type { PosTransaction } from "../client";
import type { SqliteDb } from "../sqlite";
import { createAuditService } from "../../modules/auditoria/service";
import { seedConfiguration } from "../../modules/configuracion/service";
import type {
  LegacyOrder,
  LegacySale,
  LegacyShift,
  LegacyState,
} from "./legacyV1Schema";

const LEGACY_ACTOR = "legacy";

const PROFILE_MAP: Record<string, CanonicalProfile> = {
  taqueria: "taqueria",
  cafe: "cafeteria",
  cafeteria: "cafeteria",
  restaurant: "restaurante",
  restaurante: "restaurante",
  bar: "bar",
};

type LegacyFeatureDefaults = {
  tables: boolean;
  delivery: boolean;
  pickup: boolean;
  kitchenStation: boolean;
  barStation: boolean;
};

const LEGACY_FEATURE_DEFAULTS: Record<CanonicalProfile, LegacyFeatureDefaults> = {
  restaurante: { tables: true, delivery: true, pickup: true, kitchenStation: true, barStation: true },
  cafeteria: { tables: true, delivery: true, pickup: true, kitchenStation: true, barStation: true },
  taqueria: { tables: false, delivery: true, pickup: true, kitchenStation: true, barStation: false },
  bar: { tables: true, delivery: false, pickup: false, kitchenStation: false, barStation: true },
};

function mapProfile(legacyProfile: string): CanonicalProfile {
  const mapped = PROFILE_MAP[legacyProfile];
  if (!mapped) throw new Error(`Perfil legado desconocido: ${legacyProfile}`);
  return mapped;
}

function resolveEmployeeId(
  ids: Set<string>,
  fallbackId: string,
  candidate: string | null | undefined,
): string {
  return candidate && ids.has(candidate) ? candidate : fallbackId;
}

export function verifyMigratedData(db: SqliteDb, state: LegacyState): void {
  const expectedSalesCents = state.sales.reduce((sum, sale) => sum + toCents(sale.total), 0);
  const salesRow = db
    .prepare("SELECT COALESCE(SUM(total_cents), 0) AS total FROM sales")
    .get() as { total: number };
  const actualSalesCents = Number(salesRow.total);
  if (actualSalesCents !== expectedSalesCents) {
    throw new Error(
      `Verificación de ventas falló: SQLite=${actualSalesCents}, blob=${expectedSalesCents}.`,
    );
  }

  const orderRow = db.prepare("SELECT COUNT(*) AS count FROM orders").get() as { count: number };
  if (Number(orderRow.count) !== state.orders.length) {
    throw new Error(
      `Verificación de comandas falló: SQLite=${Number(orderRow.count)}, blob=${state.orders.length}.`,
    );
  }

  const stockRows = db
    .prepare("SELECT product_id, stock FROM v_product_stock")
    .all() as Array<{ product_id: string; stock: number }>;
  const stockByProduct = new Map(stockRows.map(row => [row.product_id, Number(row.stock)]));
  for (const product of state.products) {
    const actualStock = stockByProduct.get(product.id) ?? 0;
    if (Math.abs(actualStock - product.stock) > 1e-6) {
      throw new Error(
        `Verificación de stock falló para ${product.id}: SQLite=${actualStock}, blob=${product.stock}.`,
      );
    }
  }

  const expectedSequences: Record<string, number> = {
    order: state.counters.order,
    delivery: state.counters.delivery,
    sale: state.counters.sale,
    shift: state.counters.shift,
    event: 0,
  };
  for (const [name, expected] of Object.entries(expectedSequences)) {
    const row = db.prepare("SELECT value FROM sequences WHERE name = ?").get(name) as
      | { value: number }
      | undefined;
    if (!row || Number(row.value) !== expected) {
      throw new Error(
        `Verificación de secuencia ${name} falló: SQLite=${row ? Number(row.value) : "ausente"}, blob=${expected}.`,
      );
    }
  }
}

export class LegacyV2Mapper {
  private readonly db: SqliteDb;
  private readonly timestamp: string;
  private readonly state: LegacyState;
  private profile: CanonicalProfile = "restaurante";
  private ivaRatePct = 16;
  private employeeIds = new Set<string>();
  private employeeByName = new Map<string, string>();
  private fallbackEmployeeId = "";
  private productCategory = new Map<string, { categoryId: string; station: "kitchen" | "bar" }>();
  private tableIds = new Set<string>();
  private deliveryIds = new Set<string>();
  private saleByOrder = new Map<string, string>();

  constructor(tx: PosTransaction, state: LegacyState, timestamp: string) {
    this.db = tx.connection;
    this.state = state;
    this.timestamp = timestamp;
  }

  populate(tx: PosTransaction): void {
    this.seedBaseConfiguration(tx);
    this.mapEmployees();
    this.mapCategoriesAndProducts();
    this.mapRecipes();
    this.mapTables();
    this.mapShifts();
    this.mapSales();
    this.mapDeliveries();
    this.mapOrders();
    this.mapInventoryMovements();
    this.mapCashMovements();
    this.mapAttendance();
    this.mapAuditLog();
    this.mapSequences();
  }

  private seedBaseConfiguration(tx: PosTransaction): void {
    seedConfiguration(tx, {
      actorId: LEGACY_ACTOR,
      actorName: "Migración v1→v2",
      updatedAt: this.timestamp,
    });
    this.profile = mapProfile(this.state.settings.profile);
    this.db
      .prepare(
        "UPDATE business_profile SET active = 0, activated_at = NULL, updated_by = ?, updated_at = ? WHERE active = 1",
      )
      .run(LEGACY_ACTOR, this.timestamp);
    this.db
      .prepare(
        "UPDATE business_profile SET active = 1, activated_at = ?, updated_by = ?, updated_at = ? WHERE id = ?",
      )
      .run(this.timestamp, LEGACY_ACTOR, this.timestamp, this.profile);

    this.ivaRatePct = Math.max(
      0,
      Math.min(100, Math.round(this.state.settings.taxRate * 100)),
    );
    const settings = this.state.settings;
    this.upsertSetting("business.name", "business", settings.businessName.trim());
    this.upsertSetting(
      "business.ticket_legend",
      "business",
      settings.ticketDisclaimer.trim() || "Comprobante operativo no fiscal",
    );
    this.upsertSetting("tax.iva_rate", "tax", this.ivaRatePct);
    this.upsertSetting("network.host_ip", "network", settings.lanAddress.trim());
    this.upsertSetting(
      "onboarding.completed_at",
      "onboarding",
      settings.setupCompleted ? this.timestamp : null,
    );

    const legacyFeatures = settings.features ?? {};
    const defaults = LEGACY_FEATURE_DEFAULTS[this.profile];
    const flags: Record<FeatureFlagKey, boolean> = {
      "tables.enabled": legacyFeatures.tables ?? defaults.tables,
      "delivery.enabled": legacyFeatures.delivery ?? defaults.delivery,
      "pickup.enabled": legacyFeatures.pickup ?? defaults.pickup,
      "kitchen.enabled": legacyFeatures.kitchenStation ?? defaults.kitchenStation,
      "bar.enabled": legacyFeatures.barStation ?? defaults.barStation,
      "kds.enabled": true,
      "expo.enabled": getDefaultFeatureFlag(this.profile, "expo.enabled"),
    };
    for (const [key, enabled] of Object.entries(flags) as Array<[FeatureFlagKey, boolean]>) {
      const isOverride = enabled !== getDefaultFeatureFlag(this.profile, key) ? 1 : 0;
      this.db
        .prepare(
          `INSERT INTO feature_flags (key, profile_id, enabled, is_override, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(key, profile_id) DO UPDATE SET
             enabled = excluded.enabled,
             is_override = excluded.is_override,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`,
        )
        .run(key, this.profile, enabled ? 1 : 0, isOverride, LEGACY_ACTOR, this.timestamp);
    }

    const paymentMethods: Array<[string, string, string, number, number]> = [
      ["pm-cash", "cash", "Efectivo", 1, 1],
      ["pm-card", "card", "Tarjeta", 0, 0],
      ["pm-transfer", "transfer", "Transferencia", 0, 0],
      ["pm-mixed", "mixed", "Pago mixto", 0, 0],
    ];
    for (const [id, code, name, requiresChange, opensDrawer] of paymentMethods) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO payment_methods
             (id, code, name, requires_change, opens_drawer, active, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(id, code, name, requiresChange, opensDrawer, LEGACY_ACTOR, this.timestamp);
    }

    this.db
      .prepare(
        `INSERT INTO delivery_zones
           (id, name, fee_cents, promised_minutes, active, updated_by, updated_at)
         VALUES (?, 'General', ?, 30, 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           fee_cents = excluded.fee_cents,
           active = excluded.active,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run("dz-general", toCents(settings.deliveryFee), LEGACY_ACTOR, this.timestamp);
  }

  private upsertSetting(key: string, category: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value, category, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           category = excluded.category,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), category, LEGACY_ACTOR, this.timestamp);
  }

  private mapEmployees(): void {
    const insert = this.db.prepare(
      `INSERT INTO employees
         (id, name, role, pin_hash, active, rate_cents_per_hour, hire_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
    );
    for (const employee of this.state.employees) {
      insert.run(
        employee.id,
        employee.name,
        employee.role,
        employee.pinHash,
        employee.active === false ? 0 : 1,
        this.timestamp,
        this.timestamp,
      );
      this.employeeIds.add(employee.id);
      this.employeeByName.set(employee.name, employee.id);
      this.employeeByName.set(employee.name.toLowerCase(), employee.id);
    }
    const admin = this.state.employees.find(employee => employee.role === "admin");
    this.fallbackEmployeeId = admin?.id ?? this.state.employees[0]!.id;
  }

  private mapCategoriesAndProducts(): void {
    const categories = new Map<string, { id: string; station: "kitchen" | "bar" }>();
    this.state.products.forEach((product, index) => {
      const categoryName = product.category.trim();
      if (!categories.has(categoryName)) {
        const id = randomUUID();
        this.db
          .prepare(
            `INSERT INTO categories
               (id, name, station, sort_order, active, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(id, categoryName, product.station, index, LEGACY_ACTOR, this.timestamp);
        categories.set(categoryName, { id, station: product.station });
      }
    });

    const insertProduct = this.db.prepare(
      `INSERT INTO products
         (id, sku, name, category_id, sellable, ingredient, track_stock, station_override,
          price_cents, cost_cents, min_stock, emoji, active, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const product of this.state.products) {
      const category = categories.get(product.category.trim())!;
      const sellable = product.type === "sellable" ? 1 : 0;
      const ingredient = product.type === "ingredient" ? 1 : 0;
      insertProduct.run(
        product.id,
        product.sku,
        product.name,
        category.id,
        sellable,
        ingredient,
        product.station !== category.station ? product.station : null,
        toCents(product.price),
        toCents(product.cost),
        Math.max(0, Math.round(product.minStock)),
        product.emoji || "🍽️",
        product.active === false ? 0 : 1,
        LEGACY_ACTOR,
        this.timestamp,
      );
      this.productCategory.set(product.id, { categoryId: category.id, station: product.station });
    }
  }

  private mapRecipes(): void {
    const recipeQuantities = new Map<string, { productId: string; ingredientId: string; qty: number }>();
    for (const product of this.state.products) {
      for (const line of product.recipe) {
        const key = `${product.id}\u0000${line.ingredientId}`;
        const existing = recipeQuantities.get(key);
        if (existing) existing.qty += line.qty;
        else {
          recipeQuantities.set(key, {
            productId: product.id,
            ingredientId: line.ingredientId,
            qty: line.qty,
          });
        }
      }
    }
    const insert = this.db.prepare(
      "INSERT INTO recipes (id, product_id, ingredient_id, qty) VALUES (?, ?, ?, ?)",
    );
    for (const recipe of Array.from(recipeQuantities.values())) {
      insert.run(randomUUID(), recipe.productId, recipe.ingredientId, recipe.qty);
    }
  }

  private mapTables(): void {
    const zones = new Map<string, { id: string; nextNumber: number }>();
    const insertZone = this.db.prepare(
      `INSERT INTO zones
         (id, name, profile_id, layout_json, active, updated_by, updated_at)
       VALUES (?, ?, ?, NULL, 1, ?, ?)`,
    );
    const insertTable = this.db.prepare(
      `INSERT INTO tables
         (id, zone_id, number, name, capacity, position_x, position_y, active, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, ?)`,
    );
    for (const table of this.state.tables) {
      const zoneName = table.zone.trim();
      let zone = zones.get(zoneName);
      if (!zone) {
        zone = { id: randomUUID(), nextNumber: 1 };
        zones.set(zoneName, zone);
        insertZone.run(zone.id, zoneName, this.profile, LEGACY_ACTOR, this.timestamp);
      }
      const number = String(zone.nextNumber++);
      insertTable.run(
        table.id,
        zone.id,
        number,
        table.name,
        Math.max(1, Math.round(table.capacity)),
        LEGACY_ACTOR,
        this.timestamp,
      );
      this.tableIds.add(table.id);
    }
  }

  private mapShifts(): void {
    const insert = this.db.prepare(
      `INSERT INTO shifts
         (id, code, opened_by, opened_at, opening_float_cents, status, closed_at,
          counted_cash_cents, expected_cash_cents, difference_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const shift of this.state.shifts) {
      const countedCents = shift.countedCash == null ? null : toCents(shift.countedCash);
      const differenceCents = shift.difference == null ? null : toCents(shift.difference);
      const expectedCents =
        countedCents !== null && differenceCents !== null
          ? countedCents - differenceCents
          : null;
      insert.run(
        shift.id,
        shift.code,
        resolveEmployeeId(this.employeeIds, this.fallbackEmployeeId, shift.openedBy),
        shift.openedAt,
        toCents(shift.openingFloat),
        shift.status,
        shift.closedAt ?? null,
        countedCents,
        expectedCents,
        differenceCents,
      );
    }
  }

  private findShiftForSale(createdAt: string): string | null {
    let match: LegacyShift | null = null;
    for (const shift of this.state.shifts) {
      const withinOpen = createdAt >= shift.openedAt;
      const withinClose = !shift.closedAt || createdAt <= shift.closedAt;
      if (!withinOpen || !withinClose) continue;
      if (!match || shift.openedAt > match.openedAt) match = shift;
    }
    return match?.id ?? null;
  }

  private mapSales(): void {
    const insertSale = this.db.prepare(
      `INSERT INTO sales
         (id, code, shift_id, subtotal_cents, tax_cents, total_cents, cost_cents,
          service_fee_cents, payment_method, employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    );
    const insertPayment = this.db.prepare(
      `INSERT INTO sale_payments (id, sale_id, method, amount_cents, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const sale of this.state.sales) {
      insertSale.run(
        sale.id,
        sale.code,
        this.findShiftForSale(sale.createdAt),
        toCents(sale.subtotal),
        toCents(sale.tax),
        toCents(sale.total),
        toCents(sale.cost),
        sale.paymentMethod,
        resolveEmployeeId(this.employeeIds, this.fallbackEmployeeId, sale.employeeId),
        sale.createdAt,
      );
      for (const orderId of sale.orderIds) this.saleByOrder.set(orderId, sale.id);
      this.insertSalePayments(insertPayment, sale);
    }
  }

  private insertSalePayments(
    insertPayment: ReturnType<SqliteDb["prepare"]>,
    sale: LegacySale,
  ): void {
    const payments =
      sale.payments.length > 0
        ? sale.payments
        : [
            {
              method:
                sale.paymentMethod === "mixed"
                  ? ("cash" as const)
                  : (sale.paymentMethod as "cash" | "card" | "transfer"),
              amount: sale.total,
              label: undefined,
            },
          ];
    for (const payment of payments) {
      const amountCents = toCents(payment.amount);
      if (amountCents <= 0) continue;
      insertPayment.run(
        randomUUID(),
        sale.id,
        payment.method,
        amountCents,
        payment.label?.trim() || null,
        sale.createdAt,
      );
    }
  }

  private mapDeliveries(): void {
    const insert = this.db.prepare(
      `INSERT INTO deliveries
         (id, code, type, customer_name, phone, address, zone_id, status, courier_id,
          fee_cents, promised_at, payment_status, payment_method, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    );
    for (const delivery of this.state.deliveries) {
      insert.run(
        delivery.id,
        delivery.code,
        delivery.type,
        delivery.customerName,
        delivery.phone?.trim() || "Sin teléfono",
        delivery.address?.trim() || "Retiro en local",
        delivery.status,
        delivery.courierId &&
          this.employeeIds.has(delivery.courierId)
          ? delivery.courierId
          : null,
        toCents(delivery.fee),
        delivery.paymentStatus,
        delivery.paymentMethod ?? null,
        delivery.createdAt,
        delivery.createdAt,
      );
      this.deliveryIds.add(delivery.id);
    }
  }

  private resolveCreatedBy(createdBy: string): string {
    return (
      this.employeeByName.get(createdBy) ??
      this.employeeByName.get(createdBy.toLowerCase()) ??
      this.fallbackEmployeeId
    );
  }

  private mapOrders(): void {
    const insertOrder = this.db.prepare(
      `INSERT INTO orders
         (id, code, group_id, origin, station, status, status_seq, table_id, table_name,
          delivery_id, customer_name, note, cancel_reason, payment_status, payment_method,
          sale_id, paid_at, created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertItem = this.db.prepare(
      `INSERT INTO order_items
         (id, order_id, product_id, category_id, name, qty, unit_price_cents, unit_cost_cents,
          tax_rate_pct, station, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const order of this.state.orders) {
      const tableId = order.tableId && this.tableIds.has(order.tableId) ? order.tableId : null;
      const deliveryId =
        order.deliveryId && this.deliveryIds.has(order.deliveryId) ? order.deliveryId : null;
      insertOrder.run(
        order.id,
        order.code,
        order.groupId?.trim() || order.id,
        order.origin,
        order.station,
        order.status,
        tableId,
        order.tableName ?? null,
        deliveryId,
        order.customerName ?? "",
        order.note ?? "",
        order.paymentStatus,
        order.paymentMethod ?? null,
        this.saleByOrder.get(order.id) ?? null,
        order.paidAt ?? null,
        order.createdAt,
        this.resolveCreatedBy(order.createdBy),
        order.createdAt,
      );
      this.insertOrderItems(insertItem, order);
    }
  }

  private insertOrderItems(
    insertItem: ReturnType<SqliteDb["prepare"]>,
    order: LegacyOrder,
  ): void {
    for (const item of order.items) {
      const product = this.productCategory.get(item.productId);
      if (!product) throw new Error(`Producto legado ${item.productId} no encontrado.`);
      insertItem.run(
        randomUUID(),
        order.id,
        item.productId,
        product.categoryId,
        item.name,
        item.qty,
        toCents(item.price),
        toCents(item.cost),
        this.ivaRatePct,
        order.station,
        item.note ?? null,
        order.createdAt,
      );
    }
  }

  private mapInventoryMovements(): void {
    const insert = this.db.prepare(
      `INSERT INTO inventory_movements
         (id, product_id, product_name, type, qty, reason, resulting_stock, order_id,
          employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    );
    const productsWithMovements = new Set(
      this.state.inventoryMovements.map(movement => movement.productId),
    );
    // Oldest first so `v_product_stock` (created_at DESC, rowid DESC) picks the latest result.
    const ordered = this.state.inventoryMovements
      .map((movement, index) => ({ movement, index }))
      .sort(
        (a, b) =>
          a.movement.createdAt.localeCompare(b.movement.createdAt) || b.index - a.index,
      );
    for (const { movement } of ordered) {
      if (movement.qty === 0) throw new Error(`Movimiento ${movement.id} tiene cantidad cero.`);
      insert.run(
        movement.id,
        movement.productId,
        movement.productName,
        movement.type,
        movement.qty,
        movement.reason,
        movement.resultingStock,
        movement.employeeId || "system",
        movement.createdAt,
      );
    }
    for (const product of this.state.products) {
      if (productsWithMovements.has(product.id) || product.stock <= 0) continue;
      insert.run(
        randomUUID(),
        product.id,
        product.name,
        "in",
        product.stock,
        "Stock inicial",
        product.stock,
        "system",
        this.timestamp,
      );
    }
  }

  private mapCashMovements(): void {
    const insert = this.db.prepare(
      `INSERT INTO cash_movements
         (id, shift_id, type, amount_cents, reason, employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const movement of this.state.cashMovements) {
      insert.run(
        movement.id,
        movement.shiftId,
        movement.type,
        toCents(movement.amount),
        movement.reason,
        resolveEmployeeId(this.employeeIds, this.fallbackEmployeeId, movement.employeeId),
        movement.createdAt,
      );
    }
  }

  private mapAttendance(): void {
    const insert = this.db.prepare(
      `INSERT INTO attendance
         (id, employee_id, employee_name, check_in, check_out, note, closed_by)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    );
    for (const entry of this.state.attendance) {
      insert.run(
        entry.id,
        resolveEmployeeId(this.employeeIds, this.fallbackEmployeeId, entry.employeeId),
        entry.employeeName,
        entry.checkIn,
        entry.checkOut ?? null,
      );
    }
  }

  private mapAuditLog(): void {
    const services = new Map<string, ReturnType<typeof createAuditService>>();
    for (const entry of this.state.audit) {
      let service = services.get(entry.actor);
      if (!service) {
        service = createAuditService(this.db, {
          actorId: LEGACY_ACTOR,
          actorName: entry.actor,
        });
        services.set(entry.actor, service);
      }
      service.record({
        module: "legacy",
        entity: "legacy_state",
        action: entry.event,
        detail: entry.detail,
        createdAt: entry.createdAt || this.timestamp,
      });
    }
  }

  private mapSequences(): void {
    const values: Record<"order" | "delivery" | "sale" | "shift" | "event", number> = {
      order: this.state.counters.order,
      delivery: this.state.counters.delivery,
      sale: this.state.counters.sale,
      shift: this.state.counters.shift,
      event: 0,
    };
    for (const [name, value] of Object.entries(values)) {
      this.db
        .prepare(
          `INSERT INTO sequences (name, value) VALUES (?, ?)
           ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
        )
        .run(name, Math.trunc(value));
    }
  }
}
