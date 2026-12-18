/**
 * Router tRPC `sales` — ventas y pagos (F2-10).
 * Delega en `ventas/service.ts`; importes siempre en centavos enteros.
 */

import { z } from "zod";
import { PAYMENT_METHODS } from "../../../shared/types";
import * as configuracionService from "../../modules/configuracion/service";
import * as ventasService from "../../modules/ventas/service";
import { roleMutation, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const SALES_ROLES = ["admin", "cashier"] as const;

const listSchema = z
  .object({
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    shiftId: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

const getSchema = z.object({
  saleId: z.string().trim().min(1, "saleId es obligatorio"),
});

const registerSchema = z.object({
  commandId: commandIdSchema,
  orderIds: z.array(z.string().trim().min(1)).min(1, "La venta requiere al menos una comanda."),
  paymentMethod: z.enum(PAYMENT_METHODS),
  payments: z
    .array(
      z.object({
        method: z.enum(["cash", "card", "transfer"]),
        amountCents: z.number().int().positive(),
        label: z.string().trim().optional(),
      }),
    )
    .optional(),
  serviceFeeCents: z.number().int().min(0).optional(),
});

export const salesRouter = router({
  list: roleQuery(SALES_ROLES, listSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return ventasService.listSales(ctx.db.connection, {
      from: input?.from,
      to: input?.to,
      shiftId: input?.shiftId,
      limit: input?.limit,
    });
  }),

  get: roleQuery(SALES_ROLES, getSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    const sale = ventasService.getSale(ctx.db.connection, input.saleId);
    if (!sale) {
      throw new ventasService.VentasError("NOT_FOUND", `No existe la venta ${input.saleId}.`);
    }
    return sale;
  }),

  register: roleMutation(SALES_ROLES, registerSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return runMutation(
      ctx,
      input,
      { module: "ventas", entity: "sale", entityId: input.orderIds[0] },
      tx =>
        ventasService.registerSale(tx, mutationContext(ctx, input.commandId), {
          orderIds: input.orderIds,
          paymentMethod: input.paymentMethod,
          payments: input.payments,
          serviceFeeCents: input.serviceFeeCents,
        }),
    );
  }),
});
