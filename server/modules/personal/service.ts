/**
 * Módulo Personal — API pública (RT-12).
 *
 * Dueño único de `employees` y `attendance` (RT-11). Custodia identidad, roles,
 * tarifa/hora en centavos y fichajes. El PIN se hashea con scrypt + sal
 * aleatoria por empleado (`RN-PER-01`) y jamás sale del servidor ni se escribe
 * en auditoría (`RN-PER-03`, `RN-AUD-06`). Autorización de negocio es de Acceso
 * (`RT-18`): Personal no decide permisos.
 *
 * TODO(F2-07): envolver los comandos en idempotencia (`processed_commands`)
 * cuando se aplique en el módulo; hoy `commandId` viaja al evento y la auditoría.
 */

import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import {
  ROLES,
  type Employee,
  type EventEnvelope,
  type Role,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { PersonalEventEmitter } from "./events";
import { PersonalRepo, type AttendanceFilter } from "./repo";
import type { AttendanceRow, EmployeeRow } from "./schema";

export type PersonalErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "ATTENDANCE_ALREADY_OPEN"
  | "PERMISSION_DENIED";

export class PersonalError extends Error {
  constructor(
    readonly code: PersonalErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "PersonalError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type PersonalMutationContext = {
  actorId: string;
  actorName: string;
  /** Rol resuelto por el guard de Acceso; Personal solo lo usa para correcciones. */
  actorRole?: Role;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
};

export type PersonalServiceOptions = {
  events?: PersonalEventEmitter;
};

export type AttendanceEntry = {
  id: string;
  employeeId: string;
  employeeName: string;
  checkIn: string;
  checkOut: string | null;
  note: string | null;
  closedBy: string | null;
};

export type CreateEmployeeInput = {
  name: string;
  role: Role | string;
  pin: string;
  rateCentsPerHour?: number;
  hireDate?: string | null;
  active?: boolean;
};

export type UpdateEmployeeInput = {
  id: string;
  name?: string;
  role?: Role | string;
  pin?: string;
  rateCentsPerHour?: number;
  hireDate?: string | null;
  active?: boolean;
};

export type ResetEmployeePinInput = {
  id: string;
  /** PIN nuevo opcional; si falta se genera uno aleatorio de 4 dígitos. */
  newPin?: string;
};

export type CorrectAttendanceInput = {
  id: string;
  checkIn?: string;
  checkOut?: string | null;
  note?: string | null;
  reason: string;
};

const PIN_PATTERN = /^\d{4}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEACTIVATION_NOTE = "cierre por baja de empleado";
const LOGOUT_NOTE = "Cierre de sesión";

function nowOf(context: { updatedAt?: string }): string {
  return context.updatedAt ?? new Date().toISOString();
}

function isRoleValue(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

function requireName(value: string | undefined): string {
  const name = value?.trim();
  if (!name || name.length > 120) {
    throw new PersonalError("INVALID_INPUT", "El nombre del empleado es obligatorio (máx. 120).");
  }
  return name;
}

function requireRole(value: string | undefined): Role {
  if (!value || !isRoleValue(value)) {
    throw new PersonalError("INVALID_INPUT", `Rol desconocido: ${String(value)}`);
  }
  return value;
}

function requirePin(pin: string | undefined, field = "El PIN"): string {
  if (typeof pin !== "string" || !PIN_PATTERN.test(pin)) {
    throw new PersonalError("INVALID_INPUT", `${field} debe tener cuatro dígitos.`);
  }
  return pin;
}

function requireRateCents(value: number | undefined, fallback: number): number {
  const cents = value ?? fallback;
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new PersonalError(
      "INVALID_INPUT",
      "La tarifa por hora debe ser un entero de centavos mayor o igual a cero.",
    );
  }
  return cents;
}

function requireHireDate(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!DATE_PATTERN.test(trimmed) || Number.isNaN(Date.parse(`${trimmed}T00:00:00.000Z`))) {
    throw new PersonalError("INVALID_INPUT", "La fecha de ingreso debe tener formato YYYY-MM-DD.");
  }
  return trimmed;
}

function requireIsoTimestamp(value: string, field: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new PersonalError("INVALID_INPUT", `${field} debe ser una fecha ISO-8601 válida.`);
  }
  return new Date(parsed).toISOString();
}

/** Hash scrypt con sal aleatoria por empleado (`scrypt2:<salt>:<hash>`). */
export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString("hex");
  return `scrypt2:${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
}

function legacySha256(pin: string): string {
  return createHash("sha256").update(`uastasi-local-pos:${pin}`).digest("hex");
}

/**
 * Verificación server-side en tiempo constante. Acepta `scrypt2:` (formato
 * vigente con sal aleatoria) y hashes legacy de migraciones para no bloquear
 * credenciales existentes.
 */
export function verifyPin(pin: string, pinHash: string): boolean {
  if (!pinHash) return false;
  if (pinHash.startsWith("scrypt2:")) {
    const parts = pinHash.split(":");
    if (parts.length !== 3) return false;
    const [, salt, digest] = parts;
    if (!salt || !digest) return false;
    try {
      const expected = Buffer.from(digest, "hex");
      const actual = scryptSync(pin, salt, 32);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }
  if (pinHash.startsWith("scrypt:")) {
    try {
      const actual = scryptSync(pin, "uastasi-local-pos:v2", 32);
      const expected = Buffer.from(pinHash.slice("scrypt:".length), "hex");
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }
  const expectedLegacy = Buffer.from(legacySha256(pin), "utf8");
  const actualLegacy = Buffer.from(pinHash, "utf8");
  return (
    expectedLegacy.length === actualLegacy.length && timingSafeEqual(expectedLegacy, actualLegacy)
  );
}

export function toEmployee(row: EmployeeRow): Employee {
  return {
    id: row.id,
    name: row.name,
    role: row.role as Role,
    active: row.active === 1,
    rateCentsPerHour: row.rate_cents_per_hour,
    hireDate: row.hire_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toAttendance(row: AttendanceRow): AttendanceEntry {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    checkIn: row.check_in,
    checkOut: row.check_out,
    note: row.note,
    closedBy: row.closed_by,
  };
}

function envelope(context: PersonalMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: PersonalMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
    ip: context.ip,
  });
}

function emitEmployeesUpdated(
  tx: PosTransaction,
  context: PersonalMutationContext,
  repo: PersonalRepo,
  employeeId: string,
  action: "create" | "update" | "deactivate",
  options: PersonalServiceOptions,
): void {
  (options.events ?? new PersonalEventEmitter()).employeesUpdated({
    ...envelope(context, repo.nextSequence("event")),
    employeeId,
    action,
  });
}

/* -------------------------------------------------------------------------- */
/* Empleados                                                                  */
/* -------------------------------------------------------------------------- */

/** Listado público de empleados: nunca incluye `pin_hash` ni PIN (`RN-PER-03`). */
export function listEmployees(db: SqliteDb, options: { activeOnly?: boolean } = {}): Employee[] {
  return new PersonalRepo(db).listEmployees(options).map(toEmployee);
}

export function getEmployee(db: SqliteDb, employeeId: string): Employee | null {
  const row = new PersonalRepo(db).getEmployee(employeeId);
  return row ? toEmployee(row) : null;
}

/** Verifica que exista al menos un administrador activo con PIN hasheado no vacío. */
export function hasActiveAdminWithPin(db: SqliteDb): boolean {
  return new PersonalRepo(db)
    .listEmployees({ activeOnly: true })
    .some(row => row.role === "admin" && row.pin_hash.trim().length > 0);
}

/**
 * Purga el PIN inicial desechable de disco (`RN-CFG-02`).
 *
 * Se invoca al completar el onboarding y al cambiar/restablecer un PIN. Nunca
 * escribe el PIN ni su hash: solo elimina `initial-activation.json` y deja un
 * marcador sin datos sensibles para que Electron no lo regenere.
 */
export function purgeInitialPinFile(options: { filePath?: string; completedAt?: string } = {}): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const addCandidate = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };
  addCandidate(options.filePath);
  addCandidate(process.env.UASTASI_INITIAL_PIN_FILE);
  addCandidate(process.env.UASTASI_ACTIVATION_FILE);
  const dataFile = process.env.POS_DATA_FILE?.trim();
  if (dataFile) {
    const dataDir = dirname(dataFile);
    addCandidate(join(dataDir, "initial-activation.json"));
    addCandidate(join(dirname(dataDir), "initial-activation.json"));
  }
  const purged: string[] = [];
  const completedAt = options.completedAt ?? new Date().toISOString();
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      unlinkSync(filePath);
      const marker = join(dirname(filePath), "activation-complete.json");
      if (!existsSync(marker)) {
        writeFileSync(marker, JSON.stringify({ completedAt }), { mode: 0o600 });
      }
      purged.push(filePath);
    } catch {
      // Un fallo de disco no revierte la transacción de onboarding/PIN.
    }
  }
  if (purged.length > 0) delete process.env.UASTASI_INITIAL_ADMIN_PIN;
  return purged;
}

/**
 * Busca un empleado activo cuyo PIN coincida (solo servidor). El hash nunca
 * sale de este módulo (`RN-PER-01`, `RN-PER-03`).
 */
export function findActiveEmployeeByPin(db: SqliteDb, pin: string): Employee | null {
  if (!PIN_PATTERN.test(pin)) return null;
  for (const row of new PersonalRepo(db).listEmployees({ activeOnly: true })) {
    if (verifyPin(pin, row.pin_hash)) return toEmployee(row);
  }
  return null;
}

export type LegacyEmployeeMirrorInput = {
  id: string;
  name: string;
  role: Role | string;
  pinHash: string;
  active?: boolean;
  rateCentsPerHour?: number;
  updatedAt?: string;
};

/**
 * F3-01: espejo idempotente del empleado legado del `LocalPosStore` hacia la
 * tabla v2 `employees`. Así las sesiones persistidas cumplen la FK
 * `sessions.employee_id` y Personal sigue siendo el único escritor de
 * `employees`. No re-hashea el PIN: recibe el hash ya calculado por el store.
 */
export function mirrorLegacyEmployee(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: LegacyEmployeeMirrorInput,
): Employee {
  const repo = new PersonalRepo(tx.connection);
  const id = input.id?.trim();
  if (!id) throw new PersonalError("INVALID_INPUT", "El identificador del empleado es obligatorio.");
  const pinHash = input.pinHash?.trim();
  if (!pinHash) throw new PersonalError("INVALID_INPUT", "El hash del PIN es obligatorio.");
  const existing = repo.getEmployee(id);
  const updatedAt = input.updatedAt ?? nowOf(context);
  const row: EmployeeRow = {
    id,
    name: requireName(input.name),
    role: requireRole(input.role),
    pin_hash: pinHash,
    active: input.active === false ? 0 : 1,
    rate_cents_per_hour: requireRateCents(
      input.rateCentsPerHour,
      existing?.rate_cents_per_hour ?? 0,
    ),
    hire_date: existing?.hire_date ?? null,
    created_at: existing?.created_at ?? updatedAt,
    updated_at: updatedAt,
  };
  if (existing) repo.upsertEmployee(row);
  else repo.insertEmployee(row);
  return toEmployee(row);
}

export function createEmployee(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: CreateEmployeeInput,
  options: PersonalServiceOptions = {},
): Employee {
  const repo = new PersonalRepo(tx.connection);
  const now = nowOf(context);
  const row: EmployeeRow = {
    id: randomUUID(),
    name: requireName(input.name),
    role: requireRole(input.role),
    pin_hash: hashPin(requirePin(input.pin)),
    active: input.active === false ? 0 : 1,
    rate_cents_per_hour: requireRateCents(input.rateCentsPerHour, 0),
    hire_date: requireHireDate(input.hireDate),
    created_at: now,
    updated_at: now,
  };
  repo.insertEmployee(row);
  const employee = toEmployee(row);
  auditFor(tx, context).record({
    module: "personal",
    entity: "employee",
    entityId: row.id,
    action: "create",
    newValue: { name: employee.name, role: employee.role, active: employee.active },
    commandId: context.commandId,
  });
  emitEmployeesUpdated(tx, context, repo, row.id, "create", options);
  return employee;
}

export function updateEmployee(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: UpdateEmployeeInput,
  options: PersonalServiceOptions = {},
): Employee {
  const repo = new PersonalRepo(tx.connection);
  const current = repo.getEmployee(input.id);
  if (!current) throw new PersonalError("NOT_FOUND", `No existe el empleado ${input.id}.`);

  const nextActive = input.active === undefined ? current.active === 1 : input.active;
  const deactivating = current.active === 1 && !nextActive;
  const updatedAt = nowOf(context);
  const nextPinHash =
    input.pin === undefined ? current.pin_hash : hashPin(requirePin(input.pin, "El nuevo PIN"));

  const row: EmployeeRow = {
    ...current,
    name: input.name === undefined ? current.name : requireName(input.name),
    role: input.role === undefined ? current.role : requireRole(input.role),
    active: nextActive ? 1 : 0,
    rate_cents_per_hour: requireRateCents(input.rateCentsPerHour, current.rate_cents_per_hour),
    hire_date:
      input.hireDate === undefined ? current.hire_date : requireHireDate(input.hireDate),
    pin_hash: nextPinHash,
    updated_at: updatedAt,
  };
  repo.updateEmployee(row);
  if (input.pin !== undefined) {
    repo.updateEmployeePin(row.id, nextPinHash, updatedAt);
    purgeInitialPinFile({ completedAt: updatedAt });
  }

  if (deactivating) {
    // Baja lógica con fichajes abiertos: se cierran primero (`ESP-CFG-50`).
    const open = repo.getOpenAttendance(row.id);
    if (open) {
      repo.closeAttendance(open.id, updatedAt, DEACTIVATION_NOTE, context.actorId);
      auditFor(tx, context).record({
        module: "personal",
        entity: "attendance",
        entityId: open.id,
        action: "check_out",
        previousValue: { checkOut: null },
        newValue: { checkOut: updatedAt, note: DEACTIVATION_NOTE },
        reason: DEACTIVATION_NOTE,
        commandId: context.commandId,
      });
    }
  }

  const employee = toEmployee(row);
  auditFor(tx, context).record({
    module: "personal",
    entity: "employee",
    entityId: row.id,
    action: deactivating ? "deactivate" : "update",
    previousValue: {
      name: current.name,
      role: current.role,
      active: current.active === 1,
      rate_cents_per_hour: current.rate_cents_per_hour,
    },
    newValue: {
      name: employee.name,
      role: employee.role,
      active: employee.active,
      rate_cents_per_hour: employee.rateCentsPerHour,
    },
    commandId: context.commandId,
  });
  emitEmployeesUpdated(tx, context, repo, row.id, deactivating ? "deactivate" : "update", options);
  return employee;
}

export function deactivateEmployee(
  tx: PosTransaction,
  context: PersonalMutationContext,
  employeeId: string,
  options: PersonalServiceOptions = {},
): Employee {
  const current = new PersonalRepo(tx.connection).getEmployee(employeeId);
  if (!current) throw new PersonalError("NOT_FOUND", `No existe el empleado ${employeeId}.`);
  if (current.active === 0) return toEmployee(current);
  return updateEmployee(tx, context, { id: employeeId, active: false }, options);
}

/** Restablece el PIN (devuelto una sola vez); nunca se registra en claro. */
export function resetEmployeePin(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: ResetEmployeePinInput,
  options: PersonalServiceOptions = {},
): { employee: Employee; newPin: string } {
  const repo = new PersonalRepo(tx.connection);
  const current = repo.getEmployee(input.id);
  if (!current) throw new PersonalError("NOT_FOUND", `No existe el empleado ${input.id}.`);
  const newPin =
    input.newPin === undefined
      ? String(randomInt(0, 10_000)).padStart(4, "0")
      : requirePin(input.newPin, "El nuevo PIN");
  const updatedAt = nowOf(context);
  repo.updateEmployeePin(current.id, hashPin(newPin), updatedAt);
  purgeInitialPinFile({ completedAt: updatedAt });
  const updated = repo.getEmployee(current.id) as EmployeeRow;
  auditFor(tx, context).record({
    module: "personal",
    entity: "employee",
    entityId: current.id,
    action: "pin_reset",
    detail: "PIN restablecido por administrador.",
    commandId: context.commandId,
  });
  emitEmployeesUpdated(tx, context, repo, current.id, "update", options);
  return { employee: toEmployee(updated), newPin };
}

/* -------------------------------------------------------------------------- */
/* Asistencia                                                                 */
/* -------------------------------------------------------------------------- */

export function getOpenAttendance(db: SqliteDb, employeeId: string): AttendanceEntry | null {
  const row = new PersonalRepo(db).getOpenAttendance(employeeId);
  return row ? toAttendance(row) : null;
}

export function listAttendance(
  db: SqliteDb,
  filter: AttendanceFilter = {},
): AttendanceEntry[] {
  return new PersonalRepo(db).listAttendance(filter).map(toAttendance);
}

/**
 * Abre un fichaje explícito. Un empleado solo puede tener uno abierto: si ya
 * existe devuelve `ATTENDANCE_ALREADY_OPEN` (`RN-PER-02`, `ESP-CFG-48`).
 */
export function checkIn(
  tx: PosTransaction,
  context: PersonalMutationContext,
  employeeId: string,
): AttendanceEntry {
  const repo = new PersonalRepo(tx.connection);
  const employee = repo.getEmployee(employeeId);
  if (!employee) throw new PersonalError("NOT_FOUND", `No existe el empleado ${employeeId}.`);
  if (employee.active !== 1) {
    throw new PersonalError("CONFLICT", `El empleado ${employee.name} está inactivo.`);
  }
  if (repo.getOpenAttendance(employeeId)) {
    throw new PersonalError(
      "ATTENDANCE_ALREADY_OPEN",
      `El empleado ${employee.name} ya tiene un fichaje abierto.`,
    );
  }
  const checkInAt = nowOf(context);
  const row: AttendanceRow = {
    id: randomUUID(),
    employee_id: employee.id,
    employee_name: employee.name,
    check_in: checkInAt,
    check_out: null,
    note: null,
    closed_by: null,
  };
  try {
    repo.insertAttendance(row);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: attendance\.employee_id/i.test(error.message)) {
      throw new PersonalError(
        "ATTENDANCE_ALREADY_OPEN",
        `El empleado ${employee.name} ya tiene un fichaje abierto.`,
      );
    }
    throw error;
  }
  auditFor(tx, context).record({
    module: "personal",
    entity: "attendance",
    entityId: row.id,
    action: "check_in",
    newValue: { employeeId: employee.id, checkIn: checkInAt },
    commandId: context.commandId,
  });
  return toAttendance(row);
}

/**
 * Fichaje automático al autenticar: si ya hay uno abierto lo reutiliza en vez
 * de fallar o duplicar (reautenticación tras expirar sesión, P-20).
 */
export function ensureAttendanceOpen(
  tx: PosTransaction,
  context: PersonalMutationContext,
  employeeId: string,
): { entry: AttendanceEntry; created: boolean } {
  const repo = new PersonalRepo(tx.connection);
  const existing = repo.getOpenAttendance(employeeId);
  if (existing) return { entry: toAttendance(existing), created: false };
  return { entry: checkIn(tx, context, employeeId), created: true };
}

export type CloseAttendanceInput = {
  employeeId: string;
  note?: string | null;
  closedBy?: string | null;
  at?: string;
};

/** Cierra el fichaje abierto del empleado (logout explícito / cierre de turno). */
export function closeOpenAttendance(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: CloseAttendanceInput,
): AttendanceEntry | null {
  const repo = new PersonalRepo(tx.connection);
  const open = repo.getOpenAttendance(input.employeeId);
  if (!open) return null;
  const checkOutAt = input.at ? requireIsoTimestamp(input.at, "La hora de salida") : nowOf(context);
  const note = input.note ?? LOGOUT_NOTE;
  const closedBy = input.closedBy ?? context.actorId;
  repo.closeAttendance(open.id, checkOutAt, note, closedBy);
  auditFor(tx, context).record({
    module: "personal",
    entity: "attendance",
    entityId: open.id,
    action: "check_out",
    previousValue: { checkOut: null },
    newValue: { checkOut: checkOutAt, note, closedBy },
    commandId: context.commandId,
  });
  return toAttendance(repo.getAttendance(open.id) as AttendanceRow);
}

/** Cierre de jornada: cierra todos los fichajes abiertos (`RN-PER-06`). */
export function closeAllOpenAttendance(
  tx: PosTransaction,
  context: PersonalMutationContext,
  note = "Cierre de turno",
): AttendanceEntry[] {
  const repo = new PersonalRepo(tx.connection);
  const closed: AttendanceEntry[] = [];
  for (const open of repo.listOpenAttendance()) {
    const entry = closeOpenAttendance(tx, context, {
      employeeId: open.employee_id,
      note,
      closedBy: context.actorId,
    });
    if (entry) closed.push(entry);
  }
  return closed;
}

/** Corrección manual de asistencia: solo admin, con motivo y auditoría (`ESP-CFG-51`). */
export function correctAttendance(
  tx: PosTransaction,
  context: PersonalMutationContext,
  input: CorrectAttendanceInput,
): AttendanceEntry {
  if (context.actorRole !== "admin") {
    throw new PersonalError("PERMISSION_DENIED", "Solo un administrador puede corregir asistencia.");
  }
  const reason = input.reason?.trim();
  if (!reason) {
    throw new PersonalError("INVALID_INPUT", "El motivo de la corrección es obligatorio.");
  }
  const repo = new PersonalRepo(tx.connection);
  const current = repo.getAttendance(input.id);
  if (!current) throw new PersonalError("NOT_FOUND", `No existe el fichaje ${input.id}.`);

  const checkIn =
    input.checkIn === undefined ? current.check_in : requireIsoTimestamp(input.checkIn, "La entrada");
  const checkOut =
    input.checkOut === undefined
      ? current.check_out
      : input.checkOut === null
        ? null
        : requireIsoTimestamp(input.checkOut, "La salida");
  if (checkOut !== null && Date.parse(checkOut) <= Date.parse(checkIn)) {
    throw new PersonalError("INVALID_INPUT", "La salida debe ser posterior a la entrada.");
  }
  if (checkOut === null && current.check_out !== null) {
    // Reabrir un fichaje podría duplicar el abierto del empleado.
    const open = repo.getOpenAttendance(current.employee_id);
    if (open && open.id !== current.id) {
      throw new PersonalError(
        "ATTENDANCE_ALREADY_OPEN",
        `El empleado ${current.employee_name} ya tiene otro fichaje abierto.`,
      );
    }
  }

  const row: AttendanceRow = {
    ...current,
    check_in: checkIn,
    check_out: checkOut,
    note: input.note === undefined ? current.note : input.note,
    closed_by: context.actorId,
  };
  try {
    repo.updateAttendanceRow(row);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: attendance\.employee_id/i.test(error.message)) {
      throw new PersonalError(
        "ATTENDANCE_ALREADY_OPEN",
        `El empleado ${current.employee_name} ya tiene otro fichaje abierto.`,
      );
    }
    throw error;
  }
  auditFor(tx, context).record({
    module: "personal",
    entity: "attendance",
    entityId: row.id,
    action: "correct",
    previousValue: { checkIn: current.check_in, checkOut: current.check_out },
    newValue: { checkIn: row.check_in, checkOut: row.check_out },
    reason,
    commandId: context.commandId,
  });
  return toAttendance(row);
}
