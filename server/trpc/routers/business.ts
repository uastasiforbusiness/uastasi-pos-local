/**
 * Router tRPC `business` — negocio, perfil, feature flags y onboarding (F2-10).
 * Todo delega en `configuracion/service.ts`; sin lógica de negocio en el router.
 */

import { z } from "zod";
import * as configuracionService from "../../modules/configuracion/service";
import { seedMissingLegacyBaseline } from "../../db/migrations/legacyBaseline";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const emptySchema = z.object({}).optional();

/**
 * Completa el onboarding garantizando que una instalación fresca tenga el
 * catálogo/topología legacy sembrado en v2 antes de validar los pasos 4 y 5.
 * Se ejecuta en la misma transacción; si falla, no se completa.
 */
export function completeOnboardingWithLegacyBaseline(
  tx: Parameters<typeof configuracionService.completeOnboarding>[0],
  context: Parameters<typeof configuracionService.completeOnboarding>[1],
): ReturnType<typeof configuracionService.completeOnboarding> {
  seedMissingLegacyBaseline(tx.connection, {
    actorId: context.actorId,
    actorName: context.actorName,
    commandId: context.commandId ?? undefined,
    updatedAt: new Date().toISOString(),
  });
  return configuracionService.completeOnboarding(tx, context);
}

const updateBusinessSchema = z
  .object({
    commandId: commandIdSchema,
    name: z.string().trim().min(1).max(120).optional(),
    rfc: z.string().trim().nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    phone: z.string().trim().max(20).nullable().optional(),
    currency: z.literal("MXN").optional(),
    ticketLegend: z.string().trim().min(1).max(120).optional(),
    ticket_legend: z.string().trim().min(1).max(120).optional(),
    ivaRate: z.number().int().min(0).max(100).optional(),
    ivaRatePct: z.number().int().min(0).max(100).optional(),
    iva_rate: z.number().int().min(0).max(100).optional(),
    rounding: z.literal("half-up").optional(),
  })
  .refine(
    input =>
      [
        input.name,
        input.rfc,
        input.address,
        input.phone,
        input.currency,
        input.ticketLegend,
        input.ticket_legend,
        input.ivaRate,
        input.ivaRatePct,
        input.iva_rate,
        input.rounding,
      ].some(value => value !== undefined),
    { message: "Agrega al menos un campo del negocio." },
  );

const profileSetSchema = z.object({
  commandId: commandIdSchema,
  profileId: z.string().trim().min(1, "profileId es obligatorio"),
});

const profileListSchema = z
  .object({
    profileId: z.string().trim().min(1).optional(),
  })
  .optional();

const featureFlagSetSchema = z.object({
  commandId: commandIdSchema,
  key: z.string().trim().min(1, "key es obligatorio"),
  profileId: z.string().trim().min(1, "profileId es obligatorio"),
  enabled: z.boolean(),
});

const featureFlagValidateSchema = z.object({
  key: z.string().trim().min(1),
  profileId: z.string().trim().min(1),
  enabled: z.unknown(),
});

const profileFlagsSchema = z
  .array(
    z.object({
      key: z.string().trim().min(1),
      enabled: z.boolean(),
    }),
  )
  .optional();

const profileValidateSchema = z.object({
  profileId: z.string().trim().min(1, "profileId es obligatorio"),
  flags: profileFlagsSchema,
});

const profileConfigureSchema = z.object({
  commandId: commandIdSchema,
  profileId: z.string().trim().min(1, "profileId es obligatorio"),
  flags: z.array(z.object({ key: z.string().trim().min(1), enabled: z.boolean() })),
});

const onboardingStepSchema = z.object({
  commandId: commandIdSchema,
  stepId: z.number().int().min(1).max(7),
});

const onboardingNoPrinterSchema = z.object({
  commandId: commandIdSchema,
  reason: z.string().trim().min(1, "El motivo es obligatorio."),
});

const onboardingCompleteSchema = z.object({
  commandId: commandIdSchema,
});

export const businessRouter = router({
  get: adminQuery(emptySchema, ({ ctx }) =>
    configuracionService.getBusinessInfo(ctx.db.connection),
  ),

  update: adminMutation(updateBusinessSchema, ({ ctx, input }) => {
    const context = mutationContext(ctx, input.commandId);
    const legend = input.ticketLegend ?? input.ticket_legend;
    const ivaRate = input.ivaRate ?? input.ivaRatePct ?? input.iva_rate;
    return runMutation(
      ctx,
      input,
      { module: "settings", entity: "business_profile", entityId: "business" },
      tx => {
        const entries: Array<[string, "business" | "tax", unknown]> = [];
        if (input.name !== undefined) entries.push(["business.name", "business", input.name]);
        if (input.rfc !== undefined) entries.push(["business.rfc", "business", input.rfc]);
        if (input.address !== undefined) entries.push(["business.address", "business", input.address]);
        if (input.phone !== undefined) entries.push(["business.phone", "business", input.phone]);
        if (input.currency !== undefined) entries.push(["business.currency", "business", input.currency]);
        if (legend !== undefined) entries.push(["business.ticket_legend", "business", legend]);
        if (ivaRate !== undefined) entries.push(["tax.iva_rate", "tax", ivaRate]);
        if (input.rounding !== undefined) entries.push(["tax.rounding", "tax", input.rounding]);
        for (const [key, category, value] of entries) {
          configuracionService.setSetting(tx, { ...context, key, category, value });
        }
        return configuracionService.getBusinessInfo(tx.connection);
      },
    );
  }),

  profile: router({
    list: adminQuery(emptySchema, ({ ctx }) =>
      configuracionService.listBusinessProfiles(ctx.db.connection),
    ),

    state: adminQuery(emptySchema, ({ ctx }) =>
      configuracionService.getProfileSectionState(ctx.db.connection),
    ),

    validate: adminQuery(profileValidateSchema, ({ ctx, input }) =>
      configuracionService.validateProfileConfig(ctx.db.connection, input),
    ),

    set: adminMutation(profileSetSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "business_profile", entityId: input.profileId },
        tx =>
          configuracionService.setActiveProfile(tx, {
            ...mutationContext(ctx, input.commandId),
            profileId: input.profileId,
          }),
      );
      return { ok: true as const };
    }),

    configure: adminMutation(profileConfigureSchema, ({ ctx, input }) => {
      const result = runMutation(
        ctx,
        input,
        { module: "settings", entity: "business_profile", entityId: input.profileId },
        tx =>
          configuracionService.configureProfile(tx, {
            ...mutationContext(ctx, input.commandId),
            profileId: input.profileId,
            flags: input.flags,
          }),
      );
      return { ok: true as const, ...result };
    }),
  }),

  featureFlags: router({
    list: adminQuery(profileListSchema, ({ ctx, input }) =>
      configuracionService.listFeatureFlagEntries(
        ctx.db.connection,
        input?.profileId as Parameters<typeof configuracionService.listFeatureFlagEntries>[1],
      ),
    ),

    set: adminMutation(featureFlagSetSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        {
          module: "settings",
          entity: "feature_flags",
          entityId: `${input.key}@${input.profileId}`,
        },
        tx =>
          configuracionService.setFeatureFlag(tx, {
            ...mutationContext(ctx, input.commandId),
            key: input.key,
            profileId: input.profileId,
            enabled: input.enabled,
          }),
      );
      return { ok: true as const };
    }),

    validate: adminQuery(featureFlagValidateSchema, ({ input }) =>
      configuracionService.validateFeatureFlag(input),
    ),
  }),

  onboarding: router({
    status: adminQuery(emptySchema, ({ ctx }) =>
      configuracionService.getOnboardingStatus(ctx.db.connection),
    ),

    complete: adminMutation(onboardingCompleteSchema, ({ ctx, input }) => {
      const status = runMutation(
        ctx,
        input,
        { module: "settings", entity: "onboarding", entityId: "complete" },
        tx =>
          completeOnboardingWithLegacyBaseline(
            tx,
            mutationContext(ctx, input.commandId),
          ),
      );
      return { ok: true as const, status };
    }),

    completeStep: adminMutation(onboardingStepSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "onboarding", entityId: `step-${input.stepId}` },
        tx =>
          configuracionService.completeOnboardingStep(
            tx,
            mutationContext(ctx, input.commandId),
            { stepId: input.stepId },
          ),
      );
      return { ok: true as const };
    }),

    enableNoPrinterMode: adminMutation(onboardingNoPrinterSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "settings", entity: "onboarding", entityId: "no_printer_mode" },
        tx =>
          configuracionService.enableNoPrinterMode(
            tx,
            mutationContext(ctx, input.commandId),
            { reason: input.reason },
          ),
      );
      return { ok: true as const };
    }),
  }),
});
