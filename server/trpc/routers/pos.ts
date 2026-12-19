/**
 * Router tRPC `pos` — proyección operativa para la pantalla POS (F2-11).
 * Lee exclusivamente de v2; no toca el blob legacy.
 */
import { z } from "zod";
import { roleQuery, router } from "../trpc";
import { buildPosOperational } from "../posOperational";

const operationalRoles = ["admin", "cashier", "waiter", "kitchen", "courier"] as const;

export const posRouter = router({
  operational: roleQuery(
    operationalRoles,
    z.object({}).optional(),
    ({ ctx }) => buildPosOperational(ctx.db.connection),
  ),
});