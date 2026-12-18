/**
 * Router tRPC `settings` — adaptador delgado de Configuración (F2-10).
 * Valida Zod, guard admin, idempotencia y delega en `configuracion/service.ts`.
 */

import { z } from "zod";
import { SETTINGS_CATEGORIES } from "../../../shared/settings";
import * as configuracionService from "../../modules/configuracion/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const categorySchema = z.enum(SETTINGS_CATEGORIES);

const getSchema = z.object({
  key: z.string().trim().min(1, "key es obligatorio"),
});

const setSchema = z.object({
  commandId: commandIdSchema,
  key: z.string().trim().min(1, "key es obligatorio"),
  category: categorySchema,
  value: z.unknown(),
});

const listSchema = z
  .object({
    category: categorySchema.optional(),
  })
  .optional();

export const settingsRouter = router({
  get: adminQuery(getSchema, ({ ctx, input }) => {
    const entry = configuracionService.getSetting(ctx.db.connection, input.key);
    if (!entry) {
      throw new configuracionService.ConfiguracionError(
        "NOT_FOUND",
        `No existe el setting ${input.key}.`,
      );
    }
    return { value: entry.value, category: entry.category, updated_at: entry.updatedAt };
  }),

  set: adminMutation(setSchema, ({ ctx, input }) => {
    runMutation(
      ctx,
      input,
      { module: "settings", entity: "settings", entityId: input.key },
      tx =>
        configuracionService.setSetting(tx, {
          ...mutationContext(ctx, input.commandId),
          key: input.key,
          category: input.category,
          value: input.value,
        }),
    );
    return { ok: true as const };
  }),

  list: adminQuery(listSchema, ({ ctx, input }) =>
    configuracionService.listSettings(ctx.db.connection, input?.category),
  ),
});
