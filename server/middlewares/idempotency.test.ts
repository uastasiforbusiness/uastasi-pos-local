import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../db/client";
import {
  ensureProcessedCommandsSchema,
  findProcessedCommand,
  runIdempotentCommand,
  runIdempotentInTransaction,
} from "./idempotency";

const directories: string[] = [];
const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const directory = mkdtempSync(join(tmpdir(), "uastasi-idem-"));
  directories.push(directory);
  const client = openDatabase(join(directory, "pos.db"));
  ensureProcessedCommandsSchema(client.connection);
  client.connection.exec("CREATE TABLE effects (id TEXT PRIMARY KEY)");
  clients.push(client);
  return client;
}

function effectCount(client: PosDbClient): number {
  const row = client.connection.prepare("SELECT COUNT(*) AS count FROM effects").get() as {
    count: number;
  };
  return row.count;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("idempotencia de comandos (F0-05, RT-05, RN-DAT-04)", () => {
  it("un replay del mismo commandId devuelve el resultado previo sin reejecutar", () => {
    const client = createClient();
    let executions = 0;

    const first = runIdempotentCommand(
      client,
      { commandId: "cmd-1", module: "ventas" },
      tx => {
        executions += 1;
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("efecto-1");
        return { saleId: "sale-1", totalCents: 12_500 };
      },
    );

    const replay = runIdempotentCommand(
      client,
      { commandId: "cmd-1", module: "ventas" },
      () => {
        executions += 1;
        return { saleId: "otra", totalCents: 0 };
      },
    );

    expect(first).toEqual({ result: { saleId: "sale-1", totalCents: 12_500 }, replayed: false });
    expect(replay).toEqual({ result: { saleId: "sale-1", totalCents: 12_500 }, replayed: true });
    expect(executions).toBe(1);
    expect(effectCount(client)).toBe(1);
    expect(findProcessedCommand(client.connection, "cmd-1")?.module).toBe("ventas");
  });

  it("commandIds distintos ejecutan cada comando", () => {
    const client = createClient();
    const a = runIdempotentCommand(client, { commandId: "cmd-a", module: "caja" }, tx => {
      tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("a");
      return "a";
    });
    const b = runIdempotentCommand(client, { commandId: "cmd-b", module: "caja" }, tx => {
      tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("b");
      return "b";
    });

    expect([a.replayed, b.replayed]).toEqual([false, false]);
    expect([a.result, b.result]).toEqual(["a", "b"]);
    expect(effectCount(client)).toBe(2);
  });

  it("si el handler falla, no queda commandId ni efecto y el reintento ejecuta", () => {
    const client = createClient();

    expect(() =>
      runIdempotentCommand(client, { commandId: "cmd-fail", module: "ventas" }, tx => {
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("temporal");
        throw new Error("fallo de prueba");
      }),
    ).toThrow("fallo de prueba");

    expect(findProcessedCommand(client.connection, "cmd-fail")).toBeUndefined();
    expect(effectCount(client)).toBe(0);

    const retry = runIdempotentCommand(
      client,
      { commandId: "cmd-fail", module: "ventas" },
      tx => {
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("definitivo");
        return "ok";
      },
    );
    expect(retry).toEqual({ result: "ok", replayed: false });
    expect(effectCount(client)).toBe(1);
  });

  it("funciona dentro de una transacción abierta por el llamador", () => {
    const client = createClient();

    const first = client.withTransaction(tx =>
      runIdempotentInTransaction(tx, { commandId: "cmd-tx", module: "comandas" }, () => {
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("tx");
        return { orderId: "ord-1" };
      }),
    );
    const replay = client.withTransaction(tx =>
      runIdempotentInTransaction(
        tx,
        { commandId: "cmd-tx", module: "comandas" },
        () => ({ orderId: "no-debe-ejecutarse" }),
      ),
    );

    expect(first).toEqual({ result: { orderId: "ord-1" }, replayed: false });
    expect(replay).toEqual({ result: { orderId: "ord-1" }, replayed: true });
    expect(effectCount(client)).toBe(1);
  });
});
