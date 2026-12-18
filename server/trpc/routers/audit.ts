/**
 * Router tRPC `audit` — visor, exportación CSV, retención y señales de fraude
 * (F2-10 / F3-06). Append-only: este router nunca modifica `audit_log`.
 */

import { z } from "zod";
import * as auditoriaService from "../../modules/auditoria/service";
import * as configuracionService from "../../modules/configuracion/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const filterFields = {
  actor: z.string().trim().min(1).optional(),
  actorId: z.string().trim().min(1).optional(),
  actor_id: z.string().trim().min(1).optional(),
  module: z.string().trim().min(1).optional(),
  action: z.string().trim().min(1).optional(),
  entity: z.string().trim().min(1).optional(),
  entityType: z.string().trim().min(1).optional(),
  entity_type: z.string().trim().min(1).optional(),
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  offset: z.number().int().min(0).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(1000).optional(),
};

const filterObjectSchema = z.object(filterFields);
const filterSchema = z
  .object({
    ...filterFields,
    filters: filterObjectSchema.optional(),
  })
  .optional();

const emptySchema = z.object({}).optional();

const rangeSchema = z
  .object({
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
  })
  .optional();

const retentionSetSchema = z.object({
  commandId: commandIdSchema,
  days: z.number().int(),
});

export const auditRouter = router({
  list: adminQuery(filterSchema, ({ ctx, input }) =>
    auditoriaService.listAuditEntries(ctx.db.connection, input ?? {}),
  ),

  export: adminQuery(filterSchema, ({ ctx, input }) =>
    auditoriaService.exportAuditCsv(ctx.db.connection, input ?? {}),
  ),

  exportCsv: adminQuery(filterSchema, ({ ctx, input }) =>
    auditoriaService.exportAuditCsv(ctx.db.connection, input ?? {}),
  ),

  retention: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const entry = configuracionService.getSetting(
        ctx.db.connection,
        "security.audit_retention_days",
      );
      return {
        days:
          typeof entry?.value === "number"
            ? entry.value
            : auditoriaService.RETENTION_MINIMUM_DAYS,
      };
    }),

    set: adminMutation(retentionSetSchema, ({ ctx, input }) => {
      // Validación Zod con error canónico RETENTION_BELOW_MINIMUM (P-26).
      auditoriaService.parseRetentionDays(input.days);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "security.audit_retention_days" },
        tx =>
          configuracionService.setSetting(tx, {
            ...mutationContext(ctx, input.commandId),
            key: "security.audit_retention_days",
            category: "security",
            value: input.days,
          }),
      );
      return { ok: true as const };
    }),
  }),

  fraudSignals: adminQuery(rangeSchema, ({ ctx, input }) =>
    auditoriaService.fraudSignals(ctx.db.connection, {
      ...(input?.from ? { from: input.from } : {}),
      ...(input?.to ? { to: input.to } : {}),
    }),
  ),

  fraudAlerts: router({
    list: adminQuery(filterSchema, ({ ctx, input }) => {
      const normalized = auditoriaService.normalizeAuditFilter(input ?? {});
      return auditoriaService.fraudSignals(ctx.db.connection, {
        ...(normalized.from ? { from: normalized.from } : {}),
        ...(normalized.to ? { to: normalized.to } : {}),
      });
    }),
  }),
});
