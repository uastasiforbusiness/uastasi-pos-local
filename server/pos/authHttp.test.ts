import express from "express";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerBodyParsers } from "../_core/bodyLimits";
import { createPinLoginHandler } from "./authHttp";
import { LocalPosStore } from "./store";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const cleanup: Array<() => Promise<void> | void> = [];

function createStoreWithStaff(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const store = new LocalPosStore(join(directory, "pos.json"));
  store.initialize();
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "Login Test",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Caja", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  cleanup.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

async function startLoginServer(store: LocalPosStore) {
  const app = express();
  registerBodyParsers(app);
  app.post("/api/auth/login", createPinLoginHandler(store));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${port}`;
}

async function login(url: string, pin: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${url}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ pin }),
  });
  const payload = await response.json() as {
    ok: boolean;
    code?: string;
    error?: string;
    data?: { token: string; employee: { id: string; role: string; name: string } };
  };
  return { status: response.status, payload };
}

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

describe("Login por PIN vía HTTP (F2-15)", () => {
  it("devuelve token y empleado para un PIN válido", async () => {
    const store = createStoreWithStaff("uastasi-login-ok-");
    const url = await startLoginServer(store);

    const { status, payload } = await login(url, "2222");

    expect(status).toBe(200);
    expect(payload.ok).toBe(true);
    expect(payload.data?.token).toBeTruthy();
    expect(payload.data?.employee).toMatchObject({ role: "cashier", name: "Caja" });
  });

  it("ignora headers de actor forjados en el login HTTP", async () => {
    const store = createStoreWithStaff("uastasi-login-headers-");
    const url = await startLoginServer(store);
    const forged = {
      "x-actor-role": "admin",
      "x-pos-actor": JSON.stringify({ id: "falso", name: "Admin falso", role: "admin" }),
      "x-actor-id": "falso",
      "x-actor-name": "Admin falso",
    };

    const ok = await login(url, "2222", forged);
    expect(ok.payload.data?.employee.role).toBe("cashier");

    const rejected = await login(url, "9999", forged);
    expect(rejected.status).toBe(401);
    expect(rejected.payload).toMatchObject({ ok: false, code: "AUTH_FAILED" });
  });

  it("bloquea temporalmente intentos repetidos de PIN inválido por dispositivo", async () => {
    const store = createStoreWithStaff("uastasi-login-limit-");
    const url = await startLoginServer(store);
    const device = { "x-device-id": "estacion-1" };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { status, payload } = await login(url, "9999", device);
      expect(status).toBe(401);
      expect(payload.error).toContain("PIN inválido");
    }

    const blocked = await login(url, "2222", device);
    expect(blocked.status).toBe(429);
    expect(blocked.payload).toMatchObject({ ok: false, code: "PIN_RATE_LIMITED" });
    expect(blocked.payload.error).toContain("Demasiados intentos");
  });

  it("no bloquea a otro dispositivo de la misma IP cuando uno falla su PIN", async () => {
    const store = createStoreWithStaff("uastasi-login-other-device-");
    const url = await startLoginServer(store);
    for (let attempt = 0; attempt < 5; attempt += 1) await login(url, "9999", { "x-device-id": "estacion-a" });

    const blocked = await login(url, "2222", { "x-device-id": "estacion-a" });
    expect(blocked.status).toBe(429);

    const other = await login(url, "2222", { "x-device-id": "estacion-b" });
    expect(other.status).toBe(200);
    expect(other.payload.data?.employee.role).toBe("cashier");
  });

  it("audita el intento fallido sin escribir el PIN en auditoría", async () => {
    const store = createStoreWithStaff("uastasi-login-audit-");
    const url = await startLoginServer(store);

    await login(url, "9876");

    const row = store
      .getDatabaseClient()
      .connection.prepare(
        "SELECT module, entity, detail, new_value FROM audit_log WHERE module = 'permission_denied' AND entity = 'auth' ORDER BY created_at DESC LIMIT 1",
      )
      .get() as { module: string; entity: string; detail: string; new_value: string } | undefined;
    expect(row).toMatchObject({ module: "permission_denied", entity: "auth" });
    expect(row?.detail).toContain("AUTH_FAILED");
    expect(JSON.stringify(row)).not.toContain("9876");
  });
});
