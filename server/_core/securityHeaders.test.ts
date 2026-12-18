import express from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  CSP_DEVELOPMENT,
  CSP_PRODUCTION,
  applySecurityHeaders,
  buildContentSecurityPolicy,
} from "./securityHeaders";

async function requestHeaders(policyEnv: string): Promise<Headers> {
  const app = express();
  applySecurityHeaders(app, { nodeEnv: policyEnv });
  app.get("/health", (_req, res) => {
    res.type("text").send("ok");
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    return response.headers;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("CSP y cabeceras HTTP (F3-07)", () => {
  it("producción usa script-src 'self' y no permite unsafe-eval", () => {
    const policy = buildContentSecurityPolicy("production");
    expect(policy).toBe(CSP_PRODUCTION);
    const scriptDirective = policy.split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src"));
    expect(scriptDirective).toBe("script-src 'self'");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it("desarrollo solo agrega inline para HMR, nunca unsafe-eval", () => {
    const policy = buildContentSecurityPolicy("development");
    expect(policy).toBe(CSP_DEVELOPMENT);
    expect(policy).toContain("script-src 'self' 'unsafe-inline'");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("el servidor Express responde con Content-Security-Policy y cabeceras de endurecimiento", async () => {
    const headers = await requestHeaders("production");
    const csp = headers.get("content-security-policy") || "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-eval");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
  });
});
