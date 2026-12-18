/**
 * Router tRPC `security` — idle timeouts y rate limits (F2-10).
 * Lee/escribe `settings.session.*` y `settings.security.*` por Configuración.
 */

import { z } from "zod";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import * as accesoService from "../../modules/acceso/service";
import * as configuracionService from "../../modules/configuracion/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

function numericSetting(db: Parameters<typeof configuracionService.getSetting>[0], key: string, fallback: number): number {
  const entry = configuracionService.getSetting(db, key);
  return typeof entry?.value === "number" ? entry.value : fallback;
}

const idleSetSchema = z.object({
  commandId: commandIdSchema,
  cashier: z.number().int().min(5).max(15),
  waiter: z.number().int().min(5).max(15),
  kitchen: z.number().int().min(5).max(15),
  admin: z.number().int().min(5).max(15),
});

const rateSetSchema = z.object({
  commandId: commandIdSchema,
  socket: z.number().int().min(1),
  ip: z.number().int().min(1),
});

const accountReviewSetSchema = z.object({
  commandId: commandIdSchema,
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "La fecha de revisión debe tener formato YYYY-MM-DD.")
    .nullable(),
});

const sessionRevokeSchema = z.object({
  commandId: commandIdSchema,
  employeeId: z.string().trim().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
});

export const securityRouter = router({
  idleTimeouts: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const defaults = DEFAULT_SETTINGS.session;
      return {
        cashier: numericSetting(ctx.db.connection, "session.idle_min_cashier", defaults.idle_min_cashier),
        waiter: numericSetting(ctx.db.connection, "session.idle_min_waiter", defaults.idle_min_waiter),
        kitchen: numericSetting(ctx.db.connection, "session.idle_min_kitchen", defaults.idle_min_kitchen),
        admin: numericSetting(ctx.db.connection, "session.idle_min_admin", defaults.idle_min_admin),
      };
    }),

    set: adminMutation(idleSetSchema, ({ ctx, input }) => {
      const context = mutationContext(ctx, input.commandId);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "session.idleTimeouts" },
        tx => {
          const entries: Array<[string, number]> = [
            ["session.idle_min_cashier", input.cashier],
            ["session.idle_min_waiter", input.waiter],
            ["session.idle_min_kitchen", input.kitchen],
            ["session.idle_min_admin", input.admin],
          ];
          for (const [key, value] of entries) {
            configuracionService.setSetting(tx, {
              ...context,
              key,
              category: "session",
              value,
            });
          }
        },
      );
      return { ok: true as const };
    }),
  }),

  sessions: router({
    list: adminQuery(emptySchema, ({ ctx }) =>
      accesoService.listActiveSessionSummaries(ctx.db.connection),
    ),

    revoke: adminMutation(sessionRevokeSchema, ({ ctx, input }) => {
      const context = { ...mutationContext(ctx, input.commandId), actorRole: ctx.actor.role };
      const result = runMutation(
        ctx,
        input,
        { module: "acceso", entity: "session", entityId: input.employeeId ?? "all" },
        tx =>
          input.employeeId
            ? accesoService.revokeEmployeeSessions(tx, context, {
                employeeId: input.employeeId,
                reason: input.reason,
              })
            : accesoService.invalidateAllSessions(
                tx,
                context,
                {
                  reason: "logout",
                  message: input.reason?.trim() || "Sesiones revocadas desde Seguridad.",
                },
              ),
      );
      return { ok: true as const, revoked: result.revoked };
    }),
  }),

  accountReview: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const value = configuracionService.getSetting(
        ctx.db.connection,
        "security.next_account_review_date",
      )?.value;
      return { date: typeof value === "string" && value.trim() ? value : null };
    }),

    set: adminMutation(accountReviewSetSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "security.next_account_review_date" },
        tx => {
          configuracionService.setSetting(tx, {
            ...mutationContext(ctx, input.commandId),
            key: "security.next_account_review_date",
            category: "security",
            value: input.date,
          });
        },
      );
      return { ok: true as const };
    }),
  }),

  rateLimit: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const defaults = DEFAULT_SETTINGS.security;
      return {
        socket: numericSetting(ctx.db.connection, "security.pin_rate_socket", defaults.pin_rate_socket),
        ip: numericSetting(ctx.db.connection, "security.pin_rate_ip", defaults.pin_rate_ip),
      };
    }),

    set: adminMutation(rateSetSchema, ({ ctx, input }) => {
      const context = mutationContext(ctx, input.commandId);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "security.rateLimit" },
        tx => {
          configuracionService.setSetting(tx, {
            ...context,
            key: "security.pin_rate_socket",
            category: "security",
            value: input.socket,
          });
          configuracionService.setSetting(tx, {
            ...context,
            key: "security.pin_rate_ip",
            category: "security",
            value: input.ip,
          });
        },
      );
      return { ok: true as const };
    }),
  }),
});
