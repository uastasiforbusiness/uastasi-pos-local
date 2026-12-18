/**
 * Repositorio privado de `audit_log` (módulo Auditoría, RT-11, RT-12).
 *
 * Append-only: expone inserción y lectura, nunca `UPDATE` ni `DELETE`
 * (`RN-AUD-05`). Comparte la conexión SQLite del llamador para escribir en la
 * misma transacción que la mutación auditada (`ESP-CFG-102`).
 */

import type { SQLInputValue } from "node:sqlite";
import type { SqliteDb } from "../../db/sqlite";
import { AUDIT_LOG_DDL, AUDIT_LOG_INDEXES, type AuditLogRow } from "./schema";

export type Clock = () => Date;

export type NewAuditLogRow = Omit<AuditLogRow, "created_at"> & { created_at?: string };

const SELECT_COLUMNS = `id, created_at, actor_id, actor_name, module, entity, entity_id, action, detail, previous_value, new_value, reason, command_id, device_id, ip`;

export class AuditRepo {
  constructor(
    private readonly db: SqliteDb,
    private readonly clock: Clock = () => new Date(),
  ) {}

  ensureSchema(): void {
    this.db.exec(AUDIT_LOG_DDL);
    for (const statement of AUDIT_LOG_INDEXES) this.db.exec(statement);
  }

  insert(entry: NewAuditLogRow): AuditLogRow {
    const row: AuditLogRow = { ...entry, created_at: entry.created_at ?? this.clock().toISOString() };
    this.db
      .prepare(
        `INSERT INTO audit_log (${SELECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.created_at,
        row.actor_id,
        row.actor_name,
        row.module,
        row.entity,
        row.entity_id,
        row.action,
        row.detail,
        row.previous_value,
        row.new_value,
        row.reason,
        row.command_id,
        row.device_id,
        row.ip,
      );
    return row;
  }

  getById(id: string): AuditLogRow | undefined {
    return this.db.prepare(`SELECT ${SELECT_COLUMNS} FROM audit_log WHERE id = ?`).get(id) as
      | AuditLogRow
      | undefined;
  }

  list(
    filter: {
      module?: string;
      actorId?: string;
      action?: string;
      from?: string;
      to?: string;
      limit?: number;
    } = {},
  ): AuditLogRow[] {
    const conditions: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.module) {
      conditions.push("module = ?");
      params.push(filter.module);
    }
    if (filter.actorId) {
      conditions.push("actor_id = ?");
      params.push(filter.actorId);
    }
    if (filter.action) {
      conditions.push("action = ?");
      params.push(filter.action);
    }
    if (filter.from) {
      conditions.push("created_at >= ?");
      params.push(filter.from);
    }
    if (filter.to) {
      conditions.push("created_at <= ?");
      params.push(filter.to);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
    params.push(limit);
    return this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM audit_log${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as AuditLogRow[];
  }
}
