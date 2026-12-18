/**
 * Módulo Auditoría — API pública (RT-12, RT-17).
 *
 * Registro append-only de quién hizo qué. Toda entrada pasa por
 * `redactSecrets` antes de tocar SQLite: `pin`, `pin_hash`, códigos de
 * activación y tokens nunca se escriben en `audit_log` (`RN-AUD-06`).
 */

import { randomUUID } from "node:crypto";
import type { SqliteDb } from "../../db/sqlite";
import { AuditEventEmitter } from "./events";
import { AuditRepo, type Clock } from "./repo";
import type { AuditLogRow } from "./schema";

export type AuditContext = {
  actorId: string;
  actorName: string;
  deviceId?: string | null;
  ip?: string | null;
};

export type AuditEntryInput = {
  module: string;
  entity: string;
  entityId?: string | null;
  action: string;
  detail?: string | null;
  previousValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
  commandId?: string | null;
  createdAt?: string;
};

export const REDACTED_VALUE = "[REDACTED]";

function normalizedKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/** Claves cuyo valor jamás debe persistirse en auditoría (`RN-AUD-06`). */
export function isSensitiveAuditKey(key: string): boolean {
  const normalized = normalizedKey(key);
  return (
    normalized === "pin" ||
    normalized === "pinhash" ||
    normalized === "pincode" ||
    normalized.includes("activationcode") ||
    normalized === "token" ||
    normalized.endsWith("token") ||
    normalized.includes("password") ||
    normalized.includes("secret") ||
    normalized === "authorization" ||
    normalized.endsWith("apikey") ||
    normalized.includes("credential")
  );
}

/** Copia profunda con los campos sensibles sustituidos por `[REDACTED]`. */
export function redactSecrets(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const items = value.map(item => redactSecrets(item, seen));
    seen.delete(value);
    return items;
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const redacted: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      redacted[key] = isSensitiveAuditKey(key) ? REDACTED_VALUE : redactSecrets(nested, seen);
    }
    seen.delete(value);
    return redacted;
  }
  return value;
}

/** Serializa un valor ya redactado para las columnas `previous_value`/`new_value`. */
export function serializeAuditValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const redacted = redactSecrets(value);
  if (typeof redacted === "string") {
    try {
      return JSON.stringify(redactSecrets(JSON.parse(redacted)));
    } catch {
      return redacted;
    }
  }
  return JSON.stringify(redacted);
}

export class AuditService {
  constructor(
    private readonly repo: AuditRepo,
    private readonly context: AuditContext,
    private readonly emitter?: AuditEventEmitter,
  ) {}

  record(input: AuditEntryInput): AuditLogRow {
    const row = this.repo.insert({
      id: randomUUID(),
      created_at: input.createdAt,
      actor_id: this.context.actorId,
      actor_name: this.context.actorName,
      module: input.module,
      entity: input.entity,
      entity_id: input.entityId ?? null,
      action: input.action,
      detail: input.detail ?? null,
      previous_value: serializeAuditValue(input.previousValue),
      new_value: serializeAuditValue(input.newValue),
      reason: input.reason ?? null,
      command_id: input.commandId ?? null,
      device_id: this.context.deviceId ?? null,
      ip: this.context.ip ?? null,
    });
    try {
      this.emitter?.entryRecorded({
        id: row.id,
        module: row.module,
        entity: row.entity,
        entityId: row.entity_id,
        action: row.action,
        actorId: row.actor_id,
        commandId: row.command_id,
        createdAt: row.created_at,
      });
    } catch {
      // Un listener de eventos no debe enmascarar la entrada ya persistida.
    }
    return row;
  }

  /** Intento rechazado (permiso, validación): queda con `action='denied'`. */
  recordDenied(input: Omit<AuditEntryInput, "action"> & { action?: string }): AuditLogRow {
    return this.record({ ...input, action: input.action ?? "denied" });
  }

  list(filter: { module?: string; actorId?: string; limit?: number } = {}): AuditLogRow[] {
    return this.repo.list(filter);
  }
}

/** Crea el servicio y garantiza que `audit_log` exista. */
export function createAuditService(
  db: SqliteDb,
  context: AuditContext,
  clock?: Clock,
  emitter?: AuditEventEmitter,
): AuditService {
  const repo = new AuditRepo(db, clock);
  repo.ensureSchema();
  return new AuditService(repo, context, emitter);
}

/** Crea el esquema de `audit_log` (usado por el runner de migraciones). */
export function ensureAuditSchema(db: SqliteDb): void {
  new AuditRepo(db).ensureSchema();
}
