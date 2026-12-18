/**
 * Router tRPC `audit` — visor, exportación, retención y alertas (F2-10).
 * Append-only: este router nunca modifica `audit_log`.
 */

import { z } from "zod";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import * as auditoriaService from "../../modules/auditoria/service";
import * as configuracionService from "../../modules/configuracion/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const filterSchema = z
  .object({
    actor: z.string().trim().min(1).optional(),
    module: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

const emptySchema = z.object({}).optional();

const retentionSetSchema = z.object({
  commandId: commandIdSchema,
  days: z.number().int().min(365, "La retención mínima es de 365 días."),
});

export const auditRouter = router({
  list: adminQuery(filterSchema, ({ ctx, input }) =>
    auditoriaService.listAuditEntries(ctx.db.connection, {
      actorId: input?.actor,
      module: input?.module,
      action: input?.action,
      from: input?.from,
      to: input?.to,
      limit: input?.limit,
    }),
  ),

  export: adminQuery(filterSchema, ({ ctx, input }) =>
    auditoriaService.exportAuditCsv(ctx.db.connection, {
      actorId: input?.actor,
      module: input?.module,
      action: input?.action,
      from: input?.from,
      to: input?.to,
      limit: input?.limit ?? 1000,
    }),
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
            : DEFAULT_SETTINGS.security.audit_retention_days,
      };
    }),

    set: adminMutation(retentionSetSchema, ({ ctx, input }) => {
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

  fraudAlerts: router({
    list: adminQuery(emptySchema, () => auditoriaService.listFraudAlerts()),
  }),
});
