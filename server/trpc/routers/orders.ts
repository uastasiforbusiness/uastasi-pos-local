/**
 * Router tRPC `orders` — comandos de Comandas (F2-10).
 * Delegación a `comandas/service.ts`; transiciones y stock viven en el servicio.
 */

import { z } from "zod";
import {
  ORDER_ORIGINS,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  STATIONS,
} from "../../../shared/types";
import * as comandasService from "../../modules/comandas/service";
import * as configuracionService from "../../modules/configuracion/service";
import { roleMutation, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const READ_ROLES = ["admin", "cashier", "waiter", "kitchen"] as const;
const WRITE_ROLES = ["admin", "cashier", "waiter"] as const;
const STATUS_ROLES = ["admin", "kitchen"] as const;

const listSchema = z
  .object({
    station: z.enum(STATIONS).optional(),
    status: z.enum(ORDER_STATUSES).optional(),
    tableId: z.string().trim().min(1).optional(),
    deliveryId: z.string().trim().min(1).optional(),
    paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
    openOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

const getSchema = z.object({
  orderId: z.string().trim().min(1, "orderId es obligatorio"),
});

const createSchema = z.object({
  commandId: commandIdSchema,
  origin: z.enum(ORDER_ORIGINS),
  tableId: z.string().trim().nullable().optional(),
  customerName: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  zoneId: z.string().trim().nullable().optional(),
  note: z.string().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        qty: z.number().int().min(1),
        note: z.string().optional(),
      }),
    )
    .min(1, "Agrega al menos un producto a la orden."),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
});

const statusSchema = z.object({
  commandId: commandIdSchema,
  orderId: z.string().trim().min(1, "orderId es obligatorio"),
  status: z.enum(ORDER_STATUSES),
  reason: z.string().trim().min(1).optional(),
});

export const ordersRouter = router({
  list: roleQuery(READ_ROLES, listSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return comandasService.listOrders(ctx.db.connection, {
      station: input?.station,
      status: input?.status,
      tableId: input?.tableId,
      deliveryId: input?.deliveryId,
      paymentStatus: input?.paymentStatus,
      openOnly: input?.openOnly,
      limit: input?.limit,
    });
  }),

  get: roleQuery(READ_ROLES, getSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    const order = comandasService.getOrder(ctx.db.connection, input.orderId);
    if (!order) {
      throw new comandasService.ComandasError("NOT_FOUND", `No existe la comanda ${input.orderId}.`);
    }
    return order;
  }),

  create: roleMutation(WRITE_ROLES, createSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return runMutation(
      ctx,
      input,
      { module: "comandas", entity: "order_group", entityId: input.tableId ?? input.customerName },
      tx =>
        comandasService.createOrder(tx, mutationContext(ctx, input.commandId), {
          origin: input.origin,
          tableId: input.tableId,
          customerName: input.customerName,
          phone: input.phone,
          address: input.address,
          zoneId: input.zoneId,
          note: input.note,
          items: input.items,
          paymentMethod: input.paymentMethod,
        }),
    );
  }),

  updateStatus: roleMutation(STATUS_ROLES, statusSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return runMutation(
      ctx,
      input,
      { module: "comandas", entity: "order", entityId: input.orderId },
      tx =>
        comandasService.updateOrderStatus(tx, mutationContext(ctx, input.commandId), {
          orderId: input.orderId,
          status: input.status,
          reason: input.reason,
        }),
    );
  }),
});
