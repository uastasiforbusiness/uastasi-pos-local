/**
 * Routers tRPC delgados de impresoras, rutas y cola (F1-06).
 *
 * Solo validan Zod, aplican el guard admin (vía `trpc.ts`), envuelven las
 * mutaciones con `commandId` idempotente y delegan en `configuracion/service.ts`
 * e `impresion/service.ts` (`docs/modulo-configuracion.md` §9.5).
 */

import { z } from "zod";

import {
  ensureProcessedCommandsSchema,
  replayProcessedCommand,
  runIdempotentCommand,
  type IdempotentCommand,
} from "../../middlewares/idempotency";
import {
  createPrinter,
  deactivatePrinter,
  deletePrinterRoute,
  getPrinter,
  listPrinterRoutes,
  listPrinters,
  setPrinterRoute,
  updatePrinter,
} from "../../modules/configuracion/service";
import { PrintError } from "../../modules/impresion/service";
import type { JobStatus } from "../../modules/impresion/types";
import { invalidInputError } from "../errors";
import {
  assertPrinterReachable,
  getPrintRuntime,
} from "../printRuntime";
import { adminMutation, adminQuery, roleQuery, router } from "../trpc";

const commandIdSchema = z.string().trim().min(1, "commandId es obligatorio");

const ipAliases = {
  ipAddress: z.string().optional(),
  ip: z.string().optional(),
};

const printerBooleanAliases = {
  isDefaultFallback: z.boolean().optional(),
  defaultFallback: z.boolean().optional(),
};

const printerWidthAliases = {
  paperWidthMm: z.number().optional(),
  widthMm: z.number().optional(),
};

const printerCreateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1).optional(),
  name: z.string().min(1),
  ...ipAliases,
  port: z.number().optional(),
  station: z.string().min(1),
  ...printerWidthAliases,
  codepage: z.string().min(1),
  supportsDleEot: z.boolean().optional(),
  ...printerBooleanAliases,
  active: z.boolean().optional(),
});

const printerUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1).optional(),
  printerId: z.string().trim().min(1).optional(),
  name: z.string().min(1).optional(),
  ...ipAliases,
  port: z.number().optional(),
  station: z.string().min(1).optional(),
  ...printerWidthAliases,
  codepage: z.string().min(1).optional(),
  supportsDleEot: z.boolean().optional(),
  ...printerBooleanAliases,
  active: z.boolean().optional(),
});

const printerIdCommandSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1).optional(),
  printerId: z.string().trim().min(1).optional(),
});

const printerTestSchema = printerIdCommandSchema.extend({
  openDrawer: z.boolean().optional(),
});

const printerStatusSchema = z.object({
  id: z.string().trim().min(1).optional(),
  printerId: z.string().trim().min(1).optional(),
});

const printerListSchema = z
  .object({
    activeOnly: z.boolean().optional(),
  })
  .optional();

function requirePrinterId(input: { id?: string; printerId?: string }): string {
  const id = input.id ?? input.printerId;
  if (!id) throw invalidInputError("El id de la impresora es obligatorio.", "id");
  return id;
}

function pickIp(input: { ipAddress?: string; ip?: string }): string {
  const value = input.ipAddress ?? input.ip;
  if (!value) throw invalidInputError("La dirección IP es obligatoria.", "ipAddress");
  return value;
}

function pickOptionalIp(input: { ipAddress?: string; ip?: string }): string | undefined {
  return input.ipAddress ?? input.ip;
}

function pickWidth(input: { paperWidthMm?: number; widthMm?: number }): number | undefined {
  return input.paperWidthMm ?? input.widthMm;
}

function pickFallback(input: {
  isDefaultFallback?: boolean;
  defaultFallback?: boolean;
}): boolean | undefined {
  return input.isDefaultFallback ?? input.defaultFallback;
}

function toMutationContext(
  ctx: {
    actor: { id: string; name: string };
    deviceId: string | null;
    ip: string | null;
  },
  commandId: string,
) {
  return {
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    commandId,
    deviceId: ctx.deviceId,
    ip: ctx.ip,
  };
}

function commandContext(
  ctx: { actor: { id: string; name: string }; deviceId?: string | null; ip?: string | null },
  input: { commandId: string },
  module: string,
  entity: string,
  entityId?: string,
): IdempotentCommand {
  return {
    commandId: input.commandId,
    module,
    payload: input,
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    deviceId: ctx.deviceId ?? null,
    ip: ctx.ip ?? null,
    entity,
    entityId: entityId ?? input.commandId,
  };
}

export const printersRouter = router({
  list: adminQuery(printerListSchema, ({ ctx, input }) =>
    listPrinters(ctx.db.connection, { activeOnly: input?.activeOnly }),
  ),

  create: adminMutation(printerCreateSchema, ({ ctx, input }) => {
    const normalized = {
      ...toMutationContext(ctx, input.commandId),
      id: input.id,
      name: input.name,
      ipAddress: pickIp(input),
      port: input.port,
      station: input.station,
      paperWidthMm: pickWidth(input),
      codepage: input.codepage,
      supportsDleEot: input.supportsDleEot,
      isDefaultFallback: pickFallback(input),
      active: input.active,
    };
    return runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "configuracion", "printers", normalized.id),
      (tx) => createPrinter(tx, normalized),
    ).result;
  }),

  update: adminMutation(printerUpdateSchema, ({ ctx, input }) => {
    const printerId = requirePrinterId(input);
    const normalized = {
      ...toMutationContext(ctx, input.commandId),
      printerId,
      name: input.name,
      ipAddress: pickOptionalIp(input),
      port: input.port,
      station: input.station,
      paperWidthMm: pickWidth(input),
      codepage: input.codepage,
      supportsDleEot: input.supportsDleEot,
      isDefaultFallback: pickFallback(input),
      active: input.active,
    };
    return runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "configuracion", "printers", printerId),
      (tx) => updatePrinter(tx, normalized),
    ).result;
  }),

  deactivate: adminMutation(printerIdCommandSchema, ({ ctx, input }) => {
    const printerId = requirePrinterId(input);
    runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "configuracion", "printers", printerId),
      (tx) =>
        deactivatePrinter(tx, {
          ...toMutationContext(ctx, input.commandId),
          printerId,
        }),
    );
    return { ok: true as const };
  }),

  openDrawer: adminMutation(
    z.object({
      commandId: commandIdSchema,
      reason: z.string().trim().min(1, "El motivo de apertura es obligatorio.").max(300),
    }),
    async ({ ctx, input }) => {
      ensureProcessedCommandsSchema(ctx.db.connection);
      const command = commandContext(ctx, input, "impresion", "printers", "cash_drawer");
      const previous = replayProcessedCommand<{ ok: true }>(ctx.db.connection, command);
      if (previous) return previous.result;
      const runtime = getPrintRuntime(ctx.db);
      const service = runtime.serviceFor({
        id: ctx.actor.id,
        name: ctx.actor.name,
        deviceId: ctx.deviceId,
        ip: ctx.ip,
      });
      const result = await service.openDrawer({
        commandId: input.commandId,
        actorId: ctx.actor.id,
        reason: input.reason,
      });
      return runIdempotentCommand(ctx.db, command, () => result).result;
    },
  ),

  test: adminMutation(printerTestSchema, async ({ ctx, input }) => {
    const printerId = requirePrinterId(input);
    ensureProcessedCommandsSchema(ctx.db.connection);
    const command = commandContext(ctx, input, "impresion", "printers", printerId);
    const previous = replayProcessedCommand<unknown>(ctx.db.connection, command);
    if (previous) return previous.result;

    const printer = getPrinter(ctx.db.connection, printerId);
    if (!printer) {
      throw new PrintError("NOT_FOUND", `Impresora ${printerId} inexistente.`);
    }
    const runtime = getPrintRuntime(ctx.db);
    if (!printer.active) {
      throw new PrintError("PRINTER_OFFLINE", `La impresora ${printer.name} está inactiva.`);
    }
    const reachable = await runtime.probeTcp(printer.ip, printer.port);
    assertPrinterReachable(
      {
        id: printer.id,
        name: printer.name,
        ip: printer.ip,
        port: printer.port,
        station: printer.station,
        paperWidthMm: printer.paperWidthMm,
        codepage: printer.codepage,
        supportsDleEot: printer.supportsDleEot,
        isDefaultFallback: printer.isDefaultFallback,
        active: printer.active,
        lastSeenAt: printer.lastSeenAt,
      },
      reachable,
    );

    const service = runtime.serviceFor({
      id: ctx.actor.id,
      name: ctx.actor.name,
      deviceId: ctx.deviceId,
      ip: ctx.ip,
    });
    const result = await service.testPrint({
      printerId,
      commandId: input.commandId,
      openDrawer: input.openDrawer,
    });
    return runIdempotentCommand(
      ctx.db,
      command,
      () => result,
    ).result;
  }),

  status: adminQuery(printerStatusSchema, async ({ ctx, input }) => {
    const printerId = requirePrinterId(input);
    const runtime = getPrintRuntime(ctx.db);
    const service = runtime.serviceFor({
      id: ctx.actor.id,
      name: ctx.actor.name,
      deviceId: ctx.deviceId,
      ip: ctx.ip,
    });
    return service.getStatus(printerId);
  }),
});

const routeSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1).optional(),
  station: z.string().min(1),
  categoryId: z.string().nullable().optional(),
  printerId: z.string().min(1),
  priority: z.number().optional(),
});

const routeDeleteSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1),
});

export const printerRoutesRouter = router({
  list: adminQuery(z.object({}).optional(), ({ ctx }) =>
    listPrinterRoutes(ctx.db.connection),
  ),

  set: adminMutation(routeSchema, ({ ctx, input }) => {
    const categoryId = input.categoryId?.trim() || null;
    runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "configuracion", "printer_routes", input.id),
      (tx) =>
        setPrinterRoute(tx, {
          ...toMutationContext(ctx, input.commandId),
          id: input.id,
          station: input.station,
          categoryId,
          printerId: input.printerId,
          priority: input.priority ?? 0,
        }),
    );
    return { ok: true as const };
  }),

  delete: adminMutation(routeDeleteSchema, ({ ctx, input }) => {
    runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "configuracion", "printer_routes", input.id),
      (tx) =>
        deletePrinterRoute(tx, {
          ...toMutationContext(ctx, input.commandId),
          routeId: input.id,
        }),
    );
    return { ok: true as const };
  }),
});

const JOB_STATUS_VALUES = [
  "queued",
  "printing",
  "done",
  "failed",
  "retry",
  "dead_letter",
] as const;

const jobsListSchema = z
  .object({
    status: z.string().optional(),
    printerId: z.string().optional(),
  })
  .optional();

const jobRetrySchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1),
  reason: z.string().max(300).optional(),
});

export const printJobsRouter = router({
  list: roleQuery(["admin", "cashier"], jobsListSchema, ({ ctx, input }) => {
    let status: JobStatus | undefined;
    if (input?.status !== undefined) {
      if (!JOB_STATUS_VALUES.includes(input.status as (typeof JOB_STATUS_VALUES)[number])) {
        throw invalidInputError(`Estado de job desconocido: ${input.status}`, "status");
      }
      status = input.status as JobStatus;
    }
    const runtime = getPrintRuntime(ctx.db);
    return runtime.listJobs({ status, printerId: input?.printerId });
  }),

  retry: adminMutation(jobRetrySchema, ({ ctx, input }) => {
    const runtime = getPrintRuntime(ctx.db);
    return runIdempotentCommand(
      ctx.db,
      commandContext(ctx, input, "impresion", "print_jobs", input.id),
      () => {
        const service = runtime.serviceFor({
          id: ctx.actor.id,
          name: ctx.actor.name,
          deviceId: ctx.deviceId,
          ip: ctx.ip,
        });
        return service.retryJob({
          jobId: input.id,
          commandId: input.commandId,
          actorId: ctx.actor.id,
          reason: input.reason,
        });
      },
    ).result;
  }),
});
