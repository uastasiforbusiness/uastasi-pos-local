/**
 * Router tRPC `reports` — reportes operativos, CSV, umbrales y auditoría/fraude
 * (F2-10, F4-04). Lecturas read-only sobre services; umbrales se escriben vía
 * Configuración con auditoría e idempotencia. Las exportaciones se auditan
 * (quién exporta qué) sin mutar ventas, caja ni inventario.
 */

import { z } from "zod";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import { PAYMENT_METHODS } from "../../../shared/types";
import { createAuditService } from "../../modules/auditoria/service";
import * as configuracionService from "../../modules/configuracion/service";
import * as reportesService from "../../modules/reportes/service";
import { adminMutation, adminQuery, roleQuery, router, type ResolvedTrpcContext } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();
const OPERATIONAL_ROLES = ["admin", "cashier"] as const;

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

const adminThresholdsSetSchema = z
  .object({
    commandId: commandIdSchema,
    laborTargetMin: z.number().int().min(0).max(100),
    laborTargetMax: z.number().int().min(0).max(100),
    lowStockDefault: z.number().int().min(0),
    cashDifferencePercent: z.number().int().min(0).max(100),
    cashDifferenceCents: z.number().int().min(0),
    maxDiscountPercent: z.number().int().min(0).max(100),
    maxDiscountCents: z.number().int().min(0),
    fraudSignalsEnabled: z.boolean(),
  })
  .refine(input => input.laborTargetMin <= input.laborTargetMax, {
    message: "laborTargetMin no puede ser mayor que laborTargetMax.",
    path: ["laborTargetMax"],
  });

const filterFields = {
  shiftId: z.string().trim().min(1).optional(),
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
  now: z.string().trim().min(1).optional(),
  cashierId: z.string().trim().min(1).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
};

const operationalSchema = z.object(filterFields).optional();
const csvDatasetSchema = z.enum(["sales", "payments", "products", "cash"]);
const salesCsvSchema = z
  .object({
    ...filterFields,
    dataset: csvDatasetSchema.optional(),
  })
  .optional();

const auditReportSchema = z
  .object({
    actor: z.string().trim().min(1).optional(),
    module: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(10_000).optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .optional();

const fraudSignalsSchema = z
  .object({
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  })
  .optional();

const fraudEntriesSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(200),
});

function recordExportAudit(
  ctx: ResolvedTrpcContext,
  kind: string,
  fileName: string,
  count: number,
  filters: unknown,
): void {
  createAuditService(ctx.db.connection, {
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    deviceId: ctx.deviceId,
    ip: ctx.ip,
  }).record({
    module: "reportes",
    entity: "report_export",
    entityId: kind,
    action: "export",
    detail: `Exportación CSV de ${kind}`,
    newValue: { report: kind, fileName, count, filters },
  });
}

function viewerOf(ctx: ResolvedTrpcContext) {
  return { id: ctx.actor.id, role: ctx.actor.role };
}

export const reportsRouter = router({
  /* Compatibilidad F2-10: umbrales heredados (solo los tres campos originales). */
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

  /* Compatibilidad F2-10 / F4-05: reporte operativo y auditoría heredados. */
  operational: router({
    list: roleQuery(OPERATIONAL_ROLES, operationalSchema, ({ ctx, input }) =>
      reportesService.buildShiftReport(ctx.db.connection, viewerOf(ctx), input ?? {}),
    ),

    csv: roleQuery(OPERATIONAL_ROLES, operationalSchema, ({ ctx, input }) => {
      const report = reportesService.buildShiftReport(ctx.db.connection, viewerOf(ctx), input ?? {});
      const file = reportesService.buildCsv([
        ["indicador", "valor"],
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
      ]);
      const fileName = "reporte-operativo.csv";
      recordExportAudit(ctx, "operational", fileName, file.count, input ?? {});
      return {
        fileName,
        csv: file.csv,
        count: file.count,
        fileUrl: `data:text/csv;charset=utf-8,${encodeURIComponent(file.csv)}`,
      };
    }),
  }),

  audit: router({
    list: adminQuery(auditReportSchema, ({ ctx, input }) =>
      reportesService.buildAuditReport(ctx.db.connection, input ?? {}),
    ),

    csv: adminQuery(auditReportSchema, ({ ctx, input }) => {
      const file = reportesService.buildAuditCsv(ctx.db.connection, input ?? {});
      recordExportAudit(ctx, "audit", file.fileName, file.count, input ?? {});
      return file;
    }),
  }),

  /* F4-04: reportes operativos por turno, filtros y paginado. */
  sales: router({
    list: roleQuery(OPERATIONAL_ROLES, operationalSchema, ({ ctx, input }) =>
      reportesService.buildSalesReportPage(ctx.db.connection, viewerOf(ctx), input ?? {}),
    ),

    csv: roleQuery(OPERATIONAL_ROLES, salesCsvSchema, ({ ctx, input }) => {
      const file = reportesService.buildSalesCsv(
        ctx.db.connection,
        viewerOf(ctx),
        input ?? {},
        input?.dataset ?? "sales",
      );
      recordExportAudit(ctx, `operational_${input?.dataset ?? "sales"}`, file.fileName, file.count, {
        ...(input ?? {}),
        dataset: input?.dataset ?? "sales",
      });
      return file;
    }),
  }),

  shift: router({
    list: roleQuery(OPERATIONAL_ROLES, emptySchema, ({ ctx }) =>
      reportesService.listShiftOptions(ctx.db.connection, viewerOf(ctx)),
    ),

    summary: roleQuery(OPERATIONAL_ROLES, operationalSchema, ({ ctx, input }) =>
      reportesService.buildShiftReport(ctx.db.connection, viewerOf(ctx), input ?? {}),
    ),
  }),

  /* F4-04: solo Admin — umbrales, señales de fraude y auditoría paginada. */
  admin: router({
    thresholds: router({
      get: adminQuery(emptySchema, ({ ctx }) => {
        const thresholds = reportesService.getReportThresholds(ctx.db.connection);
        return {
          ...thresholds,
          warnings: reportesService.reportThresholdWarnings(thresholds),
        };
      }),

      set: adminMutation(adminThresholdsSetSchema, ({ ctx, input }) => {
        const context = mutationContext(ctx, input.commandId);
        runMutation(
          ctx,
          input,
          { module: "settings", entity: "settings", entityId: "reports.admin.thresholds" },
          tx => {
            const entries: Array<[string, unknown]> = [
              ["reports.labor_target_pct_min", input.laborTargetMin],
              ["reports.labor_target_pct_max", input.laborTargetMax],
              ["reports.low_stock_default", input.lowStockDefault],
              ["reports.cash_difference_percent", input.cashDifferencePercent],
              ["reports.cash_difference_cents", input.cashDifferenceCents],
              ["reports.max_discount_percent", input.maxDiscountPercent],
              ["reports.max_discount_cents", input.maxDiscountCents],
              ["reports.fraud_signals_enabled", input.fraudSignalsEnabled],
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

    fraudSignals: router({
      list: adminQuery(fraudSignalsSchema, ({ ctx, input }) =>
        reportesService.buildFraudSignalsPage(ctx.db.connection, input ?? {}),
      ),

      entries: adminQuery(fraudEntriesSchema, ({ ctx, input }) =>
        reportesService.listFraudSignalEntries(ctx.db.connection, input.ids),
      ),

      csv: adminQuery(fraudSignalsSchema, ({ ctx, input }) => {
        const file = reportesService.buildFraudSignalsCsv(ctx.db.connection, input ?? {});
        recordExportAudit(ctx, "fraud_signals", file.fileName, file.count, input ?? {});
        return file;
      }),
    }),

    audit: router({
      list: adminQuery(auditReportSchema, ({ ctx, input }) =>
        reportesService.buildAuditPage(ctx.db.connection, input ?? {}),
      ),

      csv: adminQuery(auditReportSchema, ({ ctx, input }) => {
        const file = reportesService.buildAuditCsv(ctx.db.connection, input ?? {});
        recordExportAudit(ctx, "admin_audit", file.fileName, file.count, input ?? {});
        return file;
      }),
    }),
  }),
});
