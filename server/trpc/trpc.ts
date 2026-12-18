/**
 * Capa tRPC delgada (RT-12, F1-06).
 *
 * - Resuelve la conexión SQLite compartida y el actor de la petición.
 * - Aplica el guard de Acceso (`middlewares/permissions.ts`, RT-18) para el
 *   permiso `admin.configure` y audita intentos denegados (`ESP-CFG-28`).
 * - Valida Zod en servidor y traduce errores de dominio a códigos canónicos.
 */

import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { initTRPC, type TRPCError } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";

import { openDatabase, resolveDatabasePath, type PosDbClient } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { createAuditService } from "../modules/auditoria/service";
import { isRole, type Actor, type Role } from "../modules/acceso/service";
import {
  assertPermission,
  type Permission,
} from "../modules/acceso/service";
import {
  guardPermission,
  type PermissionContext,
} from "../middlewares/permissions";
import { invalidInputError, toTrpcError } from "./errors";

export type TrpcContext = {
  req?: CreateExpressContextOptions["req"];
  res?: CreateExpressContextOptions["res"];
  /** Inyectables para pruebas o composición interna. */
  db?: PosDbClient;
  actor?: Partial<Actor> & { id?: string; name?: string; role?: string };
  actorId?: string;
  actorName?: string;
  actorRole?: string;
  deviceId?: string | null;
  ip?: string | null;
};

export type ResolvedTrpcContext = TrpcContext & {
  db: PosDbClient;
  actor: Actor;
  deviceId: string | null;
  ip: string | null;
};

let sharedClient: PosDbClient | null = null;
let sharedPath = "";

/** Cliente SQLite del proceso para peticiones tRPC reales. */
export function getSharedDatabase(): PosDbClient {
  const path = resolveDatabasePath();
  if (sharedClient && !sharedClient.isClosed && sharedPath === path) return sharedClient;
  const client = openDatabase(path);
  applyCoreSchema(client.connection);
  sharedClient = client;
  sharedPath = path;
  return client;
}

export function resetSharedDatabaseForTests(): void {
  if (sharedClient && !sharedClient.isClosed) sharedClient.close();
  sharedClient = null;
  sharedPath = "";
}

function resolveDatabase(ctx: TrpcContext): PosDbClient {
  if (ctx.db) {
    applyCoreSchema(ctx.db.connection);
    return ctx.db;
  }
  return getSharedDatabase();
}

function headerValue(
  req: TrpcContext["req"],
  name: string,
): string | undefined {
  const raw = req?.headers?.[name];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function actorFromRequest(ctx: TrpcContext): Partial<Actor> | null {
  const direct = ctx.actor;
  const id = direct?.id ?? ctx.actorId ?? headerValue(ctx.req, "x-actor-id");
  const name = direct?.name ?? ctx.actorName ?? headerValue(ctx.req, "x-actor-name");
  const roleRaw = direct?.role ?? ctx.actorRole ?? headerValue(ctx.req, "x-actor-role");
  if (!id || !roleRaw || !isRole(roleRaw)) return null;
  return { id, name: name ?? id, role: roleRaw as Role };
}

function actorFromJsonHeader(ctx: TrpcContext): Partial<Actor> | null {
  const raw = headerValue(ctx.req, "x-pos-actor");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; name?: unknown; role?: unknown };
    if (typeof parsed.id !== "string" || typeof parsed.role !== "string") return null;
    if (!isRole(parsed.role)) return null;
    return {
      id: parsed.id,
      name: typeof parsed.name === "string" && parsed.name ? parsed.name : parsed.id,
      role: parsed.role,
    };
  } catch {
    return null;
  }
}

function resolveActor(ctx: TrpcContext): Actor | null {
  const actor = actorFromRequest(ctx) ?? actorFromJsonHeader(ctx);
  if (!actor?.id || !actor.role) return null;
  return { id: actor.id, name: actor.name ?? actor.id, role: actor.role };
}

function requestIp(ctx: TrpcContext): string | null {
  if (ctx.ip) return ctx.ip;
  const forwarded = headerValue(ctx.req, "x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || null;
  return ctx.req?.ip ?? ctx.req?.socket?.remoteAddress ?? null;
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;

function resolveContext(ctx: TrpcContext, path = "trpc"): ResolvedTrpcContext {
  const db = resolveDatabase(ctx);
  const actor = resolveActor(ctx);
  if (!actor) {
    throw toTrpcError({
      code: "PERMISSION_DENIED",
      message: "PERMISSION_DENIED: No hay una sesión de administrador válida.",
    });
  }
  const deviceId = ctx.deviceId ?? headerValue(ctx.req, "x-device-id") ?? null;
  const ip = requestIp(ctx);
  const permissionContext: PermissionContext = { actor, deviceId, ip };
  try {
    guardPermission(permissionContext, "admin.configure");
  } catch (error) {
    try {
      createAuditService(db.connection, {
        actorId: actor.id,
        actorName: actor.name,
        deviceId,
        ip,
      }).record({
        module: "permission_denied",
        entity: "trpc",
        entityId: path,
        action: "denied",
        detail: `El rol ${actor.role} no tiene el permiso admin.configure.`,
        newValue: { permission: "admin.configure", role: actor.role, action: path },
      });
    } catch {
      // El rechazo de permiso nunca se enmascara por un fallo de auditoría.
    }
    throw toTrpcError(error);
  }
  return { ...ctx, db, actor, deviceId, ip };
}

/**
 * Middleware transversal de administración. Cada router declara su
 * procedimiento con el input Zod ya validado por `adminQuery`/`adminMutation`.
 */
const adminMiddleware = t.middleware(({ ctx, next, path }) => {
  const resolved = resolveContext(ctx, path);
  return next({ ctx: resolved });
});

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.length ? issue.path.join(".") : undefined;
    throw invalidInputError(issue?.message ?? "Entrada inválida.", field);
  }
  return parsed.data;
}

export function adminQuery<TInput, TOutput>(
  schema: z.ZodType<TInput>,
  resolver: (opts: {
    ctx: ResolvedTrpcContext;
    input: TInput;
  }) => TOutput | Promise<TOutput>,
) {
  return t.procedure
    .input(z.unknown())
    .use(adminMiddleware)
    .query(async (opts) => {
      const input = parseInput(schema, opts.input);
      try {
        return await resolver({ ctx: opts.ctx as ResolvedTrpcContext, input });
      } catch (error) {
        throw toTrpcError(error);
      }
    });
}

export function adminMutation<TInput, TOutput>(
  schema: z.ZodType<TInput>,
  resolver: (opts: {
    ctx: ResolvedTrpcContext;
    input: TInput;
  }) => TOutput | Promise<TOutput>,
) {
  return t.procedure
    .input(z.unknown())
    .use(adminMiddleware)
    .mutation(async (opts) => {
      const input = parseInput(schema, opts.input);
      try {
        return await resolver({ ctx: opts.ctx as ResolvedTrpcContext, input });
      } catch (error) {
        throw toTrpcError(error);
      }
    });
}

/** Permite a futuros routers declarar otros permisos con el mismo guard. */
export function requirePermissionProcedure(permission: Permission) {
  return t.middleware(({ ctx, next }) => {
    const db = resolveDatabase(ctx);
    const actor = resolveActor(ctx);
    if (!actor) {
      throw toTrpcError({
        code: "PERMISSION_DENIED",
        message: "PERMISSION_DENIED: No hay una sesión válida.",
      });
    }
    const resolved: ResolvedTrpcContext = {
      ...ctx,
      db,
      actor,
      deviceId: ctx.deviceId ?? headerValue(ctx.req, "x-device-id") ?? null,
      ip: requestIp(ctx),
    };
    try {
      assertPermission(resolved.actor, permission);
    } catch (error) {
      try {
        createAuditService(db.connection, {
          actorId: resolved.actor.id,
          actorName: resolved.actor.name,
          deviceId: resolved.deviceId,
          ip: resolved.ip,
        }).record({
          module: "permission_denied",
          entity: "trpc",
          entityId: "trpc",
          action: "denied",
          newValue: { permission, role: resolved.actor.role },
        });
      } catch {
        // Conserva el error original de permisos.
      }
      throw toTrpcError(error);
    }
    return next({ ctx: resolved });
  });
}

export type { TRPCError };
export type Resolved = ResolvedTrpcContext;
