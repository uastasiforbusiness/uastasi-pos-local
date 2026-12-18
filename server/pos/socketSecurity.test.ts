import { describe, expect, it } from "vitest";
import {
  assertSocketCorsConfig,
  buildSocketCorsOptions,
  isOriginAllowed,
  resolveSocketAllowedOrigins,
  resolveSocketAuthToken,
} from "./socketSecurity";

describe("Socket.io CORS y token (F2-15)", () => {
  it("usa por defecto solo orígenes locales y nunca comodín", () => {
    const origins = resolveSocketAllowedOrigins({
      env: {},
      nodeEnv: "development",
      includeLocalNetwork: false,
    });
    expect(origins).toEqual(["http://localhost:*", "http://127.0.0.1:*"]);
    expect(origins).not.toContain("*");
  });

  it("lanza error claro si en producción se configura el origen comodín", () => {
    expect(() =>
      resolveSocketAllowedOrigins({
        env: { NODE_ENV: "production", POS_ALLOWED_ORIGINS: "*" },
        nodeEnv: "production",
        includeLocalNetwork: false,
      }),
    ).toThrow(/CORS inseguro/);
  });

  it("lanza error de arranque si en producción se detecta una configuración CORS abierta", () => {
    const allowAll = true;
    expect(() =>
      assertSocketCorsConfig({ origin: allowAll }, "production"),
    ).toThrow(/CORS inseguro/);
    expect(() =>
      assertSocketCorsConfig({ origin: "*" }, "production"),
    ).toThrow(/CORS inseguro/);
    expect(() =>
      assertSocketCorsConfig({ origin: "http://localhost:*" }, "production"),
    ).not.toThrow();
  });

  it("permite la lista blanca configurada y rechaza orígenes ajenos", () => {
    const origins = resolveSocketAllowedOrigins({
      env: { NODE_ENV: "production", POS_ALLOWED_ORIGINS: "http://192.168.1.50:3000" },
      nodeEnv: "production",
      extraOrigins: ["192.168.1.51"],
      includeLocalNetwork: false,
    });

    expect(isOriginAllowed("http://localhost:5173", origins)).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1:3000", origins)).toBe(true);
    expect(isOriginAllowed("http://192.168.1.50:3000", origins)).toBe(true);
    expect(isOriginAllowed("http://192.168.1.50:4000", origins)).toBe(false);
    expect(isOriginAllowed("http://192.168.1.51:3000", origins)).toBe(true);
    expect(isOriginAllowed("http://evil.example", origins)).toBe(false);
    expect(isOriginAllowed(undefined, origins)).toBe(true);

    const cors = buildSocketCorsOptions(origins);
    let allowed: boolean | undefined;
    cors.origin("http://evil.example", (_error, value) => { allowed = Boolean(value); });
    expect(allowed).toBe(false);
    cors.origin("http://localhost:3000", (_error, value) => { allowed = Boolean(value); });
    expect(allowed).toBe(true);
  });

  it("extrae el token solo de auth.token o Authorization Bearer", () => {
    expect(resolveSocketAuthToken({ auth: { token: "abc" } })).toBe("abc");
    expect(resolveSocketAuthToken({ headers: { authorization: "Bearer xyz" } })).toBe("xyz");
    expect(
      resolveSocketAuthToken({
        headers: {
          "x-actor-id": "admin",
          "x-actor-role": "admin",
          "x-pos-actor": JSON.stringify({ role: "admin" }),
        } as Record<string, string>,
      }),
    ).toBeNull();
  });
});
