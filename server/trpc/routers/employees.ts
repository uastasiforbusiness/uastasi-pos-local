/**
 * Router tRPC `employees` — personal, PIN y asistencia (F2-10).
 * Los listados nunca incluyen PIN ni `pin_hash`; delegación a `personal/service.ts`.
 */

import { z } from "zod";
import { ROLES } from "../../../shared/types";
import * as personalService from "../../modules/personal/service";
import { adminMutation, adminQuery, router } from "../trpc";
import { commandIdSchema, mutationContext, runMutation } from "./helpers";

const listSchema = z
  .object({
    activeOnly: z.boolean().optional(),
  })
  .optional();

const pinSchema = z
  .string()
  .regex(/^\d{4}$/, "El PIN debe tener cuatro dígitos.");

const createSchema = z.object({
  commandId: commandIdSchema,
  name: z.string().trim().min(1, "name es obligatorio").max(120),
  role: z.enum(ROLES),
  pin: pinSchema,
  rateCentsPerHour: z.number().int().min(0).optional(),
  hireDate: z.string().trim().nullable().optional(),
  active: z.boolean().optional(),
});

const updateSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  name: z.string().trim().min(1).max(120).optional(),
  role: z.enum(ROLES).optional(),
  pin: pinSchema.optional(),
  rateCentsPerHour: z.number().int().min(0).optional(),
  hireDate: z.string().trim().nullable().optional(),
  active: z.boolean().optional(),
});

const idCommandSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
});

const pinResetSchema = idCommandSchema.extend({
  newPin: pinSchema.optional(),
});

const attendanceListSchema = z
  .object({
    employeeId: z.string().trim().min(1).optional(),
    from: z.string().trim().min(1).optional(),
    to: z.string().trim().min(1).optional(),
  })
  .optional();

const attendanceCorrectSchema = z.object({
  commandId: commandIdSchema,
  id: z.string().trim().min(1, "id es obligatorio"),
  reason: z.string().trim().min(1, "El motivo es obligatorio."),
  checkIn: z.string().trim().min(1).optional(),
  checkOut: z.string().trim().nullable().optional(),
  note: z.string().trim().nullable().optional(),
});

export const employeesRouter = router({
  list: adminQuery(listSchema, ({ ctx, input }) =>
    personalService.listEmployees(ctx.db.connection, {
      activeOnly: input?.activeOnly,
    }),
  ),

  create: adminMutation(createSchema, ({ ctx, input }) =>
    runMutation(
      ctx,
      input,
      { module: "personal", entity: "employee", entityId: input.name },
      tx =>
        personalService.createEmployee(tx, mutationContext(ctx, input.commandId), {
          name: input.name,
          role: input.role,
          pin: input.pin,
          rateCentsPerHour: input.rateCentsPerHour,
          hireDate: input.hireDate,
          active: input.active,
        }),
    ),
  ),

  update: adminMutation(updateSchema, ({ ctx, input }) =>
    runMutation(
      ctx,
      input,
      { module: "personal", entity: "employee", entityId: input.id },
      tx =>
        personalService.updateEmployee(tx, mutationContext(ctx, input.commandId), {
          id: input.id,
          name: input.name,
          role: input.role,
          pin: input.pin,
          rateCentsPerHour: input.rateCentsPerHour,
          hireDate: input.hireDate,
          active: input.active,
        }),
    ),
  ),

  deactivate: adminMutation(idCommandSchema, ({ ctx, input }) => {
    runMutation(
      ctx,
      input,
      { module: "personal", entity: "employee", entityId: input.id },
      tx =>
        personalService.deactivateEmployee(tx, mutationContext(ctx, input.commandId), input.id),
    );
    return { ok: true as const };
  }),

  pin: router({
    reset: adminMutation(pinResetSchema, ({ ctx, input }) => {
      const result = runMutation(
        ctx,
        input,
        { module: "personal", entity: "employee", entityId: input.id },
        tx =>
          personalService.resetEmployeePin(tx, mutationContext(ctx, input.commandId), {
            id: input.id,
            newPin: input.newPin,
          }),
      );
      return { newPin: result.newPin };
    }),
  }),

  attendance: router({
    list: adminQuery(attendanceListSchema, ({ ctx, input }) =>
      personalService.listAttendance(ctx.db.connection, {
        employeeId: input?.employeeId,
        from: input?.from,
        to: input?.to,
      }),
    ),

    correct: adminMutation(attendanceCorrectSchema, ({ ctx, input }) => {
      runMutation(
        ctx,
        input,
        { module: "personal", entity: "attendance", entityId: input.id },
        tx =>
          personalService.correctAttendance(tx, mutationContext(ctx, input.commandId), {
            id: input.id,
            reason: input.reason,
            checkIn: input.checkIn,
            checkOut: input.checkOut,
            note: input.note,
          }),
      );
      return { ok: true as const };
    }),
  }),
});
