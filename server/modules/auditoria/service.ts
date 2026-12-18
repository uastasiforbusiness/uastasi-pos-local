/**
 * Módulo Auditoría — API pública (RT-12, RT-17).
 *
 * Registro append-only de quién hizo qué. Toda entrada pasa por
 * `redactSecrets` antes de tocar SQLite: `pin`, `pin_hash`, códigos de
 * activación y tokens nunca se escriben en `audit_log` (`RN-AUD-06`).
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SqliteDb } from "../../db/sqlite";
import type { AuditEntry } from "../../../shared/types";
import { AuditEventEmitter, type FraudAlertSeverity } from "./events";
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

export type AuditoriaErrorCode = "RETENTION_BELOW_MINIMUM" | "INVALID_INPUT";

export class AuditoriaError extends Error {
  constructor(
    readonly code: AuditoriaErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "AuditoriaError";
  }
}

export const REDACTED_VALUE = "[REDACTED]";
export const RETENTION_MINIMUM_DAYS = 365;

/** Validación Zod de la retención mínima (`P-26`, `RN-AUD-02`, `ESP-CFG-85`). */
export const RetentionDaysSchema = z
  .number()
  .int()
  .min(RETENTION_MINIMUM_DAYS, "La retención mínima es de 365 días.");

export function parseRetentionDays(days: unknown): number {
  const parsed = RetentionDaysSchema.safeParse(days);
  if (!parsed.success) {
    throw new AuditoriaError("RETENTION_BELOW_MINIMUM", "La retención mínima es de 365 días.");
  }
  return parsed.data;
}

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

const SECRET_PAIR_PATTERN =
  /(?<![A-Za-z0-9])(pin_hash|pinhash|activation_code|activationcode|pin|token|password|secret)\s*[:=]\s*["']?[^"',\s}]+["']?/gi;
const SECRET_WORD_PATTERN =
  /(?<![A-Za-z0-9])(pin_hash|pinhash|activation_code|activationcode|pin|token|password|secret)(?![A-Za-z0-9])/gi;

function scrubSensitiveText(value: string): string {
  return value.replace(SECRET_PAIR_PATTERN, REDACTED_VALUE).replace(SECRET_WORD_PATTERN, REDACTED_VALUE);
}

function isForbiddenExportKey(key: string): boolean {
  const normalized = normalizedKey(key);
  return (
    isSensitiveAuditKey(key) ||
    normalized.startsWith("pin") ||
    normalized.includes("token") ||
    normalized.includes("activation") ||
    normalized.includes("password") ||
    normalized.includes("secret") ||
    normalized.includes("credential")
  );
}

/** Elimina claves sensibles y limpia texto libre antes de exportar o archivar. */
function sanitizeForExport(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(item => sanitizeForExport(item));
  if (typeof value === "object") {
    const sanitized: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (isForbiddenExportKey(key)) continue;
      sanitized[key] = sanitizeForExport(nested);
    }
    return sanitized;
  }
  if (typeof value === "string") return scrubSensitiveText(value);
  return value;
}

function parseAuditJson(value: string | null): unknown {
  if (value === null || value === "") return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return scrubSensitiveText(value);
  }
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

  list(filter: AuditFilterInput = {}): AuditLogRow[] {
    return this.repo.list(normalizeAuditFilter(filter));
  }
}

export type AuditListFilter = {
  actorId?: string;
  module?: string;
  action?: string;
  entityType?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
};

export type AuditFilterInput = AuditListFilter & {
  actor?: string;
  actor_id?: string;
  entity?: string;
  entity_type?: string;
  page?: number;
  pageSize?: number;
  filters?: AuditFilterInput;
};

function normalizeDateBound(value: string | undefined, endOfDay: boolean): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}${endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z"}`;
  }
  return trimmed;
}

/** Acepta filtros planos o anidados en `filters`, con alias snake_case/camelCase. */
export function normalizeAuditFilter(input: AuditFilterInput = {}): AuditListFilter {
  const nested = input.filters ?? {};
  const pickString = (top: string | undefined, inner: string | undefined): string | undefined => {
    const value = (top ?? inner)?.trim();
    return value ? value : undefined;
  };
  const actorId = pickString(input.actorId ?? input.actor_id ?? input.actor, nested.actorId ?? nested.actor_id ?? nested.actor);
  const module = pickString(input.module, nested.module);
  const action = pickString(input.action, nested.action);
  const entityType = pickString(
    input.entityType ?? input.entity_type ?? input.entity,
    nested.entityType ?? nested.entity_type ?? nested.entity,
  );
  const limit = input.limit ?? nested.limit ?? input.pageSize ?? nested.pageSize;
  const page = input.page ?? nested.page;
  const offset = input.offset ?? nested.offset ?? (page && limit ? (page - 1) * limit : undefined);
  return {
    ...(actorId ? { actorId } : {}),
    ...(module ? { module } : {}),
    ...(action ? { action } : {}),
    ...(entityType ? { entityType } : {}),
    ...(normalizeDateBound(input.from ?? nested.from, false)
      ? { from: normalizeDateBound(input.from ?? nested.from, false) }
      : {}),
    ...(normalizeDateBound(input.to ?? nested.to, true) ? { to: normalizeDateBound(input.to ?? nested.to, true) } : {}),
    ...(typeof limit === "number" ? { limit } : {}),
    ...(typeof offset === "number" ? { offset } : {}),
  };
}

export function toAuditEntry(row: AuditLogRow): AuditEntry {
  return {
    id: row.id,
    createdAt: row.created_at,
    actorId: row.actor_id,
    actorName: row.actor_name,
    module: row.module,
    entity: row.entity,
    entityId: row.entity_id,
    action: row.action,
    detail: row.detail,
    previousValue: row.previous_value,
    newValue: row.new_value,
    reason: row.reason,
    commandId: row.command_id,
    deviceId: row.device_id,
    ip: row.ip,
  };
}

/** Proyección de lectura camelCase de `audit_log` (sin mutar ni auditar la lectura). */
export function listAuditEntries(db: SqliteDb, filter: AuditFilterInput = {}): AuditEntry[] {
  return new AuditRepo(db).list(normalizeAuditFilter(filter)).map(toAuditEntry);
}

function buildExportDetail(entry: AuditEntry): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    detail: entry.detail,
    previousValue: parseAuditJson(entry.previousValue),
    newValue: parseAuditJson(entry.newValue),
    reason: entry.reason,
    actorId: entry.actorId,
    commandId: entry.commandId,
    deviceId: entry.deviceId,
    ip: entry.ip,
  };
  return sanitizeForExport(raw) as Record<string, unknown>;
}

const CSV_COLUMNS = [
  "timestamp",
  "actor",
  "action",
  "module",
  "entity_type",
  "entity_id",
  "detail_json",
] as const;

/**
 * Exporta las entradas filtradas a CSV data-URI, sin secretos (`RN-AUD-06`).
 * Formato estable: timestamp, actor, action, module, entity_type, entity_id,
 * detail_json. `detail_json` incluye valores anterior/nuevo ya redactados.
 */
export function exportAuditCsv(
  db: SqliteDb,
  filter: AuditFilterInput = {},
): { fileUrl: string; fileName: string; count: number; csv: string } {
  const normalized = normalizeAuditFilter(filter);
  const entries = listAuditEntries(db, { ...normalized, limit: normalized.limit ?? 1000 });
  const escapeCsv = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [
    CSV_COLUMNS.join(","),
    ...entries.map(entry =>
      [
        entry.createdAt,
        entry.actorName,
        entry.action,
        entry.module,
        entry.entity,
        entry.entityId ?? "",
        scrubSensitiveText(JSON.stringify(buildExportDetail(entry))),
      ]
        .map(escapeCsv)
        .join(","),
    ),
  ];
  const csv = lines.join("\n");
  return {
    fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
    fileName: "audit-export.csv",
    count: entries.length,
    csv,
  };
}

/* -------------------------------------------------------------------------- */
/* Archivo histórico (`archive/audit-YYYYMM.jsonl`, job post-piloto F3-06b)   */
/* -------------------------------------------------------------------------- */

export const AUDIT_ARCHIVE_DIRECTORY = "archive";

/** Estructura definida del archivo append-only por mes (job post-piloto). */
export function auditArchiveFileName(createdAt: string | Date): string {
  const date = typeof createdAt === "string" ? new Date(createdAt) : createdAt;
  if (Number.isNaN(date.getTime())) {
    throw new AuditoriaError("INVALID_INPUT", "Fecha inválida para archivo de auditoría.");
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `audit-${date.getUTCFullYear()}${month}.jsonl`;
}

export function auditArchiveRelativePath(createdAt: string | Date): string {
  return `${AUDIT_ARCHIVE_DIRECTORY}/${auditArchiveFileName(createdAt)}`;
}

/** Línea JSONL redactada y referenciable al `id` original de `audit_log`. */
export function buildAuditArchiveLine(row: AuditLogRow): string {
  const entry = toAuditEntry(row);
  const record = sanitizeForExport({
    id: entry.id,
    timestamp: entry.createdAt,
    actor: entry.actorName,
    actor_id: entry.actorId,
    action: entry.action,
    module: entry.module,
    entity_type: entry.entity,
    entity_id: entry.entityId,
    detail_json: buildExportDetail(entry),
  });
  return scrubSensitiveText(JSON.stringify(record));
}

/* -------------------------------------------------------------------------- */
/* Señales de fraude (RN-AUD-03, consulta directa F3-06)                      */
/* -------------------------------------------------------------------------- */

export type FraudThresholds = {
  /** Diferencia absoluta en centavos que dispara alerta (100 MXN). */
  cashDifferenceCents: number;
  /** Porcentaje de diferencia sobre el efectivo esperado. */
  cashDifferencePercent: number;
  /** Unidades negativas de un ajuste de inventario. */
  inventoryNegativeUnits: number;
  /** Descuento absoluto en centavos (50 MXN). */
  discountCents: number;
  /** Porcentaje de descuento sobre el total de la venta. */
  discountPercent: number;
  /** Cancelaciones del mismo actor dentro del rango. */
  repeatedCancellations: number;
  /** Ajustes negativos del mismo actor dentro del rango. */
  repeatedInventoryAdjustments: number;
  /** Descuentos del mismo actor dentro del rango. */
  repeatedDiscounts: number;
};

export const FRAUD_THRESHOLDS: FraudThresholds = {
  cashDifferenceCents: 10_000,
  cashDifferencePercent: 5,
  inventoryNegativeUnits: 10,
  discountCents: 5_000,
  discountPercent: 20,
  repeatedCancellations: 3,
  repeatedInventoryAdjustments: 3,
  repeatedDiscounts: 3,
};

export type FraudSignal = {
  id: string;
  type: string;
  severity: FraudAlertSeverity;
  title: string;
  description: string;
  actorId: string;
  actorName: string;
  entryIds: string[];
  createdAt: string;
  metadata: Record<string, unknown>;
};

export type FraudSignalOptions = {
  from?: string;
  to?: string;
  thresholds?: Partial<FraudThresholds>;
};

const SUSPICIOUS_CANCELLATION_KEYWORDS = [
  "prueba",
  "test",
  "error",
  "equivoc",
  "cortesia",
  "cortesía",
  "ajuste",
  "sin cargo",
  "gratis",
  "duplicad",
  "temporal",
  "sospech",
  "fraude",
  "raro",
  "sin motivo",
  "n/a",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickNumber(
  record: Record<string, unknown> | null,
  predicate: (normalized: string) => boolean,
): number | undefined {
  if (!record) return undefined;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "number" && Number.isFinite(value) && predicate(normalizedKey(key))) {
      return value;
    }
  }
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") {
      const nested = pickNumber(Array.isArray(value) ? null : (value as Record<string, unknown>), predicate);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function hasMatchingKey(record: Record<string, unknown> | null, predicate: (normalized: string) => boolean): boolean {
  if (!record) return false;
  for (const [key, value] of Object.entries(record)) {
    if (predicate(normalizedKey(key))) return true;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (hasMatchingKey(value as Record<string, unknown>, predicate)) return true;
    }
  }
  return false;
}

function makeSignal(
  type: string,
  severity: FraudAlertSeverity,
  title: string,
  description: string,
  rows: AuditLogRow[],
  metadata: Record<string, unknown>,
): FraudSignal {
  const ordered = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const first = ordered[0]!;
  return {
    id: `fraud:${type}:${first.id}`,
    type,
    severity,
    title,
    description,
    actorId: first.actor_id,
    actorName: first.actor_name,
    entryIds: ordered.map(row => row.id),
    createdAt: ordered[ordered.length - 1]?.created_at ?? first.created_at,
    metadata,
  };
}

function discountAmounts(record: Record<string, unknown> | null): {
  cents?: number;
  percent?: number;
  totalCents?: number;
} {
  const isPercentKey = (key: string) =>
    key.includes("percent") || key.includes("porcent") || key.includes("pct");
  const cents = pickNumber(
    record,
    key =>
      ((key.includes("discount") || key.includes("descuento")) && !isPercentKey(key) &&
        (key.includes("cent") || key === "discount" || key === "descuento" || key.endsWith("amount"))) ||
      ["amountcents", "amount", "montocents", "monto"].includes(key),
  );
  const percent = pickNumber(
    record,
    key =>
      ((key.includes("discount") || key.includes("descuento")) && isPercentKey(key)) ||
      ["percent", "percentage", "porcentaje"].includes(key),
  );
  const totalCents = pickNumber(
    record,
    key =>
      (key.includes("total") || key.includes("subtotal")) &&
      (key.includes("cent") || key === "total" || key === "subtotal"),
  );
  return { cents, percent, totalCents };
}

/**
 * Señales de fraude calculadas en vivo sobre `audit_log` (sin mutar datos).
 * Cada señal incluye `entryIds` con las entradas que la sustentan.
 */
export function fraudSignals(db: SqliteDb, options: FraudSignalOptions = {}): FraudSignal[] {
  const thresholds: FraudThresholds = { ...FRAUD_THRESHOLDS, ...(options.thresholds ?? {}) };
  const normalized = normalizeAuditFilter({ from: options.from, to: options.to });
  const rows = new AuditRepo(db).list({
    ...(normalized.from ? { from: normalized.from } : {}),
    ...(normalized.to ? { to: normalized.to } : {}),
    limit: 100_000,
  });
  const signals: FraudSignal[] = [];

  const cancellationsByActor = new Map<string, AuditLogRow[]>();
  const negativeAdjustmentsByActor = new Map<string, AuditLogRow[]>();
  for (const row of rows) {
    if (row.module !== "comandas" || row.action !== "status") continue;
    const record = asRecord(parseAuditJson(row.new_value));
    if (record?.status !== "cancelled") continue;
    const group = cancellationsByActor.get(row.actor_id) ?? [];
    group.push(row);
    cancellationsByActor.set(row.actor_id, group);
    const reason = `${row.reason ?? ""} ${typeof record.reason === "string" ? record.reason : ""}`.trim();
    if (SUSPICIOUS_CANCELLATION_KEYWORDS.some(keyword => reason.toLowerCase().includes(keyword))) {
      signals.push(
        makeSignal(
          "cancellation_suspicious_reason",
          "high",
          "Cancelación con motivo sospechoso",
          `El usuario ${row.actor_name} canceló una comanda con motivo atípico: "${reason}".`,
          [row],
          { reason, orderEntityId: row.entity_id, commandId: row.command_id },
        ),
      );
    }
  }
  for (const [actorId, group] of Array.from(cancellationsByActor.entries())) {
    if (group.length < thresholds.repeatedCancellations) continue;
    signals.push(
      makeSignal(
        "cancellation_frequent_actor",
        group.length >= thresholds.repeatedCancellations * 2 ? "critical" : "high",
        "Cancelaciones frecuentes del mismo empleado",
        `${group[0]!.actor_name} acumuló ${group.length} cancelaciones en el periodo.`,
        group,
        { actorId, count: group.length, threshold: thresholds.repeatedCancellations },
      ),
    );
  }

  for (const row of rows) {
    if (row.module === "caja" && row.action === "close") {
      const record = asRecord(parseAuditJson(row.new_value));
      const differenceCents = pickNumber(
        record,
        key => key === "differencecents" || key === "difference" || key.includes("difference") || key.includes("diferencia"),
      );
      const expectedCents =
        pickNumber(
          record,
          key => (key.includes("expected") || key.includes("esperado")) && !key.includes("difference"),
        ) ?? 0;
      if (differenceCents === undefined) continue;
      const absolute = Math.abs(differenceCents);
      const exceedsCents = absolute > thresholds.cashDifferenceCents;
      const exceedsPercent =
        expectedCents > 0 && absolute * 100 > expectedCents * thresholds.cashDifferencePercent;
      if (!exceedsCents && !exceedsPercent) continue;
      const severity: FraudAlertSeverity =
        absolute > thresholds.cashDifferenceCents * 2 ||
        (expectedCents > 0 && absolute * 100 > expectedCents * thresholds.cashDifferencePercent * 2)
          ? "high"
          : "medium";
      signals.push(
        makeSignal(
          "cash_difference",
          severity,
          "Diferencia de caja fuera de umbral",
          `${row.actor_name} cerró el turno ${row.entity_id ?? ""} con diferencia de ${differenceCents} centavos (esperado ${expectedCents}).`,
          [row],
          {
            shiftId: row.entity_id,
            differenceCents,
            expectedCents,
            thresholdCents: thresholds.cashDifferenceCents,
            thresholdPercent: thresholds.cashDifferencePercent,
          },
        ),
      );
    }

    if (row.module === "inventario" && row.action === "adjustment") {
      const record = asRecord(parseAuditJson(row.new_value));
      let qty = pickNumber(
        record,
        key => key === "qty" || key === "quantity" || key === "cantidad" || key === "delta" || key === "change",
      );
      if (qty === undefined) {
        const previousRecord = asRecord(parseAuditJson(row.previous_value));
        const previousStock = pickNumber(previousRecord, key => key === "stock" || key === "resultingstock");
        const newStock = pickNumber(record, key => key === "stock" || key === "resultingstock");
        if (previousStock !== undefined && newStock !== undefined) qty = newStock - previousStock;
      }
      if (qty === undefined || qty >= 0) continue;
      const negativeUnits = Math.abs(qty);
      const group = negativeAdjustmentsByActor.get(row.actor_id) ?? [];
      group.push(row);
      negativeAdjustmentsByActor.set(row.actor_id, group);
      if (negativeUnits >= thresholds.inventoryNegativeUnits) {
        signals.push(
          makeSignal(
            "inventory_negative_adjustment",
            negativeUnits >= thresholds.inventoryNegativeUnits * 2 ? "high" : "medium",
            "Ajuste negativo grande de inventario",
            `${row.actor_name} registró un ajuste de inventario de ${qty} unidades en ${row.entity_id ?? "producto"}.`,
            [row],
            {
              qty,
              negativeUnits,
              productEntityId: row.entity_id,
              reason: row.reason,
              thresholdUnits: thresholds.inventoryNegativeUnits,
            },
          ),
        );
      }
    }
  }
  for (const [actorId, group] of Array.from(negativeAdjustmentsByActor.entries())) {
    if (group.length < thresholds.repeatedInventoryAdjustments) continue;
    signals.push(
      makeSignal(
        "inventory_frequent_negative_adjustment",
        "high",
        "Ajustes negativos frecuentes por empleado",
        `${group[0]!.actor_name} registró ${group.length} ajustes negativos de inventario en el periodo.`,
        group,
        { actorId, count: group.length, threshold: thresholds.repeatedInventoryAdjustments },
      ),
    );
  }

  const discountRows: AuditLogRow[] = [];
  for (const row of rows) {
    const newRecord = asRecord(parseAuditJson(row.new_value));
    const previousRecord = asRecord(parseAuditJson(row.previous_value));
    const discountByText = /discount|descuento/i.test(
      `${row.action} ${row.entity} ${row.detail ?? ""}`,
    );
    const discountByKey =
      hasMatchingKey(newRecord, key => key.includes("discount") || key.includes("descuento")) ||
      hasMatchingKey(previousRecord, key => key.includes("discount") || key.includes("descuento"));
    if (!discountByText && !discountByKey) continue;
    discountRows.push(row);
    const fromNew = discountAmounts(newRecord);
    const fromPrevious = discountAmounts(previousRecord);
    const cents = fromNew.cents ?? fromPrevious.cents;
    const percent = fromNew.percent ?? fromPrevious.percent;
    const totalCents = fromNew.totalCents ?? fromPrevious.totalCents;
    const exceedsCents = cents !== undefined && cents > thresholds.discountCents;
    const exceedsPercent =
      (percent !== undefined && percent > thresholds.discountPercent) ||
      (cents !== undefined &&
        totalCents !== undefined &&
        totalCents > 0 &&
        cents * 100 > totalCents * thresholds.discountPercent);
    if (!exceedsCents && !exceedsPercent) continue;
    const computedPercent =
      percent ?? (cents !== undefined && totalCents && totalCents > 0 ? (cents / totalCents) * 100 : undefined);
    signals.push(
      makeSignal(
        "discount_anomalous",
        exceedsCents && exceedsPercent ? "high" : "medium",
        "Descuento anómalo",
        `${row.actor_name} aplicó un descuento fuera de umbral en ${row.entity_id ?? "venta"}.`,
        [row],
        {
          discountCents: cents,
          discountPercent: computedPercent,
          totalCents,
          thresholdCents: thresholds.discountCents,
          thresholdPercent: thresholds.discountPercent,
          reason: row.reason,
        },
      ),
    );
  }
  const discountsByActor = new Map<string, AuditLogRow[]>();
  for (const row of discountRows) {
    const group = discountsByActor.get(row.actor_id) ?? [];
    group.push(row);
    discountsByActor.set(row.actor_id, group);
  }
  for (const [actorId, group] of Array.from(discountsByActor.entries())) {
    if (group.length < thresholds.repeatedDiscounts) continue;
    signals.push(
      makeSignal(
        "discount_frequent_actor",
        "high",
        "Descuentos frecuentes del mismo empleado",
        `${group[0]!.actor_name} acumuló ${group.length} descuentos en el periodo.`,
        group,
        { actorId, count: group.length, threshold: thresholds.repeatedDiscounts },
      ),
    );
  }

  return signals.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Compatibilidad con el contrato previo: delega a la consulta de señales. */
export function listFraudAlerts(db?: SqliteDb, options: FraudSignalOptions = {}): FraudSignal[] {
  return db ? fraudSignals(db, options) : [];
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
