/**
 * Seguridad de red para Socket.io (post-auditoría F2-15).
 *
 * - Lista blanca de orígenes CORS: por defecto solo localhost/127.0.0.1;
 *   se suman las IPs locales del servidor y `POS_ALLOWED_ORIGINS`.
 * - En producción se prohíbe el origen comodín (lista sin restricción):
 *   el arranque falla con un error claro en lugar de aceptar cualquier origen.
 * - El token de sesión se toma de `handshake.auth.token` o del header
 *   `Authorization: Bearer`; nunca de headers `x-actor-*` / `x-pos-actor`.
 */

import os from "node:os";
import type { IncomingHttpHeaders } from "node:http";

export const DEFAULT_SOCKET_ORIGINS = [
  "http://localhost:*",
  "http://127.0.0.1:*",
] as const;

const CORS_WILDCARD_ERROR =
  "CORS inseguro: el origen comodín no está permitido en producción. " +
  "Configura POS_ALLOWED_ORIGINS con la lista blanca (por ejemplo http://192.168.1.10:3000).";

type ParsedPattern = { scheme: string; host: string; port: string } | "*";

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseOriginPattern(raw: string): ParsedPattern | null {
  const value = raw.trim();
  if (!value) return null;
  if (value === "*") return "*";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  const match = /^(https?):\/\/(\[[^\]]+\]|[^/:]+)(?::(\*|\d{1,5}))?$/i.exec(withScheme);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const host = stripBrackets(match[2].toLowerCase());
  const port = match[3] ?? "*";
  if (port !== "*") {
    const numeric = Number(port);
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) return null;
  }
  return { scheme, host, port };
}

/** Indica si un `Origin` de navegador está dentro de la lista blanca. */
export function isOriginAllowed(
  origin: string | undefined | null,
  allowedPatterns: readonly string[],
): boolean {
  // Clientes nativos (Electron main, scripts) pueden no enviar Origin;
  // siguen obligados a presentar un token de sesión válido en el handshake.
  if (!origin) return true;
  if (!allowedPatterns.length) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  const host = stripBrackets(parsed.hostname.toLowerCase());
  const port = parsed.port || (scheme === "https" ? "443" : "80");
  for (const raw of allowedPatterns) {
    const pattern = parseOriginPattern(raw);
    if (!pattern) continue;
    if (pattern === "*") return true;
    if (pattern.scheme !== scheme) continue;
    if (pattern.host !== host && pattern.host !== "*") continue;
    if (pattern.port !== "*" && pattern.port !== port) continue;
    return true;
  }
  return false;
}

export type ResolveSocketOriginsOptions = {
  env?: Record<string, string | undefined>;
  nodeEnv?: string;
  /** IP/host configurados del servidor (p. ej. `settings.lanAddress`) o `POS_SERVER_HOST`. */
  extraOrigins?: Array<string | null | undefined>;
  includeLocalNetwork?: boolean;
  /** Esquemas permitidos para los orígenes de red local; default `["http"]`. */
  localNetworkSchemes?: Array<"http" | "https">;
};

/**
 * Resuelve la lista blanca de orígenes para Socket.io.
 * Lanza un error claro si en producción se intenta usar un comodín.
 */
export function resolveSocketAllowedOrigins(options: ResolveSocketOriginsOptions = {}): string[] {
  const env = options.env ?? process.env;
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV ?? "development";
  const configured = (env.POS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map(entry => entry.trim())
    .filter(Boolean);
  const entries: string[] = [...DEFAULT_SOCKET_ORIGINS];
  for (const extra of options.extraOrigins ?? []) {
    if (typeof extra === "string" && extra.trim()) entries.push(extra.trim());
  }
  entries.push(...configured);
  if (options.includeLocalNetwork !== false) {
    const schemes = options.localNetworkSchemes ?? ["http"];
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === "IPv4" && !address.internal) {
          for (const scheme of schemes) entries.push(`${scheme}://${address.address}:*`);
        }
      }
    }
  }
  const allowed: string[] = [];
  for (const entry of entries) {
    if (entry === "*") {
      if (nodeEnv === "production") throw new Error(CORS_WILDCARD_ERROR);
      allowed.push(entry);
      continue;
    }
    if (!parseOriginPattern(entry)) {
      if (nodeEnv === "production") {
        throw new Error(
          `Origen CORS inválido: ${entry}. Usa http://host:puerto o http://host:* en POS_ALLOWED_ORIGINS.`,
        );
      }
      continue;
    }
    allowed.push(entry);
  }
  return Array.from(new Set(allowed));
}

/**
 * Guard de arranque: detecta configuraciones CORS abiertas en producción.
 * Se llama antes de crear el servidor Socket.io.
 */
export function assertSocketCorsConfig(
  config: { origin?: unknown; allowedOrigins?: readonly string[] },
  nodeEnv: string = "development",
): void {
  if (nodeEnv !== "production") return;
  const origin = config.origin;
  const wildcardList = Boolean(config.allowedOrigins?.includes("*"));
  const wildcardArray = Array.isArray(origin) && origin.includes("*");
  if (origin === true || origin === "*" || wildcardList || wildcardArray) {
    throw new Error(CORS_WILDCARD_ERROR);
  }
}

export type SocketCorsOptions = {
  origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => void;
  methods: string[];
};

/** Opciones `cors` para `new SocketIOServer(server, { cors })` con lista blanca. */
export function buildSocketCorsOptions(allowedPatterns: readonly string[]): SocketCorsOptions {
  return {
    origin: (origin, callback) => {
      callback(null, isOriginAllowed(origin, allowedPatterns));
    },
    methods: ["GET", "POST"],
  };
}

/** Extrae el token de sesión del handshake (auth.token o Authorization: Bearer). */
export function resolveSocketAuthToken(handshake: {
  auth?: Record<string, unknown>;
  headers?: IncomingHttpHeaders;
}): string | null {
  const authToken = handshake.auth?.token;
  if (typeof authToken === "string" && authToken.trim()) return authToken.trim();
  const raw = handshake.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

/** Lee el header `Origin` del handshake como texto único. */
export function handshakeOrigin(headers: IncomingHttpHeaders | undefined): string | undefined {
  const raw = headers?.origin;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
