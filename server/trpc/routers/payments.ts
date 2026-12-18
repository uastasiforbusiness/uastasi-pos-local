/**
 * Router tRPC `payments` — métodos de pago (F2-10).
 * Delega en `ventas/service.ts`; nunca guarda datos de tarjeta.
 */

import { z } from "zod";
import * as ventasService from "../../modules/ventas/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

const methodUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  opensDrawer: z.boolean().optional(),
  requiresChange: z.boolean().optional(),
  active: z.boolean().optional(),
});

export const paymentsRouter = router({
  paymentMethods: router({
    list: adminQuery(emptySchema, ({ ctx }) =>
      ventasService.listPaymentMethods(ctx.db.connection),
    ),

    update: adminMutation(methodUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "ventas", entity: "payment_method", entityId: input.id },
        tx => {
          const current = ventasService
            .listPaymentMethods(tx.connection)
            .find(method => method.id === input.id);
          if (!current) {
            throw new ventasService.VentasError(
              "NOT_FOUND",
              `No existe el método de pago ${input.id}.`,
            );
          }
          return ventasService.savePaymentMethod(tx, mutationContext(ctx, input.commandId), {
            code: current.code,
            name: current.name,
            requiresChange: input.requiresChange ?? current.requiresChange,
            opensDrawer: input.opensDrawer ?? current.opensDrawer,
            active: input.active ?? current.active,
          });
        },
      ),
    ),
  }),
});
