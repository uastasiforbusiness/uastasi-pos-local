import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "../../../server/routers";

export const trpc = createTRPCReact<AppRouter>();

/**
 * Cabeceras de sesión para tRPC (F2-10/F2-14).
 *
 * La única identidad válida es el token de sesión en `Authorization: Bearer`;
 * el servidor resuelve rol y actor server-side contra el store de sesiones.
 * Nunca se envían `x-actor-*` / `x-pos-actor` (headers falsificables) ni PINs.
 */
export function getTrpcHeaders(): Record<string, string> {
  if (typeof sessionStorage === "undefined") return {};
  try {
    const raw = sessionStorage.getItem("uastasi-local-session");
    if (!raw) return {};
    const session = JSON.parse(raw) as { token?: unknown };
    const token = typeof session?.token === "string" ? session.token.trim() : "";
    return token ? { authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}
