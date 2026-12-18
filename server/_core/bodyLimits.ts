import express from "express";
import type { Express } from "express";

/** Límite de cuerpo HTTP para JSON y formularios (post-auditoría F2-15). */
export const HTTP_BODY_LIMIT = "1mb";

/** Registra los body parsers de Express con el límite acotado; exceso → HTTP 413. */
export function registerBodyParsers(app: Express): void {
  app.use(express.json({ limit: HTTP_BODY_LIMIT }));
  app.use(express.urlencoded({ limit: HTTP_BODY_LIMIT, extended: true }));
}
