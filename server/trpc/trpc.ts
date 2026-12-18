/**
 * Capa tRPC delgada (RT-12, F1-06).
 *
 * - Resuelve la conexión SQLite compartida y el actor de la petición.
 * - Aplica el guard de Acceso (`middlewares/permissions.ts`, RT-18) para el
 *   permiso `admin.configure` y audita intentos denegados (`ESP-CFG-28`).
 * - Valida Zod en servidor y traduce errores de dominio a códigos canónicos.
 */

import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";

import {
  openSharedDatabase,
  resetSharedDatabase,
  type PosDbClient,
} from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { createAuditService } from "../modules/auditoria/service";
import { isRole, type Actor, type Role } from "../modules/acceso/service";
import {
  assertPermission,
  type Permission,
} from "../modules/acceso/service";
import {
  guardPermission,
  guardRoles,
  type PermissionContext,
} from "../middlewares/permissions";
import { invalidInputError, toTrpcError } from "./errors";

export type TrpcContext = {
  req?: CreateExpressContextOptions["req"];
  res?: CreateExpressContextOptions["res"];
  /** Inyectables para pruebas o composición interna. */
  db?: PosDbClient;
  /** Inyección directa SOLO para pruebas (`createCaller`); nunca se lee de headers. */
  actor?: Partial<Actor> & { id?: string; name?: string; role?: string };
  /** Resuelve el actor desde el Bearer token contra el store de sesiones (composition root). */
  resolveSessionActor?: (token: string) => Actor | null;
  /** Motivo de fallo de sesión resuelto por `createContext` (sin exponer el token). */
  authError?: string | null;
  deviceId?: string | null;
  ip?: string | null;
};

export type ResolvedTrpcContext = TrpcContext & {
  db: PosDbClient;
  actor: Actor;
  deviceId: string | null;
  ip: string | null;
};

/** Cliente SQLite del proceso para peticiones tRPC reales (compartido con `LocalPosStore`). */
export function getSharedDatabase(): PosDbClient {
  const client = openSharedDatabase();
  applyCoreSchema(client.connection);
  return client;
}

export function resetSharedDatabaseForTests(): void {
  resetSharedDatabase();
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

function bearerToken(req: TrpcContext["req"]): string | null {
  const header = headerValue(req, "authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1]?.trim();
  return token ? token : null;
}

/**
 * Identidad inyectada por pruebas/composición (`createCaller`); nunca desde
 * headers HTTP. En producción esta vía queda deshabilitada: la única fuente de
 * identidad es el Bearer token resuelto contra el store de sesiones (`F2-14`).
 */
function actorFromInjectedContext(ctx: TrpcContext): Actor | null {
  if (process.env.NODE_ENV === "production") return null;
  const direct = ctx.actor;
  if (!direct?.id || !direct.role || !isRole(direct.role)) return null;
  return { id: direct.id, name: direct.name ?? direct.id, role: direct.role as Role };
}

function resolveActor(ctx: TrpcContext): Actor | null {
  const injected = actorFromInjectedContext(ctx);
  if (injected) return injected;
  const token = bearerToken(ctx.req);
  if (token && ctx.resolveSessionActor) {
    try {
      const resolved = ctx.resolveSessionActor(token);
      if (resolved && isRole(resolved.role)) return resolved;
    } catch {
      // Token inválido o sesión expirada: se resuelve como no autenticado.
    }
  }
  return null;
}

function authFailureReason(ctx: TrpcContext): string {
  if (ctx.authError) return ctx.authError;
  return bearerToken(ctx.req)
    ? "Token de sesión inválido o expirado."
    : "Token de sesión ausente.";
}

function auditUnauthenticated(db: PosDbClient, ctx: TrpcContext, path: string): void {
  try {
    createAuditService(db.connection, {
      actorId: "anonymous",
      actorName: "Anónimo",
      deviceId: ctx.deviceId ?? headerValue(ctx.req, "x-device-id") ?? null,
      ip: requestIp(ctx),
    }).recordDenied({
      module: "permission_denied",
      entity: "trpc",
      entityId: path,
      detail: `AUTH_FAILED: ${authFailureReason(ctx)}`,
      newValue: { permission: "admin.configure", action: path, reason: "AUTH_FAILED" },
    });
  } catch {
    // El rechazo de autenticación nunca se enmascara por un fallo de auditoría.
  }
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

export type TrpcAccess =
  | { permission: Permission }
  | { roles: readonly Role[] };

function resolveContext(
  ctx: TrpcContext,
  path = "trpc",
  access: TrpcAccess = { permission: "admin.configure" },
): ResolvedTrpcContext {
  const db = resolveDatabase(ctx);
  const actor = resolveActor(ctx);
  if (!actor) {
    auditUnauthenticated(db, ctx, path);
    const message = `AUTH_FAILED: ${authFailureReason(ctx)}`;
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message,
      cause: { code: "AUTH_FAILED", message },
    });
  }
  const deviceId = ctx.deviceId ?? headerValue(ctx.req, "x-device-id") ?? null;
  const ip = requestIp(ctx);
  const permissionContext: PermissionContext = { actor, deviceId, ip };
  try {
    if ("roles" in access) {
      guardRoles(permissionContext, access.roles);
    } else {
      guardPermission(permissionContext, access.permission);
    }
  } catch (error) {
    const rule = "roles" in access ? access.roles.join(",") : access.permission;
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
        detail: `El rol ${actor.role} no está autorizado (${rule}).`,
        newValue: { permission: rule, role: actor.role, action: path },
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

export type ProcedureResolver<TInput, TOutput> = (opts: {
  ctx: ResolvedTrpcContext;
  input: TInput;
}) => TOutput | Promise<TOutput>;

function buildProtectedQuery<TInput, TOutput>(
  access: TrpcAccess,
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  const guard = t.middleware(({ ctx, next, path }) =>
    next({ ctx: resolveContext(ctx, path, access) }),
  );
  return t.procedure
    .input(z.unknown())
    .use(guard)
    .query(async opts => {
      const input = parseInput(schema, opts.input);
      try {
        return await resolver({ ctx: opts.ctx as ResolvedTrpcContext, input });
      } catch (error) {
        throw toTrpcError(error);
      }
    });
}

function buildProtectedMutation<TInput, TOutput>(
  access: TrpcAccess,
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  const guard = t.middleware(({ ctx, next, path }) =>
    next({ ctx: resolveContext(ctx, path, access) }),
  );
  return t.procedure
    .input(z.unknown())
    .use(guard)
    .mutation(async opts => {
      const input = parseInput(schema, opts.input);
      try {
        return await resolver({ ctx: opts.ctx as ResolvedTrpcContext, input });
      } catch (error) {
        throw toTrpcError(error);
      }
    });
}

/** Query protegida por lista explícita de roles (p. ej. lectura Caja/Mesero). */
export function roleQuery<TInput, TOutput>(
  roles: readonly Role[],
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  return buildProtectedQuery({ roles }, schema, resolver);
}

/** Mutación protegida por lista explícita de roles. */
export function roleMutation<TInput, TOutput>(
  roles: readonly Role[],
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  return buildProtectedMutation({ roles }, schema, resolver);
}

/** Query protegida por un permiso de la matriz de Acceso. */
export function permissionQuery<TInput, TOutput>(
  permission: Permission,
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  return buildProtectedQuery({ permission }, schema, resolver);
}

/** Mutación protegida por un permiso de la matriz de Acceso. */
export function permissionMutation<TInput, TOutput>(
  permission: Permission,
  schema: z.ZodType<TInput>,
  resolver: ProcedureResolver<TInput, TOutput>,
) {
  return buildProtectedMutation({ permission }, schema, resolver);
}

/** Permite a futuros routers declarar otros permisos con el mismo guard. */
export function requirePermissionProcedure(permission: Permission) {
  return t.middleware(({ ctx, next }) => {
    const db = resolveDatabase(ctx);
    const actor = resolveActor(ctx);
    if (!actor) {
      auditUnauthenticated(db, ctx, "trpc");
      const message = `AUTH_FAILED: ${authFailureReason(ctx)}`;
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message,
        cause: { code: "AUTH_FAILED", message },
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

export { TRPCError };
export type Resolved = ResolvedTrpcContext;
