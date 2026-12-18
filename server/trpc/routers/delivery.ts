/**
 * Router tRPC `delivery` — zonas y fees de reparto (F2-10, admin-only).
 * Delega en `delivery/service.ts`; montos en centavos enteros.
 */

import { z } from "zod";
import * as deliveryService from "../../modules/delivery/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

const zoneCreateSchema = z.object({
  commandId: commandIdSchema,
  name: z.string().trim().min(1, "name es obligatorio"),
  feeCents: z.number().int().min(0, "feeCents debe ser un entero de centavos ≥ 0"),
  promisedMinutes: z.number().int().positive().optional(),
  active: z.boolean().optional(),
});

const zoneUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  name: z.string().trim().min(1).optional(),
  feeCents: z.number().int().min(0).optional(),
  promisedMinutes: z.number().int().positive().optional(),
  active: z.boolean().optional(),
});

const zoneIdCommandSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
});

export const deliveryRouter = router({
  deliveryZones: router({
    list: adminQuery(emptySchema, ({ ctx }) =>
      deliveryService.listDeliveryZones(ctx.db.connection),
    ),

    create: adminMutation(zoneCreateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "delivery", entity: "delivery_zone", entityId: input.name },
        tx =>
          deliveryService.createDeliveryZone(tx, mutationContext(ctx, input.commandId), {
            name: input.name,
            feeCents: input.feeCents,
            promisedMinutes: input.promisedMinutes,
            active: input.active,
          }),
      ),
    ),

    update: adminMutation(zoneUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "delivery", entity: "delivery_zone", entityId: input.id },
        tx => {
          const current = deliveryService.getDeliveryZone(tx.connection, input.id);
          if (!current) {
            throw new deliveryService.DeliveryError(
              "NOT_FOUND",
              `No existe la zona de delivery ${input.id}.`,
            );
          }
          return deliveryService.updateDeliveryZone(tx, mutationContext(ctx, input.commandId), {
            id: input.id,
            name: input.name ?? current.name,
            feeCents: input.feeCents ?? current.feeCents,
            promisedMinutes: input.promisedMinutes ?? current.promisedMinutes,
            active: input.active ?? current.active,
          });
        },
      ),
    ),

    deactivate: adminMutation(zoneIdCommandSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "delivery", entity: "delivery_zone", entityId: input.id },
        tx =>
          deliveryService.deactivateDeliveryZone(
            tx,
            mutationContext(ctx, input.commandId),
            input.id,
          ),
      );
      return { ok: true as const };
    }),
  }),
});
