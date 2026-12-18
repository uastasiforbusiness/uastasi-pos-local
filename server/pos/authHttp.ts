/**
 * Login por PIN vía HTTP (post-auditoría F2-15).
 *
 * Socket.io exige token de sesión en el handshake; el PIN se valida aquí y
 * devuelve `{ token, employee }`. Se conserva el rate limit por cliente/IP
 * (5 intentos / 5 min por dispositivo + 20 por IP) y se auditan los rechazos
 * sin registrar el PIN (`RN-AUD-06`).
 */

import type { Request, Response } from "express";
import { createAuditService } from "../modules/auditoria/service";
import type { LocalPosStore } from "./store";

const PIN_ATTEMPT_WINDOW_MS = 5 * 60_000;
const PIN_BLOCK_MS = 5 * 60_000;
const MAX_PIN_ATTEMPTS = 5;
const MAX_IP_PIN_ATTEMPTS = 20;

type PinAttempt = { count: number; firstAttemptAt: number; blockedUntil: number };

function headerValue(req: Request, name: string): string | undefined {
  const raw = req.headers?.[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function blockedSeconds(attempt: PinAttempt | undefined, nowMs: number): number {
  if (!attempt || attempt.blockedUntil <= nowMs) return 0;
  return Math.ceil((attempt.blockedUntil - nowMs) / 1000);
}

function recordFailure(map: Map<string, PinAttempt>, key: string, maxAttempts: number, nowMs: number): void {
  const previous = map.get(key);
  const attempt: PinAttempt =
    !previous || nowMs - previous.firstAttemptAt > PIN_ATTEMPT_WINDOW_MS
      ? { count: 1, firstAttemptAt: nowMs, blockedUntil: 0 }
      : { ...previous, count: previous.count + 1 };
  if (attempt.count >= maxAttempts) {
    attempt.blockedUntil = nowMs + PIN_BLOCK_MS;
    attempt.count = 0;
    attempt.firstAttemptAt = nowMs;
  }
  map.set(key, attempt);
}

function auditLoginDenied(
  store: LocalPosStore,
  req: Request,
  detail: string,
  reason: "AUTH_FAILED" | "PIN_RATE_LIMITED",
): void {
  try {
    createAuditService(store.getDatabaseClient().connection, {
      actorId: "anonymous",
      actorName: "Anónimo",
      deviceId: headerValue(req, "x-device-id") ?? null,
      ip: clientIp(req),
    }).recordDenied({
      module: "permission_denied",
      entity: "auth",
      entityId: "login",
      detail,
      newValue: { reason },
    });
  } catch {
    // El rechazo de login nunca se enmascara por un fallo de auditoría.
  }
}

export type PinLoginHandler = (req: Request, res: Response) => void;

export function createPinLoginHandler(
  store: LocalPosStore,
  options: { now?: () => number } = {},
): PinLoginHandler {
  const deviceAttempts = new Map<string, PinAttempt>();
  const ipAttempts = new Map<string, PinAttempt>();
  const clock = options.now ?? (() => Date.now());

  return (req, res) => {
    const nowMs = clock();
    const ip = clientIp(req);
    // `x-device-id` solo separa cubetas de rate limit; la identidad nunca sale de headers.
    const deviceId = headerValue(req, "x-device-id") || "sin-dispositivo";
    const deviceKey = `${ip}::${deviceId}`;
    const wait = Math.max(
      blockedSeconds(deviceAttempts.get(deviceKey), nowMs),
      blockedSeconds(ipAttempts.get(ip), nowMs),
    );
    if (wait > 0) {
      const message = `Demasiados intentos. Espera ${wait} segundos antes de volver a intentar.`;
      auditLoginDenied(store, req, `PIN_RATE_LIMITED: ${message}`, "PIN_RATE_LIMITED");
      res.status(429).json({ ok: false, code: "PIN_RATE_LIMITED", error: message });
      return;
    }

    const pin = typeof req.body?.pin === "string" ? req.body.pin : "";
    try {
      const session = store.authenticate(pin);
      deviceAttempts.delete(deviceKey);
      res.json({ ok: true, data: session });
    } catch (error) {
      const message = error instanceof Error ? error.message : "No fue posible iniciar sesión.";
      const invalidFormat = message.startsWith("El PIN debe tener");
      if (!invalidFormat) {
        recordFailure(deviceAttempts, deviceKey, MAX_PIN_ATTEMPTS, nowMs);
        recordFailure(ipAttempts, ip, MAX_IP_PIN_ATTEMPTS, nowMs);
      }
      auditLoginDenied(store, req, `AUTH_FAILED: ${message}`, "AUTH_FAILED");
      res
        .status(invalidFormat ? 400 : 401)
        .json({ ok: false, code: invalidFormat ? "INVALID_INPUT" : "AUTH_FAILED", error: message });
    }
  };
}

