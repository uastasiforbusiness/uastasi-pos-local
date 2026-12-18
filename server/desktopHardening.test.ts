import { fork, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const hardening = require("../desktop/hardening.cjs") as {
  HARDENED_WEB_PREFERENCES: Record<string, unknown>;
  isInternalUrl: (url: string) => boolean;
  decideWindowOpen: (url: string, options?: { log?: (line: string) => void }) => { action: "allow" | "deny" };
  isNavigationAllowed: (url: string, options?: { log?: (line: string) => void }) => boolean;
  validateIpcSender: (
    event: { senderFrame?: { url?: string } | null },
    expectedOrigin?: string,
  ) => { valid: boolean; reason: string | null; url: string | null };
  shouldAllowCertificateError: (url: string) => boolean;
};
const { createServerWatchdog } = require("../desktop/watchdog.cjs") as {
  createServerWatchdog: (options: Record<string, unknown>) => {
    start(): Promise<{ port: number; protocol: string; httpsFallback: string | null }>;
    stop(): void;
    isRunning(): boolean;
  };
};

const children: ChildProcess[] = [];
const directories: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function fixtureChild(script: string): string {
  const dir = tempDir("uastasi-watchdog-");
  const file = join(dir, "child.cjs");
  writeFileSync(file, script, "utf8");
  return file;
}

function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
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
    }, 15);
  });
}

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      if (!child.killed) child.kill("SIGKILL");
    } catch {
      // Proceso ya terminado.
    }
  }
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Electron endurecido (F3-07, RN-ELE-01)", () => {
  it("sandbox, contextIsolation y nodeIntegration=false están fijados", () => {
    expect(hardening.HARDENED_WEB_PREFERENCES).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    });
    const main = readFileSync(resolve("desktop/main.cjs"), "utf8");
    const preload = readFileSync(resolve("desktop/preload.cjs"), "utf8");
    expect(main).toContain("HARDENED_WEB_PREFERENCES");
    expect(main).toContain("setWindowOpenHandler");
    expect(main).toContain("will-navigate");
    expect(main).toContain("validateIpcSender");
    expect(preload).toContain("contextBridge.exposeInMainWorld");
    expect(preload).not.toContain("require(\"fs\")");
    expect(preload).not.toContain("nodeIntegration");
  });

  it("setWindowOpenHandler deniega window.open externo y registra el intento", () => {
    const logs: string[] = [];
    const denied = hardening.decideWindowOpen("https://evil.example/phish", { log: (line) => logs.push(line) });
    expect(denied.action).toBe("deny");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("window.open denegado");
    expect(logs[0]).toContain("evil.example");

    const allowed = hardening.decideWindowOpen("http://localhost:3000/config", { log: (line) => logs.push(line) });
    expect(allowed.action).toBe("allow");
    expect(logs).toHaveLength(1);
  });

  it("will-navigate bloquea dominios externos y permite localhost", () => {
    const logs: string[] = [];
    expect(
      hardening.isNavigationAllowed("https://externo.example/login", { log: (line) => logs.push(line) }),
    ).toBe(false);
    expect(logs[0]).toContain("navegación bloqueada");
    expect(hardening.isNavigationAllowed("http://127.0.0.1:3000/pos", { log: (line) => logs.push(line) })).toBe(true);
    expect(hardening.isInternalUrl("javascript:alert(1)")).toBe(false);
    expect(hardening.isInternalUrl("file:///etc/passwd")).toBe(false);
  });

  it("IPC valida senderFrame.url: rechaza externo, sin frame y otro origen local", () => {
    const expected = "http://127.0.0.1:3000";
    expect(
      hardening.validateIpcSender({ senderFrame: { url: "http://127.0.0.1:3000/settings" } }, expected),
    ).toEqual({ valid: true, reason: null, url: "http://127.0.0.1:3000/settings" });
    expect(
      hardening.validateIpcSender({ senderFrame: { url: "https://evil.example/" } }, expected),
    ).toMatchObject({ valid: false, reason: "origen_externo" });
    expect(
      hardening.validateIpcSender({ senderFrame: { url: "http://127.0.0.1:3999/" } }, expected),
    ).toMatchObject({ valid: false, reason: "origen_distinto" });
    expect(hardening.validateIpcSender({ senderFrame: null }, expected)).toMatchObject({
      valid: false,
      reason: "senderFrame_sin_url",
    });
  });

  it("certificado-error solo acepta excepciones para URLs internas", () => {
    expect(hardening.shouldAllowCertificateError("https://127.0.0.1:3443/")).toBe(true);
    expect(hardening.shouldAllowCertificateError("https://localhost:3443/")).toBe(true);
    expect(hardening.shouldAllowCertificateError("https://evil.example/")).toBe(false);
  });

  it("watchdog reinicia el proceso hijo al matarlo (SIGKILL)", async () => {
    const script = fixtureChild(
      "process.send({ type: 'ready', port: 3910, protocol: 'http' }); setInterval(() => {}, 1000);",
    );
    const spawned: ChildProcess[] = [];
    const readyCalls: Array<{ port: number; restarted: boolean }> = [];
    const watchdog = createServerWatchdog({
      spawnChild: () => {
        const child = fork(script);
        spawned.push(child);
        children.push(child);
        return child;
      },
      maxRestarts: 2,
      restartDelayMs: 30,
      stableResetMs: 5000,
      log: () => {},
      onReady: (info: { port: number }, meta: { restarted: boolean }) => {
        readyCalls.push({ port: info.port, restarted: meta.restarted });
      },
    });
    const initial = await watchdog.start();
    expect(initial).toMatchObject({ port: 3910, protocol: "http" });
    expect(spawned).toHaveLength(1);
    const firstPid = spawned[0]!.pid;
    spawned[0]!.kill("SIGKILL");
    await waitFor(() => readyCalls.length >= 2);
    expect(spawned).toHaveLength(2);
    expect(spawned[1]!.pid).not.toBe(firstPid);
    expect(readyCalls[1]).toEqual({ port: 3910, restarted: true });
    expect(watchdog.isRunning()).toBe(true);
    watchdog.stop();
  });

  it("watchdog reporta error fatal tras superar el máximo de reinicios", async () => {
    const script = fixtureChild("process.exit(1);");
    let spawnCount = 0;
    const fatalReasons: string[] = [];
    const watchdog = createServerWatchdog({
      spawnChild: () => {
        spawnCount += 1;
        const child = fork(script);
        children.push(child);
        return child;
      },
      maxRestarts: 1,
      restartDelayMs: 15,
      log: () => {},
      onFatal: (reason: string) => fatalReasons.push(reason),
    });
    await expect(watchdog.start()).rejects.toThrow(/máximo de 1 reinicios/);
    await waitFor(() => fatalReasons.length === 1);
    expect(spawnCount).toBe(2);
    expect(fatalReasons[0]).toContain("máximo de 1 reinicios");
    watchdog.stop();
  });
});
