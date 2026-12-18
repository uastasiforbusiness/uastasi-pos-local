import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../db/client";
import { createAuditService } from "../modules/auditoria/service";
import {
  ensureProcessedCommandsSchema,
  findProcessedCommand,
  IdempotencyConflictError,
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
  createAuditService(client.connection, { actorId: "test", actorName: "Test" });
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

  it("replay con el mismo commandId y el mismo payload devuelve el resultado sin reejecutar", () => {
    const client = createClient();
    let executions = 0;
    const command = {
      commandId: "cmd-payload-same",
      module: "ventas",
      payload: { orderId: "ord-1", items: [{ productId: "p1", qty: 2 }] },
      actorId: "emp-1",
      actorName: "Cajera",
    };
    const execute = () => {
      executions += 1;
      client.withTransaction(tx => {
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run(`e-${executions}`);
      });
      return { totalCents: 5000 };
    };

    const first = runIdempotentCommand(client, command, () => execute());
    // Mismo payload con las llaves en otro orden debe considerarse idéntico.
    const replay = runIdempotentCommand(
      client,
      {
        ...command,
        payload: { items: [{ qty: 2, productId: "p1" }], orderId: "ord-1" },
      },
      () => {
        executions += 1;
        return { totalCents: 0 };
      },
    );

    expect(first).toEqual({ result: { totalCents: 5000 }, replayed: false });
    expect(replay).toEqual({ result: { totalCents: 5000 }, replayed: true });
    expect(executions).toBe(1);
    expect(effectCount(client)).toBe(1);
    const conflicts = client.connection
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'idempotency_conflict'")
      .get() as { count: number };
    expect(Number(conflicts.count)).toBe(0);
  });

  it("rechaza con CONFLICT y audita un commandId reutilizado con payload distinto", () => {
    const client = createClient();
    let executions = 0;
    const first = runIdempotentCommand(
      client,
      {
        commandId: "cmd-payload-diff",
        module: "ventas",
        payload: { orderId: "ord-1", totalCents: 5000 },
        actorId: "emp-1",
        actorName: "Cajera",
      },
      tx => {
        executions += 1;
        tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("original");
        return { saleId: "sale-1" };
      },
    );
    expect(first.replayed).toBe(false);

    let caught: unknown;
    try {
      runIdempotentCommand(
        client,
        {
          commandId: "cmd-payload-diff",
          module: "ventas",
          payload: { orderId: "ord-1", totalCents: 9000 },
          actorId: "emp-1",
          actorName: "Cajera",
        },
        tx => {
          executions += 1;
          tx.connection.prepare("INSERT INTO effects (id) VALUES (?)").run("duplicado");
          return { saleId: "sale-2" };
        },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(IdempotencyConflictError);
    expect(caught).toMatchObject({ code: "CONFLICT" });
    expect((caught as Error).message).toContain("payload distinto");
    expect(executions).toBe(1);
    expect(effectCount(client)).toBe(1);
    expect(findProcessedCommand(client.connection, "cmd-payload-diff")).toBeTruthy();
    const audit = client.connection
      .prepare(
        "SELECT module, actor_id, actor_name, action, detail, reason, command_id FROM audit_log WHERE action = 'idempotency_conflict'",
      )
      .all() as Array<Record<string, unknown>>;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      module: "ventas",
      actor_id: "emp-1",
      actor_name: "Cajera",
      reason: "COMMAND_ID_REUSED_WITH_DIFFERENT_PAYLOAD",
      command_id: "cmd-payload-diff",
    });
    expect(String(audit[0]?.detail)).toContain("hash_previo=");
    expect(String(audit[0]?.detail)).toContain("hash_recibido=");
    expect(String(audit[0]?.detail)).not.toContain("9000");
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
