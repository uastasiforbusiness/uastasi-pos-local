/**
 * F3-10 (opción B): automatización sin Electron real.
 * - Doble instancia/puerto ocupado con procesos hijo Node reales.
 * - Reconexión de estación con cliente Socket.io real contra el servidor real.
 * El diálogo nativo de Electron y el foco de ventana quedan en checklist manual.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { io as createSocket, type Socket } from "socket.io-client";
import { findAvailablePort } from "../_core/ports";

const directories: string[] = [];
const children: ChildProcess[] = [];
const sockets: Socket[] = [];
const netServers: net.Server[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

type ServerChild = {
  child: ChildProcess;
  output: () => string;
  ready: Promise<void>;
};

function spawnServerChild(options: {
  dbPath: string;
  port: number;
  staticDir: string;
  pin?: string;
}): ServerChild {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    POS_DATA_FILE: options.dbPath,
    PORT: String(options.port),
    UASTASI_STATIC_DIR: options.staticDir,
    UASTASI_INITIAL_ADMIN_PIN: options.pin ?? "1234",
  };
  delete env.UASTASI_EMBEDDED;
  const child = spawn(process.execPath, ["--import", "tsx", "server/_core/index.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  child.stdout?.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    output += String(chunk);
  });
  const ready = new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`El servidor hijo no arrancó a tiempo.\n${output}`));
    }, 20_000);
    const onData = () => {
      if (!settled && /Server running on/.test(output)) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`El servidor hijo terminó antes de listo (code=${code}, signal=${signal}).\n${output}`));
    });
  });
  return { child, output: () => output, ready };
}

function waitExit(child: ChildProcess, timeoutMs = 5000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ya terminó.
      }
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await waitExit(child);
}

function connectSocket(url: string, token: string): Promise<{ socket: Socket; connectCount: () => number }> {
  const socket = createSocket(url, {
    auth: { token },
    transports: ["websocket"],
    forceNew: true,
    reconnection: true,
    reconnectionDelay: 80,
    reconnectionDelayMax: 250,
    timeout: 2000,
  });
  sockets.push(socket);
  let connects = 0;
  socket.on("connect", () => {
    connects += 1;
  });
  return new Promise((resolve, reject) => {
    const onConnect = () => {
      socket.off("connect_error", onError);
      resolve({ socket, connectCount: () => connects });
    };
    const onError = (error: Error) => {
      socket.off("connect", onConnect);
      reject(error);
    };
    socket.once("connect", onConnect);
    socket.once("connect_error", onError);
  });
}

function requestSnapshot(socket: Socket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Tiempo de espera de state:snapshot.")), 5000);
    socket.once("state:snapshot", (snapshot: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(snapshot);
    });
    socket.emit("state:request", { lastSeq: 0, screenId: "e2e-reconexion" }, (response: { ok?: boolean; error?: string }) => {
      if (!response?.ok) {
        clearTimeout(timer);
        reject(new Error(response?.error ?? "state:request falló"));
      }
    });
  });
}

function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Tiempo de espera agotado."));
      }
    }, 25);
  });
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    try {
      socket.disconnect();
    } catch {
      // Socket ya cerrado.
    }
  }
  for (const child of children.splice(0)) {
    try {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await waitExit(child, 1500);
      }
    } catch {
      // Proceso terminado.
    }
  }
  for (const server of netServers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("automatización F3-10 sin Electron real (opción B)", () => {
  it("puerto reservado: findAvailablePort estricto rechaza con error claro", async () => {
    const blocker = net.createServer();
    netServers.push(blocker);
    const port = await new Promise<number>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => {
        const address = blocker.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    await expect(findAvailablePort(port, { strict: true })).rejects.toThrow(/puerto .*ocupado/i);
    expect(port).toBeGreaterThan(0);
  });

  it("puerto ocupado por otro proceso: el servidor hijo falla sin derivar a otro puerto", async () => {
    const dir = tempDir("uastasi-f310-port-");
    const blocker = net.createServer();
    netServers.push(blocker);
    const port = await new Promise<number>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => {
        const address = blocker.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    const server = spawnServerChild({
      dbPath: join(dir, "pos.local.db"),
      port,
      staticDir: dir,
    });
    void server.ready.catch(() => {});
    const exit = await waitExit(server.child, 20_000);
    expect(exit.code).not.toBe(0);
    expect(server.output()).toMatch(/puerto .*ocupado|EADDRINUSE/i);
  }, 25_000);

  it("doble instancia: dos procesos servidor sobre el mismo puerto; el segundo sale y el primero sigue", async () => {
    const dir = tempDir("uastasi-f310-double-");
    mkdirSync(dir, { recursive: true });
    const port = await freePort();
    const first = spawnServerChild({
      dbPath: join(dir, "pos.local.db"),
      port,
      staticDir: dir,
    });
    await first.ready;
    const second = spawnServerChild({
      dbPath: join(dir, "pos-second.local.db"),
      port,
      staticDir: dir,
    });
    void second.ready.catch(() => {});
    const secondExit = await waitExit(second.child, 20_000);
    expect(secondExit.code).not.toBe(0);
    expect(second.output()).toMatch(/puerto .*ocupado|EADDRINUSE/i);
    expect(first.child.exitCode).toBeNull();
    const response = await fetch(`http://127.0.0.1:${port}/api/trpc/system.health`);
    expect(response.status).toBeGreaterThanOrEqual(200);
    await stopChild(first.child);
  }, 25_000);

  it("reconexión: token de sesión sobrevive caída y reinicio del servidor y el socket reconecta solo", async () => {
    const dir = tempDir("uastasi-f310-reconnect-");
    mkdirSync(dir, { recursive: true });
    const dbPath = join(dir, "pos.local.db");
    const staticDir = join(dir, "static");
    mkdirSync(staticDir, { recursive: true });
    const port = await freePort();
    let server = spawnServerChild({ dbPath, port, staticDir, pin: "1234" });
    await server.ready;

    const loginResponse = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-id": "e2e-caja" },
      body: JSON.stringify({ pin: "1234" }),
    });
    expect(loginResponse.status).toBe(200);
    const login = (await loginResponse.json()) as { ok: boolean; data?: { token: string } };
    expect(login.ok).toBe(true);
    const token = login.data!.token;

    const { socket, connectCount } = await connectSocket(`http://127.0.0.1:${port}`, token);
    expect(socket.connected).toBe(true);
    const firstSnapshot = await requestSnapshot(socket);
    expect(firstSnapshot).toHaveProperty("settings");

    // Corte abrupto del servidor y reinicio sobre la misma base: el cliente
    // reconecta con el mismo token sin volver a pedir PIN.
    server.child.kill("SIGKILL");
    await waitExit(server.child);
    server = spawnServerChild({ dbPath, port, staticDir, pin: "1234" });
    await server.ready;
    await waitFor(() => connectCount() >= 2, 10_000);
    expect(socket.connected).toBe(true);
    const secondSnapshot = await requestSnapshot(socket);
    expect(secondSnapshot).toHaveProperty("settings");

    await stopChild(server.child);
  }, 25_000);
});
