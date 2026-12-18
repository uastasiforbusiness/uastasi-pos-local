/**
 * Repositorio privado del módulo Acceso y Sesiones (RT-11, RT-12).
 *
 * Solo `service.ts` de este mismo módulo puede importarlo. Persiste sesiones en
 * SQLite para que sobrevivan reinicios (`RN-SES-03`); solo guarda el hash del
 * token, nunca el token en claro.
 */

import type { SqliteDb } from "../../db/sqlite";
import { ACCESO_DDL, type SessionRow } from "./schema";

const SESSION_COLUMNS =
  "token_hash, employee_id, device_id, idle_minutes, created_at, last_seen_at, expires_at, revoked_at, revoked_reason";

export class AccesoRepo {
  constructor(private readonly db: SqliteDb) {}

  ensureSchema(): void {
    for (const statement of ACCESO_DDL) this.db.exec(statement);
  }

  insertSession(row: SessionRow): void {
    this.db
      .prepare(`INSERT INTO sessions (${SESSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        row.token_hash,
        row.employee_id,
        row.device_id,
        row.idle_minutes,
        row.created_at,
        row.last_seen_at,
        row.expires_at,
        row.revoked_at,
        row.revoked_reason,
      );
  }

  findByTokenHash(tokenHash: string): SessionRow | undefined {
    return this.db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE token_hash = ?`)
      .get(tokenHash) as SessionRow | undefined;
  }

  touchLastSeen(tokenHash: string, lastSeenAt: string): void {
    this.db
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?")
      .run(lastSeenAt, tokenHash);
  }

  revokeSession(tokenHash: string, revokedAt: string, revokedReason: string | null = null): boolean {
    const result = this.db
      .prepare(
        "UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .run(revokedAt, revokedReason, tokenHash);
    return Number(result.changes) > 0;
  }

  revokeAllActive(revokedAt: string, revokedReason: string | null = null): number {
    const result = this.db
      .prepare("UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE revoked_at IS NULL")
      .run(revokedAt, revokedReason);
    return Number(result.changes);
  }

  revokeSessionsByEmployee(employeeId: string, revokedAt: string, revokedReason: string | null = null): number {
    const result = this.db
      .prepare(
        "UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE employee_id = ? AND revoked_at IS NULL",
      )
      .run(revokedAt, revokedReason, employeeId);
    return Number(result.changes);
  }

  listActiveSessions(): SessionRow[] {
    return this.db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE revoked_at IS NULL ORDER BY created_at, token_hash`)
      .all() as SessionRow[];
  }

  listSessionsByEmployee(employeeId: string): SessionRow[] {
    return this.db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE employee_id = ? ORDER BY created_at DESC`)
      .all(employeeId) as SessionRow[];
  }
}
