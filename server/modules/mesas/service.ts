/**
 * Módulo Mesas — API pública (RT-12).
 *
 * Dueño único de `zones` y `tables` (RT-11). El estado `free`/`occupied` es una
 * proyección de Comandas (`v_table_status`, RN-MES-01): nunca se guarda. La
 * transferencia solo valida y delega el movimiento de comandas al servicio de
 * Comandas mediante el puerto `TableOrdersPort` (una mesa no escribe `orders`).
 */

import { randomUUID } from "node:crypto";
import type { PosTransaction } from "../../db/client";
import type { SqliteDb } from "../../db/sqlite";
import {
  TABLE_STATUSES,
  type EventEnvelope,
  type Table,
  type TableStatus,
} from "../../../shared/types";
import { createAuditService } from "../auditoria/service";
import { MesasEventEmitter } from "./events";
import { MesasRepo } from "./repo";
import type { TableRow, ZoneRow } from "./schema";

export type MesasErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TABLE_HAS_OPEN_ORDERS";

export class MesasError extends Error {
  constructor(
    readonly code: MesasErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "MesasError";
  }
}

/** Datos comunes de toda mutación auditable (`RN-DAT-04`). */
export type MesasMutationContext = {
  actorId: string;
  actorName: string;
  updatedAt?: string;
  commandId?: string | null;
  deviceId?: string | null;
};

export type MesasServiceOptions = {
  events?: MesasEventEmitter;
  /** Puerto de Comandas opcional para detallar comandas abiertas al bloquear una baja. */
  orders?: Pick<TableOrdersPort, "listOpenOrderIds">;
};

export type Zone = {
  id: string;
  name: string;
  profileId: string;
  layoutJson: string | null;
  sortOrder: number;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type TableEntry = Table & { status: TableStatus };

export type SaveZoneInput = {
  id?: string;
  name: string;
  profileId: string;
  layoutJson?: string | null;
  sortOrder?: number;
  active?: boolean;
};

export type CreateTableInput = {
  zoneId: string;
  number: string;
  name?: string | null;
  capacity: number;
  positionX?: number;
  positionY?: number;
};

export type UpdateTableInput = {
  id: string;
  zoneId?: string;
  number?: string;
  name?: string | null;
  capacity?: number;
  positionX?: number;
  positionY?: number;
};

export type TransferTableInput = {
  fromTableId: string;
  toTableId: string;
};

/**
 * Puerto hacia Comandas (`docs/contratos-modulos.md` §2): Mesas lee las
 * comandas abiertas de una mesa y le pide moverlas. Lo provee
 * `comandas/service.ts` en F2-05; Mesas nunca toca `orders`.
 */
export type TableOrdersPort = {
  listOpenOrderIds(tableId: string): string[];
  moveOpenOrders(fromTableId: string, toTableId: string): string[];
};

function nowOf(context: MesasMutationContext): string {
  return context.updatedAt ?? new Date().toISOString();
}

function parseTableStatus(value: string | undefined): TableStatus {
  if (!value || !(TABLE_STATUSES as readonly string[]).includes(value)) {
    throw new MesasError("INVALID_INPUT", `Estado de mesa desconocido: ${String(value)}`);
  }
  return value as TableStatus;
}

function requireText(value: string | undefined, field: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new MesasError("INVALID_INPUT", `${field} es obligatorio.`);
  return trimmed;
}

function requirePositiveInteger(value: number | undefined, field: string): number {
  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw new MesasError("INVALID_INPUT", `${field} debe ser un entero mayor a cero.`);
  }
  return value as number;
}

function requireNonNegativeInteger(value: number | undefined, field: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new MesasError("INVALID_INPUT", `${field} debe ser un entero mayor o igual a cero.`);
  }
  return value as number;
}

function requireCoordinate(value: number | undefined, field: string, fallback: number): number {
  const coordinate = value ?? fallback;
  if (!Number.isInteger(coordinate)) {
    throw new MesasError("INVALID_INPUT", `${field} debe ser un entero.`);
  }
  return coordinate;
}

export function toZone(row: ZoneRow): Zone {
  return {
    id: row.id,
    name: row.name,
    profileId: row.profile_id,
    layoutJson: row.layout_json,
    sortOrder: row.sort_order,
    active: row.active === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export function toTable(row: TableRow, status: TableStatus): TableEntry {
  return {
    id: row.id,
    zoneId: row.zone_id,
    number: row.number,
    name: row.name,
    capacity: row.capacity,
    positionX: row.position_x,
    positionY: row.position_y,
    active: row.active === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    status,
  };
}

function envelope(context: MesasMutationContext, seq: number): EventEnvelope {
  return {
    eventId: randomUUID(),
    commandId: context.commandId ?? null,
    deviceId: context.deviceId ?? "server",
    actor: context.actorId,
    timestamp: nowOf(context),
    seq,
  };
}

function auditFor(tx: PosTransaction, context: MesasMutationContext) {
  return createAuditService(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    deviceId: context.deviceId,
  });
}

function emitTablesUpdated(
  events: MesasEventEmitter,
  context: MesasMutationContext,
  repo: MesasRepo,
  input: { zoneId?: string; tableId: string; action: "create" | "update" | "deactivate" | "move" },
): void {
  events.tablesUpdated({
    ...envelope(context, repo.nextEventSeq()),
    ...input,
  });
}

/* -------------------------------------------------------------------------- */
/* Zonas                                                                      */
/* -------------------------------------------------------------------------- */

export function createZone(
  tx: PosTransaction,
  context: MesasMutationContext,
  input: SaveZoneInput,
): Zone {
  const repo = new MesasRepo(tx.connection);
  const row: ZoneRow = {
    id: randomUUID(),
    name: requireText(input.name, "El nombre de la zona"),
    profile_id: requireText(input.profileId, "El perfil"),
    layout_json: input.layoutJson ?? null,
    sort_order:
      input.sortOrder === undefined
        ? 0
        : requireNonNegativeInteger(input.sortOrder, "El orden de la zona"),
    active: input.active === false ? 0 : 1,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.insertZone(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "zone",
    entityId: row.id,
    action: "create",
    newValue: {
      name: row.name,
      profile_id: row.profile_id,
      sort_order: row.sort_order,
      active: row.active === 1,
    },
    commandId: context.commandId,
  });
  return toZone(row);
}

export function updateZone(
  tx: PosTransaction,
  context: MesasMutationContext,
  input: SaveZoneInput & { id: string },
): Zone {
  const repo = new MesasRepo(tx.connection);
  const current = repo.getZone(input.id);
  if (!current) throw new MesasError("NOT_FOUND", `No existe la zona ${input.id}.`);
  const nextActive = input.active === undefined ? current.active : input.active ? 1 : 0;
  if (current.active === 1 && nextActive === 0 && repo.countActiveTables(input.id) > 0) {
    throw new MesasError("CONFLICT", `La zona ${current.name} todavía tiene mesas activas.`);
  }
  const row: ZoneRow = {
    ...current,
    name: input.name === undefined ? current.name : requireText(input.name, "El nombre de la zona"),
    profile_id:
      input.profileId === undefined
        ? current.profile_id
        : requireText(input.profileId, "El perfil"),
    layout_json: input.layoutJson === undefined ? current.layout_json : input.layoutJson,
    sort_order:
      input.sortOrder === undefined
        ? current.sort_order
        : requireNonNegativeInteger(input.sortOrder, "El orden de la zona"),
    active: nextActive,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateZone(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "zone",
    entityId: row.id,
    action: "update",
    previousValue: {
      name: current.name,
      profile_id: current.profile_id,
      layout_json: current.layout_json,
      sort_order: current.sort_order,
      active: current.active === 1,
    },
    newValue: {
      name: row.name,
      profile_id: row.profile_id,
      layout_json: row.layout_json,
      sort_order: row.sort_order,
      active: row.active === 1,
    },
    commandId: context.commandId,
  });
  return toZone(row);
}

export function deactivateZone(
  tx: PosTransaction,
  context: MesasMutationContext,
  zoneId: string,
): Zone {
  const repo = new MesasRepo(tx.connection);
  const current = repo.getZone(zoneId);
  if (!current) throw new MesasError("NOT_FOUND", `No existe la zona ${zoneId}.`);
  if (current.active === 0) return toZone(current);
  if (repo.countActiveTables(zoneId) > 0) {
    throw new MesasError("CONFLICT", `La zona ${current.name} todavía tiene mesas activas.`);
  }
  const row: ZoneRow = {
    ...current,
    active: 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateZone(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "zone",
    entityId: row.id,
    action: "deactivate",
    previousValue: { active: true },
    newValue: { active: false },
    commandId: context.commandId,
  });
  return toZone(row);
}

export function listZones(db: SqliteDb, options: { activeOnly?: boolean } = {}): Zone[] {
  return new MesasRepo(db).listZones(options).map(toZone);
}

export function getZone(db: SqliteDb, zoneId: string): Zone | null {
  const row = new MesasRepo(db).getZone(zoneId);
  return row ? toZone(row) : null;
}

/* -------------------------------------------------------------------------- */
/* Mesas                                                                      */
/* -------------------------------------------------------------------------- */

export function createTable(
  tx: PosTransaction,
  context: MesasMutationContext,
  input: CreateTableInput,
  options: MesasServiceOptions = {},
): TableEntry {
  const repo = new MesasRepo(tx.connection);
  const zone = repo.getZone(requireText(input.zoneId, "La zona"));
  if (!zone || zone.active !== 1) {
    throw new MesasError("NOT_FOUND", `No existe una zona activa ${input.zoneId}.`);
  }
  const number = requireText(input.number, "El número de mesa");
  if (repo.getTableByNumber(zone.id, number)) {
    throw new MesasError("CONFLICT", `La mesa ${number} ya existe en la zona ${zone.name}.`);
  }
  const row: TableRow = {
    id: randomUUID(),
    zone_id: zone.id,
    number,
    name: input.name?.trim() || null,
    capacity: requirePositiveInteger(input.capacity, "La capacidad"),
    position_x: requireCoordinate(input.positionX, "La posición X", 0),
    position_y: requireCoordinate(input.positionY, "La posición Y", 0),
    active: 1,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.insertTable(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "table",
    entityId: row.id,
    action: "create",
    newValue: { zone_id: row.zone_id, number: row.number, capacity: row.capacity },
    commandId: context.commandId,
  });
  emitTablesUpdated(options.events ?? new MesasEventEmitter(), context, repo, {
    zoneId: row.zone_id,
    tableId: row.id,
    action: "create",
  });
  return toTable(row, "free");
}

export function updateTable(
  tx: PosTransaction,
  context: MesasMutationContext,
  input: UpdateTableInput,
  options: MesasServiceOptions = {},
): TableEntry {
  const repo = new MesasRepo(tx.connection);
  const current = repo.getTable(input.id);
  if (!current) throw new MesasError("NOT_FOUND", `No existe la mesa ${input.id}.`);

  const zoneId = input.zoneId ?? current.zone_id;
  const zone = repo.getZone(zoneId);
  if (!zone) throw new MesasError("NOT_FOUND", `No existe la zona ${zoneId}.`);
  const number = input.number === undefined ? current.number : requireText(input.number, "El número de mesa");
  const duplicate = repo.getTableByNumber(zone.id, number);
  if (duplicate && duplicate.id !== current.id) {
    throw new MesasError("CONFLICT", `La mesa ${number} ya existe en la zona ${zone.name}.`);
  }

  const row: TableRow = {
    ...current,
    zone_id: zone.id,
    number,
    name: input.name === undefined ? current.name : input.name?.trim() || null,
    capacity:
      input.capacity === undefined
        ? current.capacity
        : requirePositiveInteger(input.capacity, "La capacidad"),
    position_x:
      input.positionX === undefined
        ? current.position_x
        : requireCoordinate(input.positionX, "La posición X", current.position_x),
    position_y:
      input.positionY === undefined
        ? current.position_y
        : requireCoordinate(input.positionY, "La posición Y", current.position_y),
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateTable(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "table",
    entityId: row.id,
    action: "update",
    previousValue: {
      zone_id: current.zone_id,
      number: current.number,
      name: current.name,
      capacity: current.capacity,
    },
    newValue: { zone_id: row.zone_id, number: row.number, name: row.name, capacity: row.capacity },
    commandId: context.commandId,
  });
  emitTablesUpdated(options.events ?? new MesasEventEmitter(), context, repo, {
    zoneId: row.zone_id,
    tableId: row.id,
    action: "update",
  });
  return toTable(row, parseTableStatus(repo.getTableStatus(row.id)));
}

/** Baja lógica (`RT-06`): bloqueada si la mesa tiene comandas abiertas. */
export function deactivateTable(
  tx: PosTransaction,
  context: MesasMutationContext,
  tableId: string,
  options: MesasServiceOptions = {},
): TableEntry {
  const repo = new MesasRepo(tx.connection);
  const current = repo.getTable(tableId);
  if (!current) throw new MesasError("NOT_FOUND", `No existe la mesa ${tableId}.`);
  const status = parseTableStatus(repo.getTableStatus(tableId));
  if (current.active === 0) return toTable(current, status);
  if (status === "occupied") {
    const openOrderIds = options.orders?.listOpenOrderIds(tableId) ?? [];
    const detail = openOrderIds.length > 0 ? ` Comandas abiertas: ${openOrderIds.join(", ")}.` : "";
    throw new MesasError(
      "TABLE_HAS_OPEN_ORDERS",
      `La mesa ${current.number} tiene comandas abiertas.${detail}`,
    );
  }
  const row: TableRow = {
    ...current,
    active: 0,
    updated_by: context.actorId,
    updated_at: nowOf(context),
  };
  repo.updateTable(row);
  auditFor(tx, context).record({
    module: "mesas",
    entity: "table",
    entityId: row.id,
    action: "deactivate",
    previousValue: { active: true },
    newValue: { active: false },
    commandId: context.commandId,
  });
  emitTablesUpdated(options.events ?? new MesasEventEmitter(), context, repo, {
    zoneId: row.zone_id,
    tableId: row.id,
    action: "deactivate",
  });
  return toTable(row, "free");
}

/**
 * Transfiere las comandas abiertas de una mesa a otra (`RN-MES-03`, D-01): el
 * destino debe estar libre y el movimiento real de `orders` lo ejecuta Comandas
 * a través del puerto.
 */
export function transferTable(
  tx: PosTransaction,
  context: MesasMutationContext,
  input: TransferTableInput,
  orders: TableOrdersPort,
  options: MesasServiceOptions = {},
): { fromTableId: string; toTableId: string; orderIds: string[] } {
  if (input.fromTableId === input.toTableId) {
    throw new MesasError("INVALID_INPUT", "Selecciona una mesa diferente para transferir.");
  }
  const repo = new MesasRepo(tx.connection);
  const source = repo.getTable(input.fromTableId);
  const destination = repo.getTable(input.toTableId);
  if (!source || !destination || source.active !== 1 || destination.active !== 1) {
    throw new MesasError("NOT_FOUND", "La mesa de origen o destino no existe o está inactiva.");
  }

  const openOrderIds = orders.listOpenOrderIds(source.id);
  if (openOrderIds.length === 0) {
    throw new MesasError("CONFLICT", `La mesa ${source.number} no tiene comandas pendientes.`);
  }
  if (parseTableStatus(repo.getTableStatus(destination.id)) === "occupied") {
    throw new MesasError(
      "TABLE_HAS_OPEN_ORDERS",
      `La mesa destino ${destination.number} ya tiene una comanda activa.`,
    );
  }

  const movedOrderIds = orders.moveOpenOrders(source.id, destination.id);
  if (movedOrderIds.length === 0) {
    throw new MesasError("CONFLICT", "Comandas no movió ninguna comanda de la mesa origen.");
  }

  auditFor(tx, context).record({
    module: "mesas",
    entity: "table",
    entityId: destination.id,
    action: "move",
    previousValue: { fromTableId: source.id },
    newValue: { toTableId: destination.id, orderIds: movedOrderIds },
    commandId: context.commandId,
  });
  emitTablesUpdated(options.events ?? new MesasEventEmitter(), context, repo, {
    zoneId: destination.zone_id,
    tableId: destination.id,
    action: "move",
  });

  return { fromTableId: source.id, toTableId: destination.id, orderIds: movedOrderIds };
}

export type TableFilter = { zoneId?: string; activeOnly?: boolean };

export function listTables(db: SqliteDb, filter: TableFilter = {}): TableEntry[] {
  const repo = new MesasRepo(db);
  const statuses = new Map(repo.listTableStatuses().map(row => [row.tableId, row.status]));
  return repo.listTables(filter).map(row =>
    toTable(row, parseTableStatus(statuses.get(row.id))),
  );
}

export function getTable(db: SqliteDb, tableId: string): TableEntry | null {
  const repo = new MesasRepo(db);
  const row = repo.getTable(tableId);
  return row ? toTable(row, parseTableStatus(repo.getTableStatus(tableId))) : null;
}

/** Estado derivado de la mesa; coincide con `v_table_status` (`RN-MES-01`). */
export function getTableStatus(db: SqliteDb, tableId: string): TableStatus {
  return parseTableStatus(new MesasRepo(db).getTableStatus(tableId));
}
