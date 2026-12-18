import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "../../../server/routers";

export const trpc = createTRPCReact<AppRouter>();

/**
 * Cabeceras de sesión para tRPC.
 *
 * La sesión local de la estación guarda `{ token, employee }` en
 * `sessionStorage` (solo el token de sesión mínimo, `RT-01`). El servidor toma
 * el actor para el guard de Acceso; nunca se envían PINs.
 */
export function getTrpcHeaders(): Record<string, string> {
  if (typeof sessionStorage === "undefined") return {};
  try {
    const raw = sessionStorage.getItem("uastasi-local-session");
    if (!raw) return {};
    const session = JSON.parse(raw) as {
      token?: unknown;
      employee?: { id?: unknown; name?: unknown; role?: unknown };
    };
    const employee = session.employee;
    if (
      typeof employee?.id !== "string" ||
      typeof employee?.role !== "string" ||
      !employee.id ||
      !employee.role
    ) {
      return {};
    }
    const headers: Record<string, string> = {
      "x-pos-actor": JSON.stringify({
        id: employee.id,
        name: typeof employee.name === "string" && employee.name ? employee.name : employee.id,
        role: employee.role,
      }),
    };
    if (typeof session.token === "string" && session.token) {
      headers.authorization = `Bearer ${session.token}`;
    }
    return headers;
  } catch {
    return {};
  }
}
