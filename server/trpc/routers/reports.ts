/**
 * Router tRPC `reports` — umbrales, reporte operativo y reporte de auditoría (F2-10).
 * Lecturas read-only sobre services; umbrales se escriben vía Configuración.
 */

import { z } from "zod";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import * as configuracionService from "../../modules/configuracion/service";
import * as reportesService from "../../modules/reportes/service";
import { adminMutation, adminQuery, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

function numberSetting(
  db: Parameters<typeof configuracionService.getSetting>[0],
  key: string,
  fallback: number,
): number {
  const entry = configuracionService.getSetting(db, key);
  return typeof entry?.value === "number" ? entry.value : fallback;
}

const thresholdsSetSchema = z
  .object({
    commandId: commandIdSchema,
    laborTargetMin: z.number().int().min(0).max(100),
    laborTargetMax: z.number().int().min(0).max(100),
    lowStockDefault: z.number().int().min(0),
  })
  .refine(input => input.laborTargetMin <= input.laborTargetMax, {
    message: "laborTargetMin no puede ser mayor que laborTargetMax.",
    path: ["laborTargetMax"],
  });

const operationalSchema = z
  .object({
    shiftId: z.string().trim().min(1).optional(),
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    now: z.string().trim().min(1).optional(),
  })
  .optional();

const auditReportSchema = z
  .object({
    actor: z.string().trim().min(1).optional(),
    module: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

export const reportsRouter = router({
  thresholds: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const defaults = DEFAULT_SETTINGS.reports;
      return {
        laborTargetMin: numberSetting(
          ctx.db.connection,
          "reports.labor_target_pct_min",
          defaults.labor_target_pct_min,
        ),
        laborTargetMax: numberSetting(
          ctx.db.connection,
          "reports.labor_target_pct_max",
          defaults.labor_target_pct_max,
        ),
        lowStockDefault: numberSetting(
          ctx.db.connection,
          "reports.low_stock_default",
          defaults.low_stock_default,
        ),
      };
    }),

    set: adminMutation(thresholdsSetSchema, ({ ctx, input }) => {
      const context = mutationContext(ctx, input.commandId);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "reports.thresholds" },
        tx => {
          const entries: Array<[string, number]> = [
            ["reports.labor_target_pct_min", input.laborTargetMin],
            ["reports.labor_target_pct_max", input.laborTargetMax],
            ["reports.low_stock_default", input.lowStockDefault],
          ];
          for (const [key, value] of entries) {
            configuracionService.setSetting(tx, {
              ...context,
              key,
              category: "reports",
              value,
            });
          }
        },
      );
      return { ok: true as const };
    }),
  }),

  operational: router({
    list: roleQuery(["admin", "cashier"], operationalSchema, ({ ctx, input }) =>
      reportesService.buildReports(ctx.db.connection, {
        shiftId: input?.shiftId,
        from: input?.from,
        to: input?.to,
        now: input?.now,
      }),
    ),
  }),

  audit: router({
    list: adminQuery(auditReportSchema, ({ ctx, input }) =>
      reportesService.buildAuditReport(ctx.db.connection, input ?? {}),
    ),
  }),
});
