/**
 * Router tRPC `cash` — turnos y movimientos de efectivo (F2-10).
 * Delega en `caja/service.ts`; el corte se calcula en centavos.
 */

import { z } from "zod";
import { CASH_MOVEMENT_TYPES } from "../../../shared/types";
import * as cajaService from "../../modules/caja/service";
import * as configuracionService from "../../modules/configuracion/service";
import * as respaldosService from "../../modules/respaldos/service";
import { roleMutation, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const CASH_ROLES = ["admin", "cashier"] as const;

const emptySchema = z.object({}).optional();

const openSchema = z.object({
  commandId: commandIdSchema,
  openingFloatCents: z.number().int().min(0),
});

const closeSchema = z.object({
  commandId: commandIdSchema,
  countedCashCents: z.number().int().min(0),
});

const movementSchema = z.object({
  commandId: commandIdSchema,
  type: z.enum(CASH_MOVEMENT_TYPES),
  amountCents: z.number().int().positive(),
  reason: z.string().trim().min(1, "El motivo del movimiento es obligatorio."),
});

const shiftsSchema = z
  .object({
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

const shiftIdSchema = z.object({
  shiftId: z.string().trim().min(1, "shiftId es obligatorio"),
});

export const cashRouter = router({
  current: roleQuery(CASH_ROLES, emptySchema, ({ ctx }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return cajaService.getOpenShift(ctx.db.connection);
  }),

  open: roleMutation(CASH_ROLES, openSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return runMutation(
      ctx,
      input,
      { module: "caja", entity: "shift", entityId: input.commandId },
      tx =>
        cajaService.openShift(tx, mutationContext(ctx, input.commandId), {
          openingFloatCents: input.openingFloatCents,
        }),
    );
  }),

  close: roleMutation(CASH_ROLES, closeSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    const context = mutationContext(ctx, input.commandId);
    // F3-04: respaldo pre-cierre (estado previo al corte) fuera de la transacción.
    const openShift = cajaService.getOpenShift(ctx.db.connection);
    if (openShift && ctx.db.path !== ":memory:") {
      try {
        respaldosService.createPreCloseBackup(ctx.db, context, openShift.id);
      } catch (error) {
        console.error(
          "[backup-close] No fue posible crear el respaldo pre-cierre:",
          error instanceof Error ? error.message : error,
        );
      }
    }
    const result = runMutation(
      ctx,
      input,
      { module: "caja", entity: "shift", entityId: input.commandId },
      tx =>
        cajaService.closeShift(tx, context, {
          countedCashCents: input.countedCashCents,
        }),
    );
    // F3-04: respaldo post-cierre con el turno ya confirmado.
    if (ctx.db.path !== ":memory:") {
      try {
        respaldosService.createPostCloseBackup(ctx.db, context, result.shift.id);
      } catch (error) {
        console.error(
          "[backup-close] No fue posible crear el respaldo post-cierre:",
          error instanceof Error ? error.message : error,
        );
      }
    }
    return result;
  }),

  addMovement: roleMutation(CASH_ROLES, movementSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return runMutation(
      ctx,
      input,
      { module: "caja", entity: "cash_movement", entityId: input.commandId },
      tx =>
        cajaService.addCashMovement(tx, mutationContext(ctx, input.commandId), {
          type: input.type,
          amountCents: input.amountCents,
          reason: input.reason,
        }),
    );
  }),

  shifts: roleQuery(CASH_ROLES, shiftsSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return cajaService.listShifts(ctx.db.connection, input?.limit);
  }),

  movements: roleQuery(CASH_ROLES, shiftIdSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return cajaService.listCashMovements(ctx.db.connection, input.shiftId);
  }),

  expected: roleQuery(CASH_ROLES, shiftIdSchema, ({ ctx, input }) => {
    configuracionService.assertOnboardingComplete(ctx.db.connection);
    return {
      expectedCents: cajaService.expectedCashCents(ctx.db.connection, input.shiftId),
    };
  }),
});
