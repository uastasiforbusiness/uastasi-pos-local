/**
 * Repositorio privado del módulo Mesas (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. El estado de mesa se
 * lee de la proyección `v_table_status` (derivada de Comandas, RN-MES-01);
 * este repo nunca escribe `orders`.
 */

import type { SqliteDb } from "../../db/sqlite";
import { MESAS_DDL, type TableRow, type ZoneRow } from "./schema";

const ZONE_COLUMNS = "id, name, profile_id, layout_json, sort_order, active, updated_by, updated_at";
const TABLE_COLUMNS =
  "id, zone_id, number, name, capacity, position_x, position_y, active, updated_by, updated_at";

export class MesasRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of MESAS_DDL) this.db.exec(statement);
  }

  /* ------------------------------------------------------------------ */
  /* Zonas                                                               */
  /* ------------------------------------------------------------------ */

  insertZone(row: ZoneRow): void {
    this.db
      .prepare(`INSERT INTO zones (${ZONE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.name,
        row.profile_id,
        row.layout_json,
        row.sort_order,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  updateZone(row: ZoneRow): void {
    this.db
      .prepare(
        `UPDATE zones SET name = ?, profile_id = ?, layout_json = ?, sort_order = ?, active = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.name,
        row.profile_id,
        row.layout_json,
        row.sort_order,
        row.active,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  getZone(id: string): ZoneRow | undefined {
    return this.db.prepare(`SELECT ${ZONE_COLUMNS} FROM zones WHERE id = ?`).get(id) as
      | ZoneRow
      | undefined;
  }

  listZones(options: { activeOnly?: boolean } = {}): ZoneRow[] {
    const where = options.activeOnly ? " WHERE active = 1" : "";
    return this.db
      .prepare(`SELECT ${ZONE_COLUMNS} FROM zones${where} ORDER BY sort_order, name`)
      .all() as ZoneRow[];
  }

  countActiveTables(zoneId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM tables WHERE zone_id = ? AND active = 1")
      .get(zoneId) as { count: number };
    return row.count;
  }

  /* ------------------------------------------------------------------ */
  /* Mesas                                                               */
  /* ------------------------------------------------------------------ */

  insertTable(row: TableRow): void {
    this.db
      .prepare(`INSERT INTO tables (${TABLE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.id,
        row.zone_id,
        row.number,
        row.name,
        row.capacity,
        row.position_x,
        row.position_y,
        row.active,
        row.updated_by,
        row.updated_at,
      );
  }

  updateTable(row: TableRow): void {
    this.db
      .prepare(
        `UPDATE tables SET zone_id = ?, number = ?, name = ?, capacity = ?, position_x = ?,
           position_y = ?, active = ?, updated_by = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        row.zone_id,
        row.number,
        row.name,
        row.capacity,
        row.position_x,
        row.position_y,
        row.active,
        row.updated_by,
        row.updated_at,
        row.id,
      );
  }

  getTable(id: string): TableRow | undefined {
    return this.db.prepare(`SELECT ${TABLE_COLUMNS} FROM tables WHERE id = ?`).get(id) as
      | TableRow
      | undefined;
  }

  getTableByNumber(zoneId: string, number: string): TableRow | undefined {
    return this.db
      .prepare(`SELECT ${TABLE_COLUMNS} FROM tables WHERE zone_id = ? AND number = ?`)
      .get(zoneId, number) as TableRow | undefined;
  }

  listTables(options: { zoneId?: string; activeOnly?: boolean } = {}): TableRow[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (options.zoneId) {
      conditions.push("zone_id = ?");
      params.push(options.zoneId);
    }
    if (options.activeOnly) conditions.push("active = 1");
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT ${TABLE_COLUMNS} FROM tables${where} ORDER BY zone_id, number`)
      .all(...params) as TableRow[];
  }

  /** Estado derivado de la mesa (`v_table_status`); nunca se persiste. */
  getTableStatus(tableId: string): string | undefined {
    const row = this.db
      .prepare("SELECT status FROM v_table_status WHERE table_id = ?")
      .get(tableId) as { status: string } | undefined;
    return row?.status;
  }

  listTableStatuses(): Array<{ tableId: string; status: string }> {
    const rows = this.db
      .prepare("SELECT table_id, status FROM v_table_status")
      .all() as Array<{ table_id: string; status: string }>;
    return rows.map(row => ({ tableId: row.table_id, status: row.status }));
  }

  /** Siguiente `seq` global del outbox (`sequences(name='event')`). */
  nextEventSeq(): number {
    this.db
      .prepare("INSERT INTO sequences (name, value) VALUES ('event', 0) ON CONFLICT(name) DO NOTHING")
      .run();
    this.db.prepare("UPDATE sequences SET value = value + 1 WHERE name = 'event'").run();
    const row = this.db.prepare("SELECT value FROM sequences WHERE name = 'event'").get() as {
      value: number;
    };
    return row.value;
  }
}
