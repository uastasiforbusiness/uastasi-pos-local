/**
 * Utilidades compartidas por los routers tRPC delgados (F2-10).
 *
 * - `commandIdSchema`: toda mutación lo exige (RT-05).
 * - `mutationContext`: contexto de auditoría del actor autenticado.
 * - `runMutation`: envuelve el comando en `processed_commands`; un replay con
 *   el mismo payload devuelve el resultado previo y uno distinto responde
 *   CONFLICT y audita (middleware F0-05). El router nunca ejecuta el comando dos
 *   veces ni implementa lógica de negocio.
 */

import { z } from "zod";
import type { PosTransaction } from "../../db/client";
import { runIdempotentCommand, type IdempotentCommand } from "../../middlewares/idempotency";
import type { Role } from "../../modules/acceso/service";
import type { ResolvedTrpcContext } from "../trpc";

export const commandIdSchema = z.string().trim().min(1, "commandId es obligatorio");

export type MutationContext = {
  actorId: string;
  actorName: string;
  actorRole: Role;
  commandId: string;
  deviceId: string | null;
  ip: string | null;
};

export function mutationContext(
  ctx: ResolvedTrpcContext,
  commandId: string,
): MutationContext {
  return {
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    actorRole: ctx.actor.role,
    commandId,
    deviceId: ctx.deviceId ?? null,
    ip: ctx.ip ?? null,
  };
}

export type MutationMeta = {
  module: string;
  entity: string;
  entityId?: string;
  /** Payload lógico para detectar reutilización de commandId con otro cuerpo. */
  payload?: unknown;
};

export function idempotentCommand(
  ctx: ResolvedTrpcContext,
  input: { commandId: string },
  meta: MutationMeta,
): IdempotentCommand {
  return {
    commandId: input.commandId,
    module: meta.module,
    payload: meta.payload ?? input,
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    deviceId: ctx.deviceId ?? null,
    ip: ctx.ip ?? null,
    entity: meta.entity,
    entityId: meta.entityId ?? input.commandId,
  };
}

export function runMutation<T>(
  ctx: ResolvedTrpcContext,
  input: { commandId: string },
  meta: MutationMeta,
  handler: (tx: PosTransaction) => T,
): T {
  return runIdempotentCommand(ctx.db, idempotentCommand(ctx, input, meta), handler).result;
}
