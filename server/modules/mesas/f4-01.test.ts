/**
 * F4-01 — CRUD de zonas y mesas, baja lógica, transferencia y eventos (P-24).
 */

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createSocketClient, type Socket } from "socket.io-client";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { LocalPosStore } from "../../pos/store";
import { publishServerEvent, registerPosSocket } from "../../pos/socketServer";
import { appRouter } from "../../routers";
import { initializeConfiguration } from "../configuracion/service";
import { subscribeMesasEvents, type MesasEvent } from "./events";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const TS = "2026-12-18T10:00:00.000Z";
const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const WAITER = { id: "emp-waiter", name: "Mesero", role: "waiter" as const };
const KITCHEN = { id: "emp-kitchen", name: "Cocina", role: "kitchen" as const };

const clients: PosDbClient[] = [];
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
});

function cmd(label = "f4-01"): string {
  return `cmd-${label}-${randomUUID()}`;
}

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  const insertEmployee = client.connection.prepare(
    `INSERT INTO employees (id, name, role, pin_hash, active, rate_cents_per_hour, created_at, updated_at)
     VALUES (?, ?, ?, 'scrypt2:seed:hash', 1, 0, ?, ?)`,
  );
  for (const actor of [ADMIN, CASHIER, WAITER, KITCHEN]) {
    insertEmployee.run(actor.id, actor.name, actor.role, TS, TS);
  }
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: TS,
  });
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.completed_at'")
    .run(JSON.stringify(TS));
  client.connection
    .prepare("UPDATE settings SET value = ? WHERE key = 'onboarding.no_printer_mode'")
    .run(JSON.stringify(true));
  clients.push(client);
  return client;
}

type CallerActor =
  | typeof ADMIN
  | typeof CASHIER
  | typeof WAITER
  | typeof KITCHEN;

function callerFor(client: PosDbClient, actor: CallerActor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

async function seedZone(admin: ReturnType<typeof callerFor>, name = "Salón", sortOrder = 0) {
  return admin.tables.zones.create({
    commandId: cmd("zone"),
    name,
    profileId: "restaurante",
    sortOrder,
  });
}

async function seedTable(
  admin: ReturnType<typeof callerFor>,
  zoneId: string,
  number: string,
  extra: Partial<{ name: string; capacity: number; positionX: number; positionY: number }> = {},
) {
  return admin.tables.tables.create({
    commandId: cmd("table"),
    zoneId,
    number,
    name: extra.name,
    capacity: extra.capacity ?? 4,
    positionX: extra.positionX,
    positionY: extra.positionY,
  });
}

async function seedProduct(admin: ReturnType<typeof callerFor>) {
  const category = await admin.catalog.categories.create({
    commandId: cmd("cat"),
    name: "Platos",
    station: "kitchen",
  });
  return admin.catalog.products.create({
    commandId: cmd("prod"),
    sku: `SKU-${randomUUID().slice(0, 8)}`,
    name: "Plato de prueba",
    categoryId: category.id,
    priceCents: 10_000,
    costCents: 2_000,
    trackStock: false,
  });
}

async function openTableOrder(
  admin: ReturnType<typeof callerFor>,
  tableId: string,
  productId: string,
) {
  const created = await admin.orders.create({
    commandId: cmd("order"),
    origin: "table",
    tableId,
    items: [{ productId, qty: 1 }],
  });
  return created.orderIds[0]!;
}

function createStoreFixture(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const store = new LocalPosStore(join(directory, "pos.json"));
  store.initialize();
  cleanup.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

function bootstrapStore(store: LocalPosStore) {
  const admin = store.authenticate("1234");
  store.completeInitialSetup(admin.employee.id, {
    businessName: "La Recaída Bar",
    profile: "restaurant",
    taxRate: 0.16,
    deliveryFee: 0,
    adminPin: "1234",
    staff: [
      { name: "Caja", role: "cashier", pin: "2222" },
      { name: "Cocina", role: "kitchen", pin: "4444" },
    ],
  });
  return {
    admin: store.authenticate("1234"),
    cashier: store.authenticate("2222"),
    kitchen: store.authenticate("4444"),
  };
}

async function startSocketServer(store: LocalPosStore) {
  const server = createServer();
  const io = new SocketServer(server, { transports: ["websocket"] });
  registerPosSocket(io, store);
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => {
    io.close();
    server.close();
  });
  return { io, server, url: `http://127.0.0.1:${port}` };
}

async function openSocket(url: string, token: string) {
  const socket = createSocketClient(url, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
    auth: { token },
  });
  cleanup.push(() => socket.disconnect());
  const connected = Promise.withResolvers<void>();
  socket.once("connect", () => connected.resolve());
  socket.once("connect_error", error => connected.reject(error));
  socket.connect();
  await connected.promise;
  return socket;
}

function waitForEvent<T = Record<string, unknown>>(socket: Socket, event: string): Promise<T> {
  const { promise, resolve: resolveEvent } = Promise.withResolvers<T>();
  socket.once(event, (payload: T) => resolveEvent(payload));
  return promise;
}

describe("F4-01 — CRUD de zonas y mesas, transferencia y eventos", () => {
  it("CRUD zona: admin crea, edita, desactiva y reactiva; cajero recibe FORBIDDEN", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const cashier = callerFor(client, CASHIER);

    const zone = await seedZone(admin, "Salón", 2);
    expect(zone).toMatchObject({
      name: "Salón",
      profileId: "restaurante",
      sortOrder: 2,
      active: true,
    });

    const edited = await admin.tables.zones.update({
      commandId: cmd("zone-update"),
      id: zone.id,
      name: "Salón principal",
      sortOrder: 1,
      layoutJson: "grid",
    });
    expect(edited).toMatchObject({ name: "Salón principal", sortOrder: 1, active: true });

    const off = await admin.tables.zones.deactivate({ commandId: cmd("zone-off"), id: zone.id });
    expect(off).toEqual({ ok: true });
    expect((await admin.tables.zone.list()).find(item => item.id === zone.id)?.active).toBe(false);

    const on = await admin.tables.zone.update({
      commandId: cmd("zone-on"),
      id: zone.id,
      active: true,
    });
    expect(on.active).toBe(true);

    await expect(
      cashier.tables.zones.create({
        commandId: cmd("zone-cashier"),
        name: "Barra",
        profileId: "restaurante",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { code: "PERMISSION_DENIED" } });
    await expect(
      cashier.tables.zones.update({
        commandId: cmd("zone-cashier-update"),
        id: zone.id,
        name: "No permitido",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { code: "PERMISSION_DENIED" } });
    await expect(
      cashier.tables.zones.deactivate({
        commandId: cmd("zone-cashier-off"),
        id: zone.id,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { code: "PERMISSION_DENIED" } });
  });

  it("CRUD mesa: admin crea y edita; número duplicado en la misma zona es CONFLICT", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin, "Salón");
    const terrace = await seedZone(admin, "Terraza");

    const table = await seedTable(admin, zone.id, "1", {
      name: "Ventana",
      capacity: 4,
      positionX: 12,
      positionY: 30,
    });
    expect(table).toMatchObject({
      zoneId: zone.id,
      number: "1",
      name: "Ventana",
      capacity: 4,
      positionX: 12,
      positionY: 30,
      status: "free",
      active: true,
    });

    await expect(seedTable(admin, zone.id, "1")).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "CONFLICT" },
    });

    const otherZoneTable = await seedTable(admin, terrace.id, "1");
    expect(otherZoneTable.zoneId).toBe(terrace.id);

    const updated = await admin.tables.table.update({
      commandId: cmd("table-update"),
      id: table.id,
      name: "Ventana principal",
      capacity: 6,
      positionX: 25,
      positionY: 40,
      zoneId: terrace.id,
      number: "2",
    });
    expect(updated).toMatchObject({
      name: "Ventana principal",
      capacity: 6,
      positionX: 25,
      positionY: 40,
      zoneId: terrace.id,
      number: "2",
    });
    expect(await admin.tables.table.list({ zoneId: terrace.id })).toHaveLength(2);
  });

  it("baja de mesa con comanda abierta falla con TABLE_HAS_OPEN_ORDERS y detalle (P-24)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin);
    const table = await seedTable(admin, zone.id, "1");
    const product = await seedProduct(admin);
    const orderId = await openTableOrder(admin, table.id, product.id);

    await expect(
      admin.tables.tables.deactivate({ commandId: cmd("table-off"), id: table.id }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "TABLE_HAS_OPEN_ORDERS" },
      message: expect.stringContaining(orderId),
    });
    expect((await admin.tables.tables.list()).find(item => item.id === table.id)?.active).toBe(true);
  });

  it("baja de mesa libre es lógica y emite tables:updated", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin);
    const table = await seedTable(admin, zone.id, "1");
    const events: MesasEvent[] = [];
    const unsubscribe = subscribeMesasEvents(event => events.push(event));
    try {
      await expect(
        admin.tables.tables.deactivate({ commandId: cmd("table-free-off"), id: table.id }),
      ).resolves.toEqual({ ok: true });
    } finally {
      unsubscribe();
    }
    expect((await admin.tables.tables.list()).find(item => item.id === table.id)?.active).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "tables:updated",
      payload: { tableId: table.id, zoneId: zone.id, action: "deactivate", actor: ADMIN.id },
    });
  });

  it("no desactiva una zona con mesas ocupadas (advertencia/bloqueo del servidor)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin);
    const table = await seedTable(admin, zone.id, "1");
    const product = await seedProduct(admin);
    await openTableOrder(admin, table.id, product.id);

    await expect(
      admin.tables.zones.deactivate({ commandId: cmd("zone-occupied-off"), id: zone.id }),
    ).rejects.toMatchObject({ code: "CONFLICT", cause: { code: "CONFLICT" } });
    await expect(
      admin.tables.zones.update({
        commandId: cmd("zone-occupied-update"),
        id: zone.id,
        active: false,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", cause: { code: "CONFLICT" } });
    expect((await admin.tables.zones.list()).find(item => item.id === zone.id)?.active).toBe(true);
  });

  it("transferencia a mesa libre mueve la comanda y emite tables:updated", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const waiter = callerFor(client, WAITER);
    const zone = await seedZone(admin);
    const source = await seedTable(admin, zone.id, "1");
    const destination = await seedTable(admin, zone.id, "2");
    const product = await seedProduct(admin);
    const orderId = await openTableOrder(admin, source.id, product.id);

    const events: MesasEvent[] = [];
    const unsubscribe = subscribeMesasEvents(event => events.push(event));
    let result: { fromTableId: string; toTableId: string; orderIds: string[] };
    try {
      result = await waiter.tables.transfer({
        commandId: cmd("transfer-ok"),
        fromTableId: source.id,
        toTableId: destination.id,
      });
    } finally {
      unsubscribe();
    }

    expect(result).toEqual({
      fromTableId: source.id,
      toTableId: destination.id,
      orderIds: [orderId],
    });
    expect((await admin.orders.get({ orderId })).tableId).toBe(destination.id);

    const listed = await admin.tables.tables.list({ zoneId: zone.id });
    expect(listed.find(item => item.id === source.id)?.status).toBe("free");
    expect(listed.find(item => item.id === destination.id)?.status).toBe("occupied");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "tables:updated",
      payload: {
        tableId: destination.id,
        zoneId: zone.id,
        action: "move",
        actor: WAITER.id,
      },
    });
    expect(events[0]?.payload.seq).toBeGreaterThan(0);
  });

  it("transferencia a mesa ocupada falla con TABLE_HAS_OPEN_ORDERS y no mueve comandas (P-24)", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin);
    const source = await seedTable(admin, zone.id, "1");
    const destination = await seedTable(admin, zone.id, "2");
    const product = await seedProduct(admin);
    const sourceOrderId = await openTableOrder(admin, source.id, product.id);
    await openTableOrder(admin, destination.id, product.id);

    await expect(
      callerFor(client, CASHIER).tables.transfer({
        commandId: cmd("transfer-busy"),
        fromTableId: source.id,
        toTableId: destination.id,
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "TABLE_HAS_OPEN_ORDERS" },
      message: expect.stringContaining("mesa destino"),
    });
    expect((await admin.orders.get({ orderId: sourceOrderId })).tableId).toBe(source.id);
  });

  it("transferencia sin permiso (cocina) falla con FORBIDDEN", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const zone = await seedZone(admin);
    const source = await seedTable(admin, zone.id, "1");
    const destination = await seedTable(admin, zone.id, "2");

    await expect(
      callerFor(client, KITCHEN).tables.transfer({
        commandId: cmd("transfer-kitchen"),
        fromTableId: source.id,
        toTableId: destination.id,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { code: "PERMISSION_DENIED" } });
  });

  it("el estado de la vista de mesas coincide con v_table_status", async () => {
    const client = createClient();
    const admin = callerFor(client, ADMIN);
    const cashier = callerFor(client, CASHIER);
    const zone = await seedZone(admin);
    const occupied = await seedTable(admin, zone.id, "1");
    const free = await seedTable(admin, zone.id, "2");
    const product = await seedProduct(admin);
    const orderId = await openTableOrder(admin, occupied.id, product.id);

    const view = new Map(
      (
        client.connection
          .prepare("SELECT table_id, status FROM v_table_status")
          .all() as Array<{ table_id: string; status: string }>
      ).map(row => [row.table_id, row.status]),
    );
    const listed = await cashier.tables.tables.list({ zoneId: zone.id });
    for (const table of listed) {
      expect(table.status).toBe(view.get(table.id));
    }
    expect(listed.find(table => table.id === occupied.id)?.status).toBe("occupied");
    expect(listed.find(table => table.id === free.id)?.status).toBe("free");

    client.connection.prepare("UPDATE orders SET payment_status = 'paid', paid_at = ? WHERE id = ?").run(TS, orderId);
    const refreshed = await cashier.tables.tables.list({ zoneId: zone.id });
    expect(refreshed.find(table => table.id === occupied.id)?.status).toBe("free");
  });

  it("una actualización de mesa llega por Socket.io como tables:updated en menos de 1 s (F2-08)", async () => {
    const store = createStoreFixture("uastasi-f401-events-");
    const sessions = bootstrapStore(store);
    const { io, url } = await startSocketServer(store);
    const cashierSocket = await openSocket(url, sessions.cashier.token);
    const adminCaller = appRouter.createCaller({
      db: store.getDatabaseClient(),
      actor: {
        id: sessions.admin.employee.id,
        name: sessions.admin.employee.name,
        role: "admin" as const,
      },
    });
    const zone = await seedZone(adminCaller, "Salón eventos");
    const table = await seedTable(adminCaller, zone.id, "1");

    const unsubscribe = subscribeMesasEvents(event => {
      publishServerEvent(io, store, event.type, event.payload as unknown as Record<string, unknown>);
    });
    try {
      const receivedEvent = waitForEvent<Record<string, unknown>>(cashierSocket, "tables:updated");
      const startedAt = Date.now();
      const commandId = cmd("socket-update");
      await adminCaller.tables.tables.update({
        commandId,
        id: table.id,
        name: "Mesa actualizada",
      });
      const payload = await receivedEvent;
      const elapsedMs = Date.now() - startedAt;

      expect(elapsedMs).toBeLessThan(1000);
      expect(payload).toMatchObject({
        tableId: table.id,
        zoneId: zone.id,
        action: "update",
        commandId,
        actor: sessions.admin.employee.id,
      });
      expect(payload.seq).toBeGreaterThan(0);
    } finally {
      unsubscribe();
    }
  });

  it("la UI de Mesas y Settings usa los contratos tRPC y muestra el detalle de bajas", () => {
    const tablesView = readFileSync(resolve("client/src/pages/Tables/index.tsx"), "utf8");
    expect(tablesView).toContain("trpc.tables.transfer.useMutation");
    expect(tablesView).toContain("table.status");
    expect(tablesView).toContain("Transferir mesa");
    expect(tablesView).not.toContain('requestPos("table:transfer"');

    const tablesSection = readFileSync(
      resolve("client/src/pages/Settings/sections/TablesSection.tsx"),
      "utf8",
    );
    expect(tablesSection).toContain("Posición X");
    expect(tablesSection).toContain("Posición Y");
    expect(tablesSection).toContain("Orden");
    expect(tablesSection).toContain("TABLE_HAS_OPEN_ORDERS");
    expect(tablesSection).toContain("openOrderCodes");

    const adapters = readFileSync(resolve("client/src/pages/Settings/adapters.ts"), "utf8");
    expect(adapters).toContain("useTrpcTablesAdapter");
    expect(adapters).toContain("trpc.tables.zones.create.useMutation");
    expect(adapters).toContain("trpc.tables.tables.deactivate.useMutation");
  });
});
