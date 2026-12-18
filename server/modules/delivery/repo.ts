/**
 * Repositorio privado del módulo Delivery (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo.
 */

import type { SqliteDb } from "../../db/sqlite";
import {
  DELIVERY_DDL,
  type DeliveryRow,
  type DeliveryZoneRow,
} from "./schema";

const ZONE_COLUMNS = "id, name, fee_cents, promised_minutes, active, updated_by, updated_at";
const DELIVERY_COLUMNS =
  "id, code, type, customer_name, phone, address, zone_id, status, courier_id, fee_cents, promised_at, payment_status, payment_method, created_at, updated_at";

export type DeliveryFilter = {
  status?: string;
  courierId?: string;
  type?: string;
  limit?: number;
};

export class DeliveryRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of DELIVERY_DDL) this.db.exec(statement);
  }

  insertZone(row: DeliveryZoneRow): void {
    this.db
      .prepare(`INSERT INTO delivery_zones (${ZONE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.name,
        row.fee_cents,
        row.promised_minutes,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  updateZone(row: DeliveryZoneRow): void {
    this.db
      .prepare(
        `UPDATE delivery_zones SET name = ?, fee_cents = ?, promised_minutes = ?, active = ?,
           updated_by = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        row.name,
        row.fee_cents,
        row.promised_minutes,
        row.active,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  getZone(id: string): DeliveryZoneRow | undefined {
    return this.db
      .prepare(`SELECT ${ZONE_COLUMNS} FROM delivery_zones WHERE id = ?`)
      .get(id) as DeliveryZoneRow | undefined;
  }

  listZones(options: { activeOnly?: boolean } = {}): DeliveryZoneRow[] {
    const where = options.activeOnly ? " WHERE active = 1" : "";
    return this.db
      .prepare(`SELECT ${ZONE_COLUMNS} FROM delivery_zones${where} ORDER BY name`)
      .all() as DeliveryZoneRow[];
  }

  insertDelivery(row: DeliveryRow): void {
    this.db
      .prepare(
        `INSERT INTO deliveries (${DELIVERY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.code,
        row.type,
        row.customer_name,
        row.phone,
        row.address,
        row.zone_id,
        row.status,
        row.courier_id,
        row.fee_cents,
        row.promised_at,
        row.payment_status,
        row.payment_method,
        row.created_at,
        row.updated_at,
      );
  }

  updateDelivery(row: DeliveryRow): void {
    this.db
      .prepare(
        `UPDATE deliveries SET customer_name = ?, phone = ?, address = ?, zone_id = ?, status = ?,
           courier_id = ?, fee_cents = ?, promised_at = ?, payment_status = ?, payment_method = ?,
           updated_at = ? WHERE id = ?`,
      )
      .run(
        row.customer_name,
        row.phone,
        row.address,
        row.zone_id,
        row.status,
        row.courier_id,
        row.fee_cents,
        row.promised_at,
        row.payment_status,
        row.payment_method,
        row.updated_at,
        row.id,
      );
  }

  getDelivery(id: string): DeliveryRow | undefined {
    return this.db
      .prepare(`SELECT ${DELIVERY_COLUMNS} FROM deliveries WHERE id = ?`)
      .get(id) as DeliveryRow | undefined;
  }

  listDeliveries(filter: DeliveryFilter = {}): DeliveryRow[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter.status) {
      conditions.push("status = ?");
      params.push(filter.status);
    }
    if (filter.courierId) {
      conditions.push("courier_id = ?");
      params.push(filter.courierId);
    }
    if (filter.type) {
      conditions.push("type = ?");
      params.push(filter.type);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    params.push(String(limit));
    return this.db
      .prepare(`SELECT ${DELIVERY_COLUMNS} FROM deliveries${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as DeliveryRow[];
  }

  /** Incrementa y devuelve una secuencia (`sequences.name`). */
  nextSequence(name: "delivery" | "event"): number {
    this.db
      .prepare("INSERT INTO sequences (name, value) VALUES (?, 0) ON CONFLICT(name) DO NOTHING")
      .run(name);
    this.db.prepare("UPDATE sequences SET value = value + 1 WHERE name = ?").run(name);
    const row = this.db.prepare("SELECT value FROM sequences WHERE name = ?").get(name) as {
      value: number;
    };
    return row.value;
  }
}
