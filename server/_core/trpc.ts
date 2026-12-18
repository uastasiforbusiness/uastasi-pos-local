import { initTRPC } from "@trpc/server";
import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import superjson from "superjson";
import type { Actor } from "../modules/acceso/service";

export type SessionActorResolver = (token: string) => Actor | null;

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  /** Actor resuelto SERVER-SIDE desde `Authorization: Bearer <token>` (F2-14). */
  actor?: Actor;
  authError?: string | null;
  resolveSessionActor?: SessionActorResolver;
};

function bearerToken(req: CreateExpressContextOptions["req"]): string | null {
  const raw = req.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

/**
 * Crea el contexto HTTP resolviendo la identidad exclusivamente desde el token
 * de sesión (nunca desde `x-actor-*` / `x-pos-actor`, que un cliente puede
 * falsificar). El resolutor se inyecta desde el composition root (`_core/index.ts`)
 * apuntando a `LocalPosStore.getEmployeeFromToken`.
 */
export function createContext(
  opts: CreateExpressContextOptions,
  options: { resolveSessionActor?: SessionActorResolver } = {},
): TrpcContext {
  const resolver = options.resolveSessionActor;
  const token = bearerToken(opts.req);
  let actor: Actor | undefined;
  let authError: string | null = null;
  if (!token) {
    authError = "Token de sesión ausente.";
  } else if (!resolver) {
    authError = "Resolutor de sesión no configurado.";
  } else {
    try {
      const resolved = resolver(token);
      if (resolved) actor = resolved;
      else authError = "Token de sesión inválido o expirado.";
    } catch {
      authError = "Token de sesión inválido o expirado.";
    }
  }
  return {
    req: opts.req,
    res: opts.res,
    actor,
    authError,
    resolveSessionActor: resolver,
  };
}

/** Fábrica de contexto para `createExpressMiddleware` con el resolutor del store. */
export function createSessionContext(resolver: SessionActorResolver) {
  return (opts: CreateExpressContextOptions): TrpcContext =>
    createContext(opts, { resolveSessionActor: resolver });
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;
