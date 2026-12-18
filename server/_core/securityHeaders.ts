import type { Express, Request, Response, NextFunction } from "express";

/**
 * CSP del POS local (F3-07, RN-ELE-01).
 * Producción: `script-src 'self'` y sin `'unsafe-eval'`. Estilos inline se
 * permiten porque React/Tailwind los usa en atributos `style` y Vite los
 * inyecta en runtime. Los assets son 100 % locales.
 */
export const CSP_PRODUCTION =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/** En desarrollo Vite inyecta scripts inline para HMR; nunca permite eval. */
export const CSP_DEVELOPMENT = CSP_PRODUCTION.replace(
  "script-src 'self'",
  "script-src 'self' 'unsafe-inline'",
);

export function buildContentSecurityPolicy(nodeEnv: string = "production"): string {
  return nodeEnv === "development" ? CSP_DEVELOPMENT : CSP_PRODUCTION;
}

export function applySecurityHeaders(
  app: Express,
  options: { nodeEnv?: string } = {},
): void {
  const policy = buildContentSecurityPolicy(options.nodeEnv ?? process.env.NODE_ENV ?? "production");
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Content-Security-Policy", policy);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
}
