/**
 * Router tRPC `cash` — turnos y movimientos de efectivo (F2-10).
 * Delega en `caja/service.ts`; el corte se calcula en centavos.
 */

import { z } from "zod";
import { CASH_MOVEMENT_TYPES } from "../../../shared/types";
import * as cajaService from "../../modules/caja/service";
import * as configuracionService from "../../modules/configuracion/service";
import * as respaldosService from "../../modules/respaldos/service";
import { adminMutation, adminQuery, roleMutation, roleQuery, router } from "../trpc";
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

const cashSettingsSetSchema = z.object({
  commandId: commandIdSchema,
  minimumOpeningCents: z.number().int().min(0),
  cashRoundingCents: z.union([z.literal(50), z.literal(100), z.literal(500), z.literal(1000)]),
  movementTypes: z.array(z.string().trim().min(1)).optional(),
});

export const cashRouter = router({
  settings: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const read = (key: string, fallback: unknown) =>
        configuracionService.getSetting(ctx.db.connection, key)?.value ?? fallback;
      return {
        minimumOpeningCents: read("cash.min_fund_cents", 0) as number,
        cashRoundingCents: read("cash.rounding_cents", 50) as number,
        movementTypes: read("cash.movement_types", []) as string[],
      };
    }),

    set: adminMutation(cashSettingsSetSchema, ({ ctx, input }) => {
      const context = mutationContext(ctx, input.commandId);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "cash.settings" },
        tx => {
          const entries: Array<[string, unknown]> = [
            ["cash.min_fund_cents", input.minimumOpeningCents],
            ["cash.rounding_cents", input.cashRoundingCents],
          ];
          if (input.movementTypes !== undefined) {
            entries.push(["cash.movement_types", input.movementTypes.map(item => item.trim())]);
          }
          for (const [key, value] of entries) {
            configuracionService.setSetting(tx, {
              ...context,
              key,
              category: "cash",
              value,
            });
          }
        },
      );
      return { ok: true as const };
    }),
  }),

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
