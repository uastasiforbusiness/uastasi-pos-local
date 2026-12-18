import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import {
  ConfiguracionError,
} from "../../modules/configuracion/service";
import { initializeConfiguration } from "../../modules/configuracion/service";
import { PrintJobsRepo } from "../../modules/impresion/repo";
import { getPrintRuntime } from "../printRuntime";
import { appRouter } from "../../routers";

const clients: PosDbClient[] = [];

const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const WAITER = { id: "emp-waiter", name: "Mesero", role: "waiter" as const };
const KITCHEN = { id: "emp-kitchen", name: "Cocina", role: "kitchen" as const };
const COURIER = { id: "emp-courier", name: "Repartidor", role: "courier" as const };

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: "2026-12-18T20:00:00.000Z",
  });
  // `printer_routes.category_id` referencia `categories` (dueño: Catálogo, F2).
  client.connection
    .prepare(
      "INSERT INTO categories (id, name, station, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("cat-bebidas", "Bebidas", "bar", ADMIN.id, "2026-12-18T20:00:00.000Z");
  clients.push(client);
  return client;
}

function callerFor(client: PosDbClient, actor: { id: string; name: string; role: string }) {
  return appRouter.createCaller({ db: client, actor });
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("tRPC impresoras/rutas/cola (F1-06)", () => {
  it("rechaza con PERMISSION_DENIED a roles no admin y audita el intento", async () => {
    const client = createClient();
    for (const actor of [CASHIER, WAITER, KITCHEN, COURIER]) {
      const caller = callerFor(client, actor);
      await expect(caller.printers.list()).rejects.toMatchObject({
        cause: { code: "PERMISSION_DENIED" },
      });
      await expect(
        caller.printers.create({
          commandId: `cmd-${actor.id}`,
          name: "Pirata",
          ipAddress: "127.0.0.1",
          station: "kitchen",
          codepage: "PC858",
        }),
      ).rejects.toMatchObject({ cause: { code: "PERMISSION_DENIED" } });
    }
    const denied = client.connection
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE module = 'permission_denied'")
      .get() as { count: number };
    expect(denied.count).toBeGreaterThanOrEqual(8);
  });

  it("hace CRUD de impresoras y rutas con commandId idempotente", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);

    const created = await caller.printers.create({
      commandId: "cmd-create",
      id: "imp-kitchen",
      name: "Cocina 80",
      ipAddress: "127.0.0.1",
      port: 9100,
      station: "kitchen",
      paperWidthMm: 80,
      codepage: "PC858",
      supportsDleEot: false,
    });
    expect(created).toMatchObject({
      id: "imp-kitchen",
      name: "Cocina 80",
      codepage: "PC858",
      supportsDleEot: false,
      active: true,
    });

    const replay = await caller.printers.create({
      commandId: "cmd-create",
      id: "imp-kitchen",
      name: "Cocina 80",
      ipAddress: "127.0.0.1",
      port: 9100,
      station: "kitchen",
      paperWidthMm: 80,
      codepage: "PC858",
      supportsDleEot: false,
    });
    expect(replay.id).toBe("imp-kitchen");
    expect(await caller.printers.list()).toHaveLength(1);

    await expect(
      caller.printers.create({
        commandId: "cmd-create",
        id: "imp-other",
        name: "Duplicada",
        ipAddress: "127.0.0.1",
        station: "kitchen",
        codepage: "PC858",
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "CONFLICT" },
    });
    expect(await caller.printers.list()).toHaveLength(1);
    const conflictAudit = client.connection
      .prepare(
        "SELECT detail, reason FROM audit_log WHERE action = 'idempotency_conflict' AND command_id = 'cmd-create'",
      )
      .all() as Array<{ detail: string; reason: string }>;
    expect(conflictAudit).toHaveLength(1);
    expect(conflictAudit[0]?.reason).toBe("COMMAND_ID_REUSED_WITH_DIFFERENT_PAYLOAD");
    expect(conflictAudit[0]?.detail).not.toContain("Duplicada");

    const updated = await caller.printers.update({
      commandId: "cmd-update",
      id: "imp-kitchen",
      name: "Cocina 80mm",
      codepage: "WPC1252",
      supportsDleEot: true,
    });
    expect(updated).toMatchObject({
      name: "Cocina 80mm",
      codepage: "WPC1252",
      supportsDleEot: true,
    });

    const baseRoute = await caller.printerRoutes.set({
      commandId: "cmd-route-base",
      station: "kitchen",
      categoryId: null,
      printerId: "imp-kitchen",
      priority: 0,
    });
    expect(baseRoute).toEqual({ ok: true });
    const routes = await caller.printerRoutes.list();
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      station: "kitchen",
      categoryId: null,
      printerId: "imp-kitchen",
      priority: 0,
    });

    await expect(
      caller.printerRoutes.set({
        commandId: "cmd-route-category",
        station: "kitchen",
        categoryId: "cat-bebidas",
        printerId: "imp-kitchen",
        priority: 0,
      }),
    ).resolves.toEqual({ ok: true });
    const routesWithCategory = await caller.printerRoutes.list();
    expect(routesWithCategory).toHaveLength(2);
    const categoryRoute = routesWithCategory.find(route => route.categoryId === "cat-bebidas");
    expect(categoryRoute).toMatchObject({
      station: "kitchen",
      printerId: "imp-kitchen",
      priority: 0,
    });

    await expect(
      caller.printers.deactivate({
        commandId: "cmd-deactivate-blocked",
        id: "imp-kitchen",
      }),
    ).rejects.toMatchObject({ cause: { code: "PRINTER_IN_USE" } });

    await expect(
      caller.printerRoutes.delete({
        commandId: "cmd-route-category-delete",
        id: categoryRoute!.id,
      }),
    ).resolves.toEqual({ ok: true });
    const remainingRoutes = await caller.printerRoutes.list();
    expect(remainingRoutes).toHaveLength(1);
    await expect(
      caller.printerRoutes.delete({
        commandId: "cmd-route-delete",
        id: remainingRoutes[0]!.id,
      }),
    ).resolves.toEqual({ ok: true });
    expect(await caller.printerRoutes.list()).toHaveLength(0);

    await expect(
      caller.printers.deactivate({
        commandId: "cmd-deactivate",
        id: "imp-kitchen",
      }),
    ).resolves.toEqual({ ok: true });
    const listed = await caller.printers.list();
    expect(listed[0]?.active).toBe(false);
  });

  it("testPrint offline devuelve PRINTER_OFFLINE sin colgar", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    await caller.printers.create({
      commandId: "cmd-printer",
      id: "imp-offline",
      name: "Apagada",
      ipAddress: "127.0.0.1",
      port: 1,
      station: "cashier",
      codepage: "PC858",
      supportsDleEot: false,
    });

    const startedAt = Date.now();
    await expect(
      caller.printers.test({
        commandId: "cmd-test-offline",
        id: "imp-offline",
      }),
    ).rejects.toMatchObject({ cause: { code: "PRINTER_OFFLINE" } });
    expect(Date.now() - startedAt).toBeLessThan(2500);

    const status = await caller.printers.status({ id: "imp-offline" });
    expect(status.status).toBe("offline");
  });

  it("testPrint online contra un socket TCP local devuelve ok y estado", async () => {
    const { createServer } = await import("node:net");
    const received: Buffer[] = [];
    const server = createServer(socket => {
      socket.on("data", chunk => received.push(Buffer.from(chunk)));
      socket.resume();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Sin puerto local");
    try {
      const client = createClient();
      const caller = callerFor(client, ADMIN);
      await caller.printers.create({
        commandId: "cmd-online",
        id: "imp-online",
        name: "En línea",
        ipAddress: "127.0.0.1",
        port: address.port,
        station: "kitchen",
        codepage: "PC858",
        supportsDleEot: false,
      });
      const result = await caller.printers.test({
        commandId: "cmd-test-online",
        id: "imp-online",
      });
      expect(result.ok).toBe(true);
      expect(result.status.status).toBe("online");
      expect(received.length).toBeGreaterThan(0);
      const replay = await caller.printers.test({
        commandId: "cmd-test-online",
        id: "imp-online",
      });
      expect(replay).toEqual(result);
      const jobs = await caller.printJobs.list({});
      expect(jobs.filter(job => job.documentType === "test_print")).toHaveLength(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("lista la cola y reimprime dead_letter con marca y auditoría", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    await caller.printers.create({
      commandId: "cmd-printer",
      id: "imp-caja",
      name: "Caja 1",
      ipAddress: "127.0.0.1",
      port: 1,
      station: "cashier",
      codepage: "PC858",
      supportsDleEot: false,
    });

    const repo = new PrintJobsRepo(
      client.connection as unknown as ConstructorParameters<typeof PrintJobsRepo>[0],
    );
    repo.ensureSchema();
    const originalId = repo.enqueue(
      {
        printerId: "imp-caja",
        documentType: "sale_ticket",
        documentId: "sale-1",
        payload: {
          bytesBase64: Buffer.from("TICKET ORIGINAL", "latin1").toString("base64"),
          textPreview: "TICKET ORIGINAL",
        },
        commandId: "cmd-sale-1",
      },
      "2026-12-18T20:00:00.000Z",
    );
    repo.markDeadLetter(originalId, "Sin papel", "2026-12-18T20:00:01.000Z");

    const deadLetters = await caller.printJobs.list({ status: "dead_letter" });
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]?.id).toBe(originalId);

    const retried = await caller.printJobs.retry({
      commandId: "cmd-retry-1",
      id: originalId,
      reason: "Copia solicitada por el cliente",
    });
    expect(retried.newJobId).toBeTruthy();
    expect(retried.newJobId).not.toBe(originalId);

    const replay = await caller.printJobs.retry({
      commandId: "cmd-retry-1",
      id: originalId,
      reason: "Copia solicitada por el cliente",
    });
    expect(replay).toEqual(retried);

    // El worker intenta entregar el nuevo job y, al fallar el puerto, lo deja en `retry`.
    await getPrintRuntime(client).worker.drain();

    const allJobs = await caller.printJobs.list();
    expect(allJobs).toHaveLength(2);
    const newJob = allJobs.find((job) => job.id === retried.newJobId);
    expect(newJob?.status).toBe("retry");
    expect(newJob?.payload.textPreview).toContain("REIMPRESIÓN / COPIA");
    expect(newJob?.payload.meta?.reprintOf).toBe(originalId);

    const audit = client.connection
      .prepare(
        "SELECT actor_id, action, module, command_id, entity_id, reason FROM audit_log WHERE module = 'impresion' AND action = 'reprint'",
      )
      .get() as {
      actor_id: string;
      action: string;
      module: string;
      command_id: string;
      entity_id: string;
      reason: string;
    };
    expect(audit).toMatchObject({
      actor_id: ADMIN.id,
      action: "reprint",
      module: "impresion",
      command_id: "cmd-retry-1",
      entity_id: retried.newJobId,
      reason: "Copia solicitada por el cliente",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it("rechaza con NOT_FOUND impresoras inexistentes", async () => {
    const client = createClient();
    const caller = callerFor(client, ADMIN);
    await expect(
      caller.printers.update({
        commandId: "cmd-missing",
        id: "no-existe",
        name: "X",
      }),
    ).rejects.toMatchObject({ cause: { code: "NOT_FOUND" } });
    await expect(
      caller.printers.status({ id: "no-existe" }),
    ).rejects.toMatchObject({ cause: { code: "NOT_FOUND" } });
    const error = new ConfiguracionError("NOT_FOUND", "prueba");
    expect(error.code).toBe("NOT_FOUND");
  });
});
