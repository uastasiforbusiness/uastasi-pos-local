import express from "express";
import { spawn, type ChildProcess } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "../db/client";
import { applyCoreSchema } from "../db/migrations";
import { initializeConfiguration, setSetting } from "../modules/configuracion/service";
import {
  bindLocalTransport,
  ensureLocalCertificate,
  generateSelfSignedCertificate,
  readHttpsSettings,
  type TransportRuntime,
} from "./httpsLocal";

const directories: string[] = [];
const transports: TransportRuntime[] = [];
const children: ChildProcess[] = [];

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

function httpRequestText(url: string, options: { ca?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const req = client(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: "GET",
        ...(options.ca ? { ca: options.ca, rejectUnauthorized: true } : {}),
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function okApp() {
  const app = express();
  app.get("/ok", (_req, res) => {
    res.type("text").send("https-ok");
  });
  return app;
}

afterEach(async () => {
  for (const runtime of transports.splice(0)) {
    await new Promise<void>((resolve) => runtime.server.close(() => resolve()));
  }
  for (const child of children.splice(0)) {
    try {
      if (child.exitCode === null) child.kill("SIGKILL");
    } catch {
      // Proceso terminado.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("HTTPS local opcional (F3-07)", () => {
  it("genera un certificado autofirmado con SAN de localhost, loopback y LAN", () => {
    const generated = generateSelfSignedCertificate({
      dnsNames: ["localhost", "uastasi.local"],
      ips: ["127.0.0.1", "::1", "192.168.1.50"],
      now: new Date("2026-12-18T10:00:00.000Z"),
    });
    const cert = new X509Certificate(generated.certPem);
    expect(cert.subjectAltName).toContain("DNS:localhost");
    expect(cert.subjectAltName).toContain("DNS:uastasi.local");
    expect(cert.subjectAltName).toContain("IP Address:127.0.0.1");
    expect(cert.subjectAltName).toContain("IP Address:192.168.1.50");
    expect(cert.checkHost("localhost")).toBeTruthy();
    expect(cert.checkIP("127.0.0.1")).toBeTruthy();
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(generated.keyPem).toContain("PRIVATE KEY");
  });

  it("guarda cert/llave con permisos seguros y reutiliza mientras las SAN coincidan", () => {
    const certDir = join(tempDir("uastasi-cert-"), "certs");
    const first = ensureLocalCertificate({ certDir, dnsNames: ["localhost"], ips: ["127.0.0.1", "192.168.1.50"] });
    expect(first.created).toBe(true);
    expect(statSync(first.keyPath).mode & 0o777).toBe(0o600);
    const second = ensureLocalCertificate({ certDir, dnsNames: ["localhost"], ips: ["127.0.0.1", "192.168.1.50"] });
    expect(second.created).toBe(false);
    expect(second.certPem).toBe(first.certPem);

    const changed = ensureLocalCertificate({ certDir, dnsNames: ["localhost"], ips: ["127.0.0.1", "192.168.1.51"] });
    expect(changed.created).toBe(true);
    expect(changed.certPem).not.toBe(first.certPem);
    const cert = new X509Certificate(changed.certPem);
    expect(cert.subjectAltName).toContain("IP Address:192.168.1.51");
  });

  it("HTTPS habilitado: un cliente con el certificado local completa handshake y solicitud", async () => {
    const dir = tempDir("uastasi-https-ok-");
    const port = await freePort();
    const runtime = await bindLocalTransport(okApp(), {
      https: { enabled: true, port },
      httpPort: await freePort(),
      strictPort: true,
      certDir: join(dir, "certs"),
      ips: ["127.0.0.1"],
    });
    transports.push(runtime);
    expect(runtime.protocol).toBe("https");
    expect(runtime.fallbackReason).toBeNull();
    const response = await httpRequestText(`https://127.0.0.1:${runtime.port}/ok`, {
      ca: runtime.certificate!.certPem,
    });
    expect(response).toEqual({ status: 200, body: "https-ok" });
  });

  it("si falla la generación del certificado cae a HTTP con advertencia sin bloquear", async () => {
    const dir = tempDir("uastasi-https-fallback-");
    const badCertDir = join(dir, "no-es-carpeta");
    writeFileSync(badCertDir, "archivo que impide crear el directorio");
    const warnings: string[] = [];
    const httpPort = await freePort();
    const runtime = await bindLocalTransport(okApp(), {
      https: { enabled: true, port: await freePort() },
      httpPort,
      strictPort: true,
      certDir: badCertDir,
      warn: (message) => warnings.push(message),
    });
    transports.push(runtime);
    expect(runtime.protocol).toBe("http");
    expect(runtime.fallbackReason).toBeTruthy();
    expect(warnings.some((line) => line.includes("HTTPS") && line.includes("Fallback"))).toBe(true);
    const response = await httpRequestText(`http://127.0.0.1:${runtime.port}/ok`);
    expect(response).toEqual({ status: 200, body: "https-ok" });
  });

  it("settings.https.enabled=true hace que startServer escuche HTTPS en https.port y responda al cliente", async () => {
    const dir = tempDir("uastasi-https-start-");
    const dbPath = join(dir, "pos.local.db");
    const httpsPort = await freePort();
    const client = openDatabase(dbPath);
    applyCoreSchema(client.connection);
    initializeConfiguration(client, { actorId: "system", actorName: "Sistema", updatedAt: "2026-12-18T10:00:00.000Z" });
    client.withTransaction((tx) =>
      setSetting(tx, {
        actorId: "admin",
        actorName: "Admin",
        updatedAt: "2026-12-18T10:01:00.000Z",
        commandId: "cmd-https-enable",
        key: "https.enabled",
        category: "https",
        value: true,
      }),
    );
    client.withTransaction((tx) =>
      setSetting(tx, {
        actorId: "admin",
        actorName: "Admin",
        updatedAt: "2026-12-18T10:02:00.000Z",
        commandId: "cmd-https-port",
        key: "https.port",
        category: "https",
        value: httpsPort,
      }),
    );
    client.close();

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      POS_DATA_FILE: dbPath,
      PORT: String(await freePort()),
      UASTASI_INITIAL_ADMIN_PIN: "4321",
    };
    delete env.UASTASI_EMBEDDED;
    const child = spawn(process.execPath, ["--import", "tsx", "server/_core/index.ts"], {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let stdout = "";
    let stderr = "";
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`startServer HTTPS no arrancó.\n${stdout}\n${stderr}`));
      }, 20_000);
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
        if (!settled && stdout.includes(`https://localhost:${httpsPort}`)) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.once("exit", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`El servidor HTTPS terminó antes de listo (code=${code}).\n${stdout}\n${stderr}`));
      });
    });
    const certPem = readFileSync(join(dir, "certs", "local-https.crt"), "utf8");
    const response = await httpRequestText(`https://127.0.0.1:${httpsPort}/api/trpc/system.health`, { ca: certPem });
    expect(response.status).toBeGreaterThanOrEqual(200);
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ya terminó.
        }
      }, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }, 20_000);

  it("settings.https.enabled inicia false y persistirse activa el puerto configurado", () => {
    const client = openDatabase(":memory:");
    applyCoreSchema(client.connection);
    initializeConfiguration(client, { actorId: "system", actorName: "Sistema", updatedAt: "2026-12-18T10:00:00.000Z" });
    expect(readHttpsSettings(client.connection)).toEqual({ enabled: false, port: 3443 });
    client.withTransaction((tx) =>
      setSetting(tx, {
        actorId: "admin",
        actorName: "Admin",
        updatedAt: "2026-12-18T10:01:00.000Z",
        commandId: "cmd-https-on",
        key: "https.enabled",
        category: "https",
        value: true,
      }),
    );
    client.withTransaction((tx) =>
      setSetting(tx, {
        actorId: "admin",
        actorName: "Admin",
        updatedAt: "2026-12-18T10:02:00.000Z",
        commandId: "cmd-https-port",
        key: "https.port",
        category: "https",
        value: 8443,
      }),
    );
    expect(readHttpsSettings(client.connection)).toEqual({ enabled: true, port: 8443 });
    client.close();
  });
});
