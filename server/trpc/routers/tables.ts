/**
 * Router tRPC `tables` — zonas y mesas (F2-10).
 * Lecturas permitidas a admin/cashier/waiter; mutaciones solo admin.
 */

import { z } from "zod";
import * as configuracionService from "../../modules/configuracion/service";
import * as mesasService from "../../modules/mesas/service";
import { adminMutation, roleQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const READ_ROLES = ["admin", "cashier", "waiter"] as const;

const zonesListSchema = z
  .object({
    profileId: z.string().trim().min(1).optional(),
  })
  .optional();

const zoneCreateSchema = z.object({
  commandId: commandIdSchema,
  name: z.string().trim().min(1, "name es obligatorio"),
  profileId: z.string().trim().min(1, "profileId es obligatorio"),
  layoutJson: z.string().nullable().optional(),
});

const zoneUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  name: z.string().trim().min(1).optional(),
  profileId: z.string().trim().min(1).optional(),
  layoutJson: z.string().nullable().optional(),
});

const idCommandSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
});

const tablesListSchema = z
  .object({
    zoneId: z.string().trim().min(1).optional(),
    activeOnly: z.boolean().optional(),
  })
  .optional();

const tableCreateSchema = z.object({
  commandId: commandIdSchema,
  zoneId: z.string().trim().min(1, "zoneId es obligatorio"),
  number: z.string().trim().min(1, "number es obligatorio"),
  name: z.string().trim().nullable().optional(),
  capacity: z.number().int().positive("capacity debe ser mayor a cero"),
  positionX: z.number().int().optional(),
  positionY: z.number().int().optional(),
});

const tableUpdateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  zoneId: z.string().trim().min(1).optional(),
  number: z.string().trim().min(1).optional(),
  name: z.string().trim().nullable().optional(),
  capacity: z.number().int().positive().optional(),
  positionX: z.number().int().optional(),
  positionY: z.number().int().optional(),
});

const tableMoveSchema = z.object({
  commandId: commandIdSchema,
  tableId: z.string().trim().min(1, "tableId es obligatorio"),
  toZoneId: z.string().trim().min(1, "toZoneId es obligatorio"),
});

export const tablesRouter = router({
  zones: router({
    list: roleQuery(READ_ROLES, zonesListSchema, ({ ctx, input }) => {
      configuracionService.assertOnboardingComplete(ctx.db.connection);
      const zones = mesasService.listZones(ctx.db.connection);
      return input?.profileId
        ? zones.filter(zone => zone.profileId === input.profileId)
        : zones;
    }),

    create: adminMutation(zoneCreateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "zone", entityId: input.profileId },
        tx =>
          mesasService.createZone(tx, mutationContext(ctx, input.commandId), {
            name: input.name,
            profileId: input.profileId,
            layoutJson: input.layoutJson,
          }),
      ),
    ),

    update: adminMutation(zoneUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "zone", entityId: input.id },
        tx => {
          const current = mesasService.getZone(tx.connection, input.id);
          if (!current) {
            throw new mesasService.MesasError("NOT_FOUND", `No existe la zona ${input.id}.`);
          }
          return mesasService.updateZone(tx, mutationContext(ctx, input.commandId), {
            id: input.id,
            name: input.name ?? current.name,
            profileId: input.profileId ?? current.profileId,
            layoutJson: input.layoutJson === undefined ? current.layoutJson : input.layoutJson,
          });
        },
      ),
    ),

    deactivate: adminMutation(idCommandSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "zone", entityId: input.id },
        tx => mesasService.deactivateZone(tx, mutationContext(ctx, input.commandId), input.id),
      );
      return { ok: true as const };
    }),
  }),

  tables: router({
    list: roleQuery(READ_ROLES, tablesListSchema, ({ ctx, input }) => {
      configuracionService.assertOnboardingComplete(ctx.db.connection);
      return mesasService.listTables(ctx.db.connection, {
        zoneId: input?.zoneId,
        activeOnly: input?.activeOnly,
      });
    }),

    create: adminMutation(tableCreateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "table", entityId: input.zoneId },
        tx =>
          mesasService.createTable(tx, mutationContext(ctx, input.commandId), {
            zoneId: input.zoneId,
            number: input.number,
            name: input.name,
            capacity: input.capacity,
            positionX: input.positionX,
            positionY: input.positionY,
          }),
      ),
    ),

    update: adminMutation(tableUpdateSchema, ({ ctx, input }) =>
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "table", entityId: input.id },
        tx =>
          mesasService.updateTable(tx, mutationContext(ctx, input.commandId), {
            id: input.id,
            zoneId: input.zoneId,
            number: input.number,
            name: input.name,
            capacity: input.capacity,
            positionX: input.positionX,
            positionY: input.positionY,
          }),
      ),
    ),

    deactivate: adminMutation(idCommandSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "table", entityId: input.id },
        tx => mesasService.deactivateTable(tx, mutationContext(ctx, input.commandId), input.id),
      );
      return { ok: true as const };
    }),

    move: adminMutation(tableMoveSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "mesas", entity: "table", entityId: input.tableId },
        tx =>
          mesasService.updateTable(tx, mutationContext(ctx, input.commandId), {
            id: input.tableId,
            zoneId: input.toZoneId,
          }),
      );
      return { ok: true as const };
    }),
  }),
});
