/**
 * Traducción de errores de dominio a `TRPCError` (`docs/esquema-v2.md` §5).
 *
 * El código estándar de tRPC es el transporte; el código canónico de
 * `docs/reglas.md` §5.5 viaja en `cause.code` y se conserva también en el
 * mensaje para trazabilidad de logs/UI.
 */

import { TRPCError } from "@trpc/server";

export type DomainErrorShape = {
  code: string;
  message: string;
  field?: string;
};

type TrpcCode = ConstructorParameters<typeof TRPCError>[0]["code"];

const CODE_MAP: Record<string, TrpcCode> = {
  PERMISSION_DENIED: "FORBIDDEN",
  SHIFT_NOT_OWNER: "FORBIDDEN",
  INSUFFICIENT_CASH_TENDERED: "BAD_REQUEST",
  AUTH_FAILED: "UNAUTHORIZED",
  SESSION_EXPIRED: "UNAUTHORIZED",
  INVALID_INPUT: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  PRINTER_IN_USE: "CONFLICT",
  STATION_IN_USE: "CONFLICT",
  ONBOARDING_INCOMPLETE: "PRECONDITION_FAILED",
  RETENTION_BELOW_MINIMUM: "BAD_REQUEST",
  CATEGORY_HAS_ACTIVE_PRODUCTS: "CONFLICT",
  TABLE_HAS_OPEN_ORDERS: "CONFLICT",
  ATTENDANCE_ALREADY_OPEN: "CONFLICT",
  PENDING_ORDERS_EXIST: "CONFLICT",
  MISSING_PRINTER: "PRECONDITION_FAILED",
  PRINTER_OFFLINE: "PRECONDITION_FAILED",
  PRINTER_UNREACHABLE: "PRECONDITION_FAILED",
  PRINT_FAILED: "INTERNAL_SERVER_ERROR",
};

export function isDomainError(error: unknown): error is DomainErrorShape {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

export function toTrpcError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error;
  if (isDomainError(error)) {
    const cause: DomainErrorShape = { code: error.code, message: error.message };
    if (error.field) cause.field = error.field;
    return new TRPCError({
      code: CODE_MAP[error.code] ?? "BAD_REQUEST",
      message: error.message,
      cause,
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message,
    cause: { code: "INTERNAL_SERVER_ERROR", message },
  });
}

export function invalidInputError(message: string, field?: string): TRPCError {
  const cause: DomainErrorShape = { code: "INVALID_INPUT", message };
  if (field) cause.field = field;
  return new TRPCError({
    code: "BAD_REQUEST",
    message: `INVALID_INPUT: ${message}`,
    cause,
  });
}
