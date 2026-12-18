import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDatabase, resolveDatabasePath, type PosDbClient } from "./client";
import { PrintJobsRepo } from "../modules/impresion/repo";
import { posState } from "../../drizzle/schema";

const tempDirectories: string[] = [];
const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-db-"));
  tempDirectories.push(directory);
  const client = openDatabase(join(directory, "pos.db"));
  clients.push(client);
  return client;
}

function pragmaValue(client: PosDbClient, pragma: string): unknown {
  const row = client.connection.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown>;
  return Object.values(row)[0];
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("server/db/client (F0-04)", () => {
  it("abre SQLite con WAL, synchronous=FULL, foreign_keys=ON y busy_timeout=5000", () => {
    const client = createClient();

    expect(pragmaValue(client, "journal_mode")).toBe("wal");
    expect(pragmaValue(client, "synchronous")).toBe(2);
    expect(pragmaValue(client, "foreign_keys")).toBe(1);
    expect(pragmaValue(client, "busy_timeout")).toBe(5000);
    expect(existsSync(client.path)).toBe(true);
  });

  it("withTransaction hace COMMIT cuando fn termina sin error", () => {
    const client = createClient();
    client.connection.exec("CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL)");

    const result = client.withTransaction(({ connection }) => {
      connection.prepare("INSERT INTO items (id, name) VALUES (?, ?)").run("a", "uno");
      return "ok";
    });

    expect(result).toBe("ok");
    const row = client.connection.prepare("SELECT name FROM items WHERE id = ?").get("a") as { name: string };
    expect(row.name).toBe("uno");
  });

  it("withTransaction hace ROLLBACK completo cuando fn lanza error", () => {
    const client = createClient();
    client.connection.exec("CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
    client.connection.prepare("INSERT INTO items (id, name) VALUES (?, ?)").run("previo", "existente");

    expect(() =>
      client.withTransaction(({ connection }) => {
        connection.prepare("INSERT INTO items (id, name) VALUES (?, ?)").run("nuevo", "temporal");
        connection.prepare("UPDATE items SET name = ? WHERE id = ?").run("modificado", "previo");
        throw new Error("fallo de prueba");
      }),
    ).toThrow("fallo de prueba");

    const rows = client.connection.prepare("SELECT id, name FROM items ORDER BY id").all() as Array<{
      id: string;
      name: string;
    }>;
    expect(rows).toEqual([{ id: "previo", name: "existente" }]);
    expect(client.connection.isTransaction).toBe(false);
  });

  it("expone Drizzle ORM sobre la misma conexión DatabaseSync", async () => {
    const client = createClient();
    client.connection.exec("CREATE TABLE pos_state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, updatedAt TEXT NOT NULL)");
    client.withTransaction(({ connection }) => {
      connection.prepare("INSERT INTO pos_state (id, payload, updatedAt) VALUES (1, ?, ?)").run("{}", "2026-12-17T00:00:00.000Z");
    });

    const rows = await client.orm.select().from(posState).where(eq(posState.id, 1));
    expect(rows).toEqual([{ id: 1, payload: "{}", updatedAt: "2026-12-17T00:00:00.000Z" }]);
  });

  it("PrintJobsRepo comparte la transacción atómica con el cliente síncrono", () => {
    const client = createClient();
    const repo = new PrintJobsRepo(client.connection, () => new Date("2026-12-17T20:00:00.000Z"));
    repo.ensureSchema();

    const base = {
      printerId: "prn-kitchen",
      documentType: "order_delta" as const,
      documentId: "ord-1",
      payload: { bytesBase64: Buffer.from("bytes").toString("base64"), textPreview: "comanda" },
      commandId: "cmd-1",
    };

    // Un error dentro de la transacción revierte también el job encolado por el repo.
    expect(() =>
      client.withTransaction(() => {
        repo.enqueue(base);
        throw new Error("rollback con job");
      }),
    ).toThrow("rollback con job");
    expect(repo.listByPrinter("prn-kitchen")).toHaveLength(0);

    // Éxito: el job y cualquier otra escritura quedan confirmados juntos.
    client.connection.exec("CREATE TABLE marker (id TEXT PRIMARY KEY)");
    const jobId = client.withTransaction(({ connection }) => {
      const id = repo.enqueue(base);
      connection.prepare("INSERT INTO marker (id) VALUES (?)").run("ok");
      return id;
    });
    expect(repo.getById(jobId)?.status).toBe("queued");
    expect(client.connection.prepare("SELECT id FROM marker").get()).toEqual({ id: "ok" });
  });

  it("resolveDatabasePath usa POS_DATA_FILE o el valor por defecto y cambia .json a .db", () => {
    expect(resolveDatabasePath("/tmp/pos.json")).toBe("/tmp/pos.db");
    expect(resolveDatabasePath(":memory:")).toBe(":memory:");

    const previous = process.env.POS_DATA_FILE;
    process.env.POS_DATA_FILE = "/tmp/desde-env.db";
    try {
      expect(resolveDatabasePath()).toBe("/tmp/desde-env.db");
    } finally {
      if (previous === undefined) delete process.env.POS_DATA_FILE;
      else process.env.POS_DATA_FILE = previous;
    }
  });
});
