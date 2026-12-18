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

    csv: roleQuery(["admin", "cashier"], operationalSchema, ({ ctx, input }) => {
      const report = reportesService.buildReports(ctx.db.connection, {
        shiftId: input?.shiftId,
        from: input?.from,
        to: input?.to,
        now: input?.now,
      });
      const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
      const rows: Array<[string, string | number]> = [
        ["generado_en", report.generatedAt],
        ["desde", report.window.from],
        ["hasta", report.window.to],
        ["ventas", report.salesCount],
        ["ingresos_centavos", report.revenueCents],
        ["subtotal_centavos", report.subtotalCents],
        ["iva_centavos", report.taxCents],
        ["costo_producto_centavos", report.productCostCents],
        ["ticket_promedio_centavos", report.averageTicketCents],
        ["horas_laborales", report.labor.hours],
        ["costo_laboral_aproximado_centavos", report.labor.costCents],
        ["utilidad_aproximada_centavos", report.approximateProfitCents],
        ["stock_bajo", report.lowStock.length],
      ];
      const csv = ["indicador,valor", ...rows.map(([key, value]) => `${escape(key)},${escape(value)}`)].join("\n");
      return {
        fileName: "reporte-operativo.csv",
        csv,
        count: rows.length,
        fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
      };
    }),
  }),

  audit: router({
    list: adminQuery(auditReportSchema, ({ ctx, input }) =>
      reportesService.buildAuditReport(ctx.db.connection, input ?? {}),
    ),

    csv: adminQuery(auditReportSchema, ({ ctx, input }) => {
      const report = reportesService.buildAuditReport(ctx.db.connection, input ?? {});
      const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
      const header = ["fecha", "actor", "modulo", "accion", "entidad", "detalle"].join(",");
      const lines = report.entries.map(entry =>
        [
          entry.createdAt,
          entry.actorName,
          entry.module,
          entry.action,
          entry.entity,
          entry.detail ?? "",
        ]
          .map(escape)
          .join(","),
      );
      const csv = [header, ...lines].join("\n");
      return {
        fileName: "reporte-auditoria.csv",
        csv,
        count: report.entries.length,
        fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
      };
    }),
  }),
});
