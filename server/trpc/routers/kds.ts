/**
 * Router tRPC `kds` — vista de Comandas para cocina/barra (F2-10, RT-14).
 * No posee tablas ni lógica propia: delega en `comandas/service.ts`.
 */

import { z } from "zod";
import { ORDER_STATUSES, STATIONS } from "../../../shared/types";
import * as comandasService from "../../modules/comandas/service";
import { roleMutation, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const KDS_ROLES = ["admin", "kitchen"] as const;

const listSchema = z
  .object({
    station: z.enum(STATIONS).optional(),
    status: z.enum(ORDER_STATUSES).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

const statusSchema = z.object({
  commandId: commandIdSchema,
  orderId: z.string().trim().min(1, "orderId es obligatorio"),
  status: z.enum(ORDER_STATUSES),
  reason: z.string().trim().min(1).optional(),
});

export const kdsRouter = router({
  list: roleQuery(KDS_ROLES, listSchema, ({ ctx, input }) =>
    comandasService.listOrders(ctx.db.connection, {
      station: input?.station,
      status: input?.status,
      limit: input?.limit,
    }),
  ),

  updateStatus: roleMutation(KDS_ROLES, statusSchema, ({ ctx, input }) =>
    runMutation(
      ctx,
      input,
      { module: "comandas", entity: "order", entityId: input.orderId },
      tx =>
        comandasService.updateOrderStatus(tx, mutationContext(ctx, input.commandId), {
          orderId: input.orderId,
          status: input.status,
          reason: input.reason,
        }),
    ),
  ),
});
