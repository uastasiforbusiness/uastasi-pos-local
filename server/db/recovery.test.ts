/**
 * Recuperación de energía y reinicio (F3-07): P-03, P-05 y P-09.
 * Usa archivos SQLite reales y procesos hijos que se matan con SIGKILL.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "./client";
import { applyCoreSchema } from "./migrations";
import {
  authenticate,
  hashSessionToken,
  resume,
  type AuthRequestContext,
} from "../modules/acceso/service";
import { openShift, type CajaMutationContext } from "../modules/caja/service";
import { createCategory, saveProduct, type CatalogoMutationContext } from "../modules/catalogo/service";
import { createOrder, getOrder, type ComandasMutationContext } from "../modules/comandas/service";
import { createPrinter, getSetting, initializeConfiguration } from "../modules/configuracion/service";
import { PrintJobsRepo } from "../modules/impresion/repo";
import { createEmployee, type PersonalMutationContext } from "../modules/personal/service";
import { createBackup, restoreBackup, type RespaldosMutationContext } from "../modules/respaldos/service";

const T0 = "2026-12-18T10:00:00.000Z";
const SYSTEM_CONTEXT = { actorId: "system", actorName: "Sistema", updatedAt: T0 };

const clients: PosDbClient[] = [];
const directories: string[] = [];
const children: ChildProcess[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function createFileClient() {
  const directory = tempDir("uastasi-recovery-");
  const dbPath = join(directory, "pos.local.db");
  const client = openDatabase(dbPath);
  applyCoreSchema(client.connection);
  initializeConfiguration(client, SYSTEM_CONTEXT);
  clients.push(client);
  return { client, dbPath, directory };
}

function createAdmin(client: PosDbClient, pin = "1234") {
  const context: PersonalMutationContext = {
    actorId: "system",
    actorName: "Sistema",
    updatedAt: T0,
  };
  return client.withTransaction((tx) =>
    createEmployee(tx, context, {
      name: "Admin Recuperación",
      role: "admin",
      pin,
      rateCentsPerHour: 0,
    }),
  );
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

function startServerChild(
  dbPath: string,
  port: number,
  staticDir: string,
): Promise<ChildProcess> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    POS_DATA_FILE: dbPath,
    PORT: String(port),
    UASTASI_STATIC_DIR: staticDir,
    UASTASI_INITIAL_ADMIN_PIN: "4321",
  };
  delete env.UASTASI_EMBEDDED;
  const child = spawn(process.execPath, ["--import", "tsx", "server/_core/index.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`El servidor hijo no arrancó a tiempo.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 20_000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (!settled && /Server running on/.test(stdout)) {
        settled = true;
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new Error(
          `El servidor hijo terminó antes de escuchar (code=${code}, signal=${signal}).\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    });
  });
}

function waitExit(child: ChildProcess, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ya terminó.
      }
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function integrityCheck(client: PosDbClient): string {
  const row = client.connection.prepare("PRAGMA integrity_check").get() as Record<string, unknown>;
  return String(Object.values(row)[0] ?? "");
}

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      if (child.exitCode === null) child.kill("SIGKILL");
    } catch {
      // Proceso ya terminado.
    }
  }
  for (const client of clients.splice(0)) {
    if (!client.isClosed) client.close();
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("recuperación de energía y reinicio (F3-07)", () => {
  it("P-05: corte abrupto durante escritura con transacción abierta no corrompe la base (WAL/FULL)", async () => {
    const dir = tempDir("uastasi-p05-");
    const dbPath = join(dir, "pos.local.db");
    const setup = openDatabase(dbPath);
    applyCoreSchema(setup.connection);
    initializeConfiguration(setup, SYSTEM_CONTEXT);
    setup.connection.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL)");
    setup.close();

    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.env.RECOVERY_DB);
      db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      db.exec("CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL)");
      const insert = db.prepare("INSERT INTO probe (payload) VALUES (?)");
      for (let i = 0; i < 25; i++) {
        db.exec("BEGIN IMMEDIATE");
        insert.run("committed-" + i);
        db.exec("COMMIT");
      }
      db.exec("BEGIN IMMEDIATE");
      insert.run("uncommitted-row");
      process.stdout.write("READY\\n");
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["-e", script], {
      env: { ...process.env, RECOVERY_DB: dbPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    await new Promise<void>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error("El escritor de prueba no arrancó.")), 5000);
      child.stdout?.on("data", (chunk) => {
        out += String(chunk);
        if (out.includes("READY")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`El escritor terminó antes de READY (code=${code}).`));
      });
    });
    // Muerte abrupta con la transacción abierta: sin close(), sin checkpoint.
    child.kill("SIGKILL");
    await waitExit(child);

    const reopened = openDatabase(dbPath);
    clients.push(reopened);
    expect(integrityCheck(reopened)).toBe("ok");
    const journal = reopened.connection.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    const synchronous = reopened.connection.prepare("PRAGMA synchronous").get() as { synchronous: number };
    expect(journal.journal_mode).toBe("wal");
    expect(synchronous.synchronous).toBe(2);
    const rows = reopened.connection.prepare("SELECT payload FROM probe ORDER BY id").all() as Array<{
      payload: string;
    }>;
    expect(rows).toHaveLength(25);
    expect(rows.some((row) => row.payload === "uncommitted-row")).toBe(false);
    expect(getSetting(reopened.connection, "business.name")?.value).toBe("Uastasi POS Local");
  }, 20_000);

  it("P-03: matar el proceso del servidor a mitad de turno conserva sesiones, comanda y cola de impresión", async () => {
    const { client, dbPath, directory } = createFileClient();
    const admin = createAdmin(client);
    const authContext: AuthRequestContext = {
      deviceId: "caja-1",
      ip: "192.168.1.10",
      updatedAt: new Date().toISOString(),
      commandId: "cmd-recovery-login",
    };
    const session = client.withTransaction((tx) => authenticate(tx, authContext, { pin: "1234" }));
    const base = {
      actorId: admin.id,
      actorName: admin.name,
      updatedAt: T0,
      commandId: "cmd-recovery-shift",
      deviceId: "caja-1",
    };
    const cajaContext = base as CajaMutationContext;
    const catalogoContext = base as CatalogoMutationContext;
    const comandasContext = base as ComandasMutationContext;
    const shift = client.withTransaction((tx) =>
      openShift(tx, cajaContext, { openingFloatCents: 10_000 }),
    );
    const category = client.withTransaction((tx) =>
      createCategory(tx, catalogoContext, { name: "Recovery", station: "bar" }),
    );
    const product = client.withTransaction((tx) =>
      saveProduct(tx, catalogoContext, {
        sku: "REC-001",
        name: "Producto recovery",
        categoryId: category.id,
        trackStock: false,
        priceCents: 5_000,
        costCents: 1_500,
      }),
    ).product;
    const order = client.withTransaction((tx) =>
      createOrder(tx, comandasContext, {
        origin: "direct",
        items: [{ productId: product.id, qty: 1 }],
      }),
    );
    client.withTransaction((tx) =>
      createPrinter(tx, {
        ...SYSTEM_CONTEXT,
        id: "prn-recovery",
        name: "Caja recovery",
        ipAddress: "192.168.1.50",
        station: "cashier",
        codepage: "PC858",
      }),
    );
    const jobId = new PrintJobsRepo(client.connection).enqueue(
      {
        printerId: "prn-recovery",
        documentType: "test_print",
        documentId: "doc-recovery",
        payload: { bytesBase64: "G1Y=", textPreview: "Ticket de prueba" },
        commandId: "cmd-recovery-print",
      },
      T0,
    );
    client.close();

    const port = await freePort();
    const staticDir = join(directory, "static-missing");
    mkdirSync(staticDir, { recursive: true });
    const first = await startServerChild(dbPath, port, staticDir);
    // Corte abrupto del servidor: SIGKILL sin cierre ordenado.
    first.kill("SIGKILL");
    await waitExit(first);

    // Reinicio del servidor sobre la misma base: debe abrir sin corrupción.
    const second = await startServerChild(dbPath, port, staticDir);
    second.kill("SIGTERM");
    await waitExit(second);

    const reopened = openDatabase(dbPath);
    clients.push(reopened);
    expect(integrityCheck(reopened)).toBe("ok");
    const resumed = resume(reopened.connection, {
      token: session.token,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
    expect(resumed.employee.id).toBe(admin.id);
    expect(resumed.employee.role).toBe("admin");
    const openShiftRow = reopened.connection
      .prepare("SELECT id FROM shifts WHERE id = ? AND closed_at IS NULL")
      .get(shift.id) as { id: string } | undefined;
    expect(openShiftRow?.id).toBe(shift.id);
    const restoredOrder = getOrder(reopened.connection, order.orderIds[0]!);
    expect(restoredOrder).not.toBeNull();
    expect(restoredOrder?.status).toBe("pending");
    const repo = new PrintJobsRepo(reopened.connection);
    const job = repo.getById(jobId);
    expect(job).not.toBeNull();
    expect(job?.commandId).toBe("cmd-recovery-print");
    expect(job?.status).toBeTruthy();
  }, 20_000);

  it("P-09: restore invalida las sesiones persistidas y exige relogin global", () => {
    const { client, directory } = createFileClient();
    const admin = createAdmin(client);
    const login = (deviceId: string) =>
      client.withTransaction((tx) =>
        authenticate(
          tx,
          { deviceId, ip: "192.168.1.10", updatedAt: T0, commandId: `cmd-login-${deviceId}` },
          { pin: "1234" },
        ),
      );
    const sessionA = login("caja-1");
    const sessionB = login("caja-2");
    const backup = createBackup(
      client,
      {
        actorId: admin.id,
        actorName: admin.name,
        updatedAt: T0,
        commandId: "cmd-recovery-backup",
        deviceId: "server",
        ip: "192.168.1.10",
      },
      { backupDir: join(directory, "backups") },
    );

    const restored = restoreBackup(
      client,
      {
        actorId: admin.id,
        actorName: admin.name,
        updatedAt: "2026-12-18T10:30:00.000Z",
        commandId: "cmd-recovery-restore",
        deviceId: "server",
        ip: "192.168.1.10",
      } satisfies RespaldosMutationContext,
      { fileId: backup.fileId },
      { backupDir: join(directory, "backups") },
    );
    clients.push(restored.client);
    expect(restored.restored).toBe(true);
    expect(restored.invalidatedSessions).toBeGreaterThanOrEqual(2);

    for (const session of [sessionA, sessionB]) {
      let caught: unknown = null;
      try {
        resume(restored.client.connection, {
          token: session.token,
          updatedAt: "2026-12-18T10:31:00.000Z",
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(String((caught as Error).message)).toMatch(/SESSION_EXPIRED/);
      expect((caught as { reason?: string }).reason).toBe("backup_restore");
    }

    const revokedRows = restored.client.connection
      .prepare(
        `SELECT token_hash, revoked_reason FROM sessions
         WHERE token_hash IN (?, ?) ORDER BY token_hash`,
      )
      .all(hashSessionToken(sessionA.token), hashSessionToken(sessionB.token)) as Array<{
      token_hash: string;
      revoked_reason: string | null;
    }>;
    expect(revokedRows).toHaveLength(2);
    expect(revokedRows.every((row) => row.revoked_reason === "backup_restore")).toBe(true);
    const audit = restored.client.connection
      .prepare("SELECT action, new_value FROM audit_log WHERE module = 'acceso' AND action = 'invalidate_all'")
      .get() as { action: string; new_value: string } | undefined;
    expect(audit?.action).toBe("invalidate_all");
    expect(JSON.parse(audit!.new_value)).toMatchObject({ reason: "backup_restore" });
  });
});
