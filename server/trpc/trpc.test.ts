import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { appRouter } from "../routers";
import { LocalPosStore } from "../pos/store";
import { createContext, type SessionActorResolver } from "../_core/trpc";
import type { Actor } from "../modules/acceso/service";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const stores: LocalPosStore[] = [];
const directories: string[] = [];
const originalPin = process.env.UASTASI_INITIAL_ADMIN_PIN;

function createStoreWithSessions() {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-trpc-auth-"));
  directories.push(directory);
  process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";
  const store = new LocalPosStore(join(directory, "pos.local.db"));
  stores.push(store);
  store.initialize();
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "La Recaída Bar",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Cajera", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  // El PIN del admin cambió en completeInitialSetup pero se mantiene 1234; re-autentica por si acaso.
  const adminSession = store.authenticate("1234");
  const cashierSession = store.authenticate("2222");
  const resolver: SessionActorResolver = token => {
    try {
      const employee = store.getEmployeeFromToken(token);
      return { id: employee.id, name: employee.name, role: employee.role };
    } catch {
      return null;
    }
  };
  return { store, admin: adminSession, cashier: cashierSession, resolver };
}

function callerWithHeaders(
  store: LocalPosStore,
  resolver: SessionActorResolver,
  headers: Record<string, string>,
) {
  const opts = {
    req: { headers },
    res: {},
  } as unknown as CreateExpressContextOptions;
  return appRouter.createCaller({
    ...createContext(opts, { resolveSessionActor: resolver }),
    db: store.getDatabaseClient(),
  });
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  if (originalPin === undefined) delete process.env.UASTASI_INITIAL_ADMIN_PIN;
  else process.env.UASTASI_INITIAL_ADMIN_PIN = originalPin;
});

describe("tRPC auth por token de sesión (F2-14)", () => {
  it("rechaza con UNAUTHORIZED headers forjados sin token y audita el intento", async () => {
    const { store, admin, resolver } = createStoreWithSessions();
    const forgedActor: Actor = {
      id: admin.employee.id,
      name: admin.employee.name,
      role: "admin",
    };
    const caller = callerWithHeaders(store, resolver, {
      "x-actor-id": admin.employee.id,
      "x-actor-name": admin.employee.name,
      "x-actor-role": "admin",
      "x-pos-actor": JSON.stringify(forgedActor),
    });

    await expect(caller.printers.list()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      cause: { code: "AUTH_FAILED" },
    });

    const audit = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT COUNT(*) AS total FROM audit_log WHERE module = 'permission_denied' AND detail LIKE 'AUTH_FAILED:%'",
      )
      .get() as { total: number };
    expect(Number(audit.total)).toBeGreaterThanOrEqual(1);
  });

  it("acepta un token admin válido en rutas admin", async () => {
    const { store, admin, resolver } = createStoreWithSessions();
    const caller = callerWithHeaders(store, resolver, {
      authorization: `Bearer ${admin.token}`,
    });
    await expect(caller.printers.list()).resolves.toEqual([]);
  });

  it("rechaza con FORBIDDEN a un token no-admin aunque finja headers de admin", async () => {
    const { store, admin, cashier, resolver } = createStoreWithSessions();
    const caller = callerWithHeaders(store, resolver, {
      authorization: `Bearer ${cashier.token}`,
      "x-actor-id": admin.employee.id,
      "x-actor-role": "admin",
      "x-pos-actor": JSON.stringify({ id: admin.employee.id, name: "Admin", role: "admin" }),
    });
    await expect(caller.printers.list()).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { code: "PERMISSION_DENIED" },
    });
  });

  it("en producción ignora ctx.actor inyectado y headers forjados: solo acepta token de sesión", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const { store, admin, resolver } = createStoreWithSessions();
      const forgedActor: Actor = {
        id: admin.employee.id,
        name: admin.employee.name,
        role: "admin",
      };
      const opts = {
        req: {
          headers: {
            "x-actor-id": admin.employee.id,
            "x-actor-name": admin.employee.name,
            "x-actor-role": "admin",
            "x-pos-actor": JSON.stringify(forgedActor),
          },
        },
        res: {},
      } as unknown as CreateExpressContextOptions;
      const context = createContext(opts, { resolveSessionActor: resolver });
      expect(context.actor).toBeUndefined();
      const forgedCaller = appRouter.createCaller({
        ...context,
        db: store.getDatabaseClient(),
        actor: forgedActor,
      });
      await expect(forgedCaller.printers.list()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        cause: { code: "AUTH_FAILED" },
      });

      const validContext = createContext(
        {
          req: { headers: { authorization: `Bearer ${admin.token}` } },
          res: {},
        } as unknown as CreateExpressContextOptions,
        { resolveSessionActor: resolver },
      );
      const validCaller = appRouter.createCaller({
        ...validContext,
        db: store.getDatabaseClient(),
      });
      await expect(validCaller.printers.list()).resolves.toEqual([]);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it("rechaza con UNAUTHORIZED un token inválido", async () => {
    const { store, resolver } = createStoreWithSessions();
    const caller = callerWithHeaders(store, resolver, {
      authorization: "Bearer token-que-no-existe",
    });
    await expect(caller.printers.list()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      cause: { code: "AUTH_FAILED" },
    });
  });
});
