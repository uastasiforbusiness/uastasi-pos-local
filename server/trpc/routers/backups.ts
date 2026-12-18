/**
 * Router tRPC `backups` — respaldos, restauración y política (F2-10, admin-only).
 * Delega en `respaldos/service.ts` y Configuración; los comandos llevan commandId.
 */

import { z } from "zod";
import { DEFAULT_SETTINGS } from "../../../shared/settings";
import {
  ensureProcessedCommandsSchema,
  replayProcessedCommand,
  runIdempotentCommand,
} from "../../middlewares/idempotency";
import * as configuracionService from "../../modules/configuracion/service";
import * as respaldosService from "../../modules/respaldos/service";
import type { BackupMeta } from "../../../shared/types";
import { adminMutation, adminQuery, router } from "../trpc";
import {
  commandIdSchema,
  idempotentCommand,
  mutationContext,
  runMutation,
} from "./helpers";

const emptySchema = z.object({}).optional();

const createSchema = z.object({
  commandId: commandIdSchema,
});

const restoreSchema = z.object({
  commandId: commandIdSchema,
  fileId: z.string().trim().min(1, "fileId es obligatorio"),
  reason: z.string().trim().min(1, "El motivo de la restauración es obligatorio.").max(300),
  confirmation: z
    .string()
    .trim()
    .optional()
    .refine(value => value === undefined || value === "RESTORE", {
      message: 'Debes escribir "RESTORE" para confirmar la restauración.',
    }),
});

const scheduleSetSchema = z.object({
  commandId: commandIdSchema,
  intervalMinutes: z.number().int().min(1).optional(),
  externalPath: z.string().nullable().optional(),
  closeOfShift: z.boolean().optional(),
});

function settingValue<T>(
  db: Parameters<typeof configuracionService.getSetting>[0],
  key: string,
  fallback: T,
): T {
  const entry = configuracionService.getSetting(db, key);
  return (entry?.value as T | undefined) ?? fallback;
}

export const backupsRouter = router({
  list: adminQuery(emptySchema, ({ ctx }) => respaldosService.listBackups(ctx.db)),

  create: adminMutation(createSchema, ({ ctx, input }) => {
    // El respaldo hace checkpoint/copia y abre su propia transacción: la reserva
    // idempotente se consulta antes y se persiste después para no mezclar locks.
    ensureProcessedCommandsSchema(ctx.db.connection);
    const command = idempotentCommand(ctx, input, { module: "respaldos", entity: "backup" });
    const replay = replayProcessedCommand<BackupMeta>(ctx.db.connection, command);
    if (replay) return replay.result;
    const meta = respaldosService.createBackup(
      ctx.db,
      mutationContext(ctx, input.commandId),
    );
    runIdempotentCommand(ctx.db, command, () => meta);
    return meta;
  }),

  restore: adminMutation(restoreSchema, ({ ctx, input }) => {
    ensureProcessedCommandsSchema(ctx.db.connection);
    const command = idempotentCommand(ctx, input, {
      module: "respaldos",
      entity: "backup",
      entityId: input.fileId,
    });
    const replay = replayProcessedCommand<{ ok: true }>(ctx.db.connection, command);
    if (replay) return replay.result;

    const restored = respaldosService.restoreBackup(
      ctx.db,
      mutationContext(ctx, input.commandId),
      { fileId: input.fileId, reason: input.reason },
    );
    try {
      return runIdempotentCommand(restored.client, command, () => ({ ok: true as const }))
        .result;
    } finally {
      if (!restored.client.isClosed) restored.client.close();
    }
  }),

  status: adminQuery(emptySchema, ({ ctx }) => {
    const defaults = DEFAULT_SETTINGS.backups;
    const state = respaldosService.getBackupSchedulerState(ctx.db);
    return {
      intervalMinutes: settingValue(
        ctx.db.connection,
        "backups.interval_minutes",
        defaults.interval_minutes,
      ),
      externalPath:
        settingValue<string | null>(
          ctx.db.connection,
          "backups.external_path",
          defaults.external_path,
        ) ?? "",
      closeOfShift: settingValue(
        ctx.db.connection,
        "backups.close_of_shift",
        defaults.close_of_shift,
      ),
      // RN-BAK-01 / ESP-CFG-94: el respaldo periódico siempre está activo.
      autoEnabled: true,
      lastAutoAt: state.lastAutoAt,
      lastAutoFileId: state.lastAutoFileId,
      lastAutoAttemptAt: state.lastAutoAttemptAt,
      lastAutoError: state.lastAutoError,
      lastExternalAt: state.lastExternalAt,
      lastExternalError: state.lastExternalError,
      health: respaldosService.getBackupHealth(ctx.db),
    };
  }),

  schedule: router({
    get: adminQuery(emptySchema, ({ ctx }) => {
      const defaults = DEFAULT_SETTINGS.backups;
      return {
        intervalMinutes: settingValue(
          ctx.db.connection,
          "backups.interval_minutes",
          defaults.interval_minutes,
        ),
        externalPath:
          settingValue<string | null>(
            ctx.db.connection,
            "backups.external_path",
            defaults.external_path,
          ) ?? "",
        closeOfShift: settingValue(
          ctx.db.connection,
          "backups.close_of_shift",
          defaults.close_of_shift,
        ),
      };
    }),

    set: adminMutation(scheduleSetSchema, ({ ctx, input }) => {
      const context = mutationContext(ctx, input.commandId);
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "settings", entityId: "backups.schedule" },
        tx => {
          const defaults = DEFAULT_SETTINGS.backups;
          const entries: Array<[string, unknown]> = [];
          if (input.intervalMinutes !== undefined) {
            entries.push(["backups.interval_minutes", input.intervalMinutes]);
          }
          if (input.externalPath !== undefined) {
            entries.push(["backups.external_path", input.externalPath ?? null]);
          }
          if (input.closeOfShift !== undefined) {
            entries.push(["backups.close_of_shift", input.closeOfShift]);
          }
          if (entries.length === 0) {
            entries.push([
              "backups.interval_minutes",
              settingValue(tx.connection, "backups.interval_minutes", defaults.interval_minutes),
            ]);
          }
          for (const [key, value] of entries) {
            configuracionService.setSetting(tx, {
              ...context,
              key,
              category: "backups",
              value,
            });
          }
        },
      );
      return { ok: true as const };
    }),
  }),
});
