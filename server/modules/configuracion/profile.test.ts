/**
 * F3-08 — Perfil, feature flags y override La Recaída.
 *
 * Cubre P-16 (bar con cocina activa imprime sin cambiar de perfil), P-17
 * (cambio de perfil con comandas → PENDING_ORDERS_EXIST), coherencia antes de
 * guardar, runtime de flags en comandas/impresión y eventos por Socket.io.
 */

import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Server as SocketServer } from "socket.io";
import { io as createSocketClient, type Socket } from "socket.io-client";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { registerPosSocket, publishServerEvent } from "../../pos/socketServer";
import { LocalPosStore } from "../../pos/store";
import { appRouter } from "../../routers";
import {
  createCategory,
  saveProduct,
  type CatalogoMutationContext,
} from "../catalogo/service";
import { createOrder, listOrders, type ComandasMutationContext } from "../comandas/service";
import { setSetting } from "../configuracion/service";
import {
  ConfiguracionEventEmitter,
  type ConfiguracionEvent,
} from "./events";
import {
  configureProfile,
  createPrinter,
  getActiveProfile,
  getProfileSectionState,
  initializeConfiguration,
  listFeatureFlagEntries,
  resolveProfileFeatureFlags,
  setActiveProfile,
  setFeatureFlag,
  setPrinterRoute,
  validateProfileConfig,
  type MutationContext,
} from "./service";

process.env.UASTASI_INITIAL_ADMIN_PIN = "1234";

const TS = "2026-12-18T10:00:00.000Z";
const ADMIN = { id: "emp-admin", name: "Admin", role: "admin" as const };
const CASHIER = { id: "emp-cash", name: "Cajera", role: "cashier" as const };
const CONTEXT: MutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
  commandId: "cmd-cfg",
  deviceId: "caja-1",
};
const CATALOG_CONTEXT: CatalogoMutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
};
const ORDER_CONTEXT: ComandasMutationContext = {
  actorId: ADMIN.id,
  actorName: ADMIN.name,
  updatedAt: TS,
  deviceId: "caja-1",
};

const clients: PosDbClient[] = [];
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
  for (const client of clients.splice(0)) if (!client.isClosed) client.close();
});

function callerFor(client: PosDbClient, actor = ADMIN) {
  return appRouter.createCaller({ db: client, actor });
}

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  initializeConfiguration(client, {
    actorId: ADMIN.id,
    actorName: ADMIN.name,
    updatedAt: TS,
  });
  clients.push(client);
  return client;
}

function createSessionPrinter(
  client: PosDbClient,
  station: "kitchen" | "bar" | "expo" | "cashier",
): string {
  const id = `imp-${station}`;
  client.withTransaction(tx => {
    createPrinter(tx, {
      ...CONTEXT,
      id,
      name: `Impresora ${station}`,
      ipAddress: station === "kitchen" ? "192.168.1.50" : station === "bar" ? "192.168.1.51" : "192.168.1.52",
      port: 9100,
      station,
      paperWidthMm: 80,
      codepage: "PC858",
    });
    setPrinterRoute(tx, {
      ...CONTEXT,
      station,
      categoryId: null,
      printerId: id,
      priority: 0,
    });
  });
  return id;
}

function setupCatalog(client: PosDbClient) {
  const kitchen = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Cocina", station: "kitchen" }),
  );
  const bar = client.withTransaction(tx =>
    createCategory(tx, CATALOG_CONTEXT, { name: "Barra", station: "bar" }),
  );
  const burger = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BURGER-F308",
      name: "Hamburguesa",
      categoryId: kitchen.id,
      trackStock: false,
      priceCents: 5_000,
      costCents: 1_500,
    }),
  ).product;
  const beer = client.withTransaction(tx =>
    saveProduct(tx, CATALOG_CONTEXT, {
      sku: "BEER-F308",
      name: "Cerveza",
      categoryId: bar.id,
      trackStock: false,
      priceCents: 2_000,
      costCents: 500,
    }),
  ).product;
  return { burger, beer };
}

function flagsFor(
  client: PosDbClient,
  profileId: "restaurante" | "bar" | "taqueria" | "cafeteria",
  overrides: Partial<Record<string, boolean>> = {},
) {
  const state = getProfileSectionState(client.connection);
  return (state.flagsByProfile[profileId] ?? []).map(flag => ({
    key: flag.key,
    enabled: overrides[flag.key] ?? flag.enabled,
  }));
}

function printJobs(client: PosDbClient, commandId: string) {
  return client.connection
    .prepare(
      `SELECT printer_id, document_type, status FROM print_jobs
       WHERE command_id = ? ORDER BY document_type, printer_id`,
    )
    .all(commandId) as Array<{
      printer_id: string;
      document_type: string;
      status: string;
    }>;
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
  const { promise, resolve } = Promise.withResolvers<T>();
  socket.once(event, (payload: T) => resolve(payload));
  return promise;
}

describe("F3-08 — perfil y feature flags", () => {
  it("el selector de perfil es solo Admin: admin guarda y cajero recibe PERMISSION_DENIED", async () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    createSessionPrinter(client, "bar");
    const admin = callerFor(client);
    const cashier = callerFor(client, CASHIER);

    const state = await admin.business.profile.state();
    expect(state.profiles).toHaveLength(4);
    expect(state.activeProfileId).toBe("restaurante");

    await expect(cashier.business.profile.state()).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { code: "PERMISSION_DENIED" },
    });
    await expect(
      cashier.business.profile.configure({
        commandId: "cmd-cashier-profile",
        profileId: "bar",
        flags: flagsFor(client, "bar"),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", cause: { code: "PERMISSION_DENIED" } });

    await admin.business.profile.configure({
      commandId: "cmd-admin-profile",
      profileId: "bar",
      flags: flagsFor(client, "bar"),
    });
    expect((await admin.business.profile.state()).activeProfileId).toBe("bar");
  });

  it("coherencia visual: kitchen en bar es override y bar.enabled es heredado", () => {
    const client = createClient();
    const state = getProfileSectionState(client.connection);
    const kitchen = state.flagsByProfile.bar.find(flag => flag.key === "kitchen.enabled");
    const bar = state.flagsByProfile.bar.find(flag => flag.key === "bar.enabled");

    expect(kitchen).toMatchObject({
      enabled: true,
      isOverride: true,
      defaultEnabled: false,
    });
    expect(bar).toMatchObject({
      enabled: true,
      isOverride: false,
      defaultEnabled: true,
    });
    expect(resolveProfileFeatureFlags(client.connection, "bar")).toMatchObject({
      "kitchen.enabled": true,
      "bar.enabled": true,
    });
  });

  it("P-16: perfil bar con cocina por override imprime cocina y barra sin cambiar de perfil", () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    createSessionPrinter(client, "bar");
    const { burger, beer } = setupCatalog(client);

    client.withTransaction(tx =>
      setActiveProfile(tx, { ...CONTEXT, profileId: "bar", commandId: "cmd-bar-profile" }),
    );
    const created = client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-p16" },
        {
          origin: "direct",
          items: [
            { productId: burger.id, qty: 1 },
            { productId: beer.id, qty: 1 },
          ],
        },
      ),
    );

    expect(getActiveProfile(client.connection)?.id).toBe("bar");
    const stations = listOrders(client.connection, { openOnly: true })
      .map(order => order.station)
      .sort();
    expect(stations).toEqual(["bar", "kitchen"]);
    expect(created.orderIds).toHaveLength(2);
    expect(printJobs(client, "cmd-p16")).toEqual([
      { printer_id: "imp-bar", document_type: "order_delta", status: "queued" },
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);
    expect(
      listFeatureFlagEntries(client.connection, "bar").find(flag => flag.key === "kitchen.enabled"),
    ).toMatchObject({ enabled: true, isOverride: true });
  });

  it("guardar override en runtime redirige la comanda y refleja el flag", async () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    const { beer } = setupCatalog(client);
    const admin = callerFor(client);

    await admin.business.profile.configure({
      commandId: "cmd-toggle-bar-off",
      profileId: "restaurante",
      flags: flagsFor(client, "restaurante", { "bar.enabled": false }),
    });

    expect(
      listFeatureFlagEntries(client.connection, "restaurante").find(
        flag => flag.key === "bar.enabled",
      ),
    ).toMatchObject({ enabled: false, isOverride: true });

    const created = client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-runtime-bar-off" },
        { origin: "direct", items: [{ productId: beer.id, qty: 1 }] },
      ),
    );
    expect(listOrders(client.connection, { openOnly: true }).map(order => order.station)).toEqual([
      "kitchen",
    ]);
    expect(created.orderIds).toHaveLength(1);
    expect(printJobs(client, "cmd-runtime-bar-off")).toEqual([
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);
  });

  it("P-17: cambiar de perfil con comandas abiertas devuelve PENDING_ORDERS_EXIST sin cambiar perfil", () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    createSessionPrinter(client, "bar");
    const { burger } = setupCatalog(client);

    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-open-order" },
        { origin: "direct", items: [{ productId: burger.id, qty: 1 }] },
      ),
    );
    expect(() =>
      client.withTransaction(tx =>
        setActiveProfile(tx, { ...CONTEXT, profileId: "bar", commandId: "cmd-p17" }),
      ),
    ).toThrowError(expect.objectContaining({ code: "PENDING_ORDERS_EXIST" }));
    expect(getActiveProfile(client.connection)?.id).toBe("restaurante");

    const validation = validateProfileConfig(client.connection, {
      profileId: "bar",
      flags: flagsFor(client, "bar"),
    });
    expect(validation).toMatchObject({ valid: false, status: "incoherente" });
    expect(validation.errors.join(" ")).toContain("PENDING_ORDERS_EXIST");
  });

  it("coherencia: estación activa sin impresora bloquea validar y guardar (salvo Solo KDS)", () => {
    const client = createClient();

    const validation = validateProfileConfig(client.connection, {
      profileId: "bar",
      flags: flagsFor(client, "bar"),
    });
    expect(validation.valid).toBe(false);
    expect(validation.status).toBe("incoherente");
    expect(validation.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("MISSING_PRINTER: La estación kitchen"),
        expect.stringContaining("MISSING_PRINTER: La estación bar"),
      ]),
    );

    expect(() =>
      client.withTransaction(tx =>
        configureProfile(tx, {
          ...CONTEXT,
          commandId: "cmd-incoherent",
          profileId: "bar",
          flags: flagsFor(client, "bar"),
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "MISSING_PRINTER" }));

    client.withTransaction(tx =>
      setFeatureFlag(tx, { ...CONTEXT, key: "kitchen.enabled", profileId: "restaurante", enabled: false }),
    );
    expect(() =>
      client.withTransaction(tx =>
        setFeatureFlag(tx, {
          ...CONTEXT,
          key: "kitchen.enabled",
          profileId: "restaurante",
          enabled: true,
          commandId: "cmd-no-printer",
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "MISSING_PRINTER" }));
  });

  it("emite profile:changed con from, to y actor_id", () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    createSessionPrinter(client, "bar");
    const events: ConfiguracionEvent[] = [];
    const emitter = new ConfiguracionEventEmitter(event => events.push(event));

    client.withTransaction(tx =>
      setActiveProfile(
        tx,
        { ...CONTEXT, profileId: "bar", commandId: "cmd-profile-event" },
        { events: emitter },
      ),
    );

    const event = events.find(item => item.type === "profile:changed");
    expect(event?.payload).toMatchObject({
      from: "restaurante",
      to: "bar",
      newProfileId: "bar",
      actor_id: ADMIN.id,
      commandId: "cmd-profile-event",
    });
  });

  it("emite featureFlags:updated con flags_diff y actor_id", () => {
    const client = createClient();
    const events: ConfiguracionEvent[] = [];
    const emitter = new ConfiguracionEventEmitter(event => events.push(event));

    client.withTransaction(tx =>
      setFeatureFlag(
        tx,
        {
          ...CONTEXT,
          key: "bar.enabled",
          profileId: "restaurante",
          enabled: false,
          commandId: "cmd-flag-event",
        },
        { events: emitter },
      ),
    );

    const event = events.find(item => item.type === "featureFlags:updated");
    expect(event?.payload).toMatchObject({
      profileId: "restaurante",
      actor_id: ADMIN.id,
      commandId: "cmd-flag-event",
      flags_diff: { "bar.enabled": { from: true, to: false } },
      flags: { "bar.enabled": false },
    });
  });

  it("featureFlags:updated llega a caja por Socket.io con roles autorizados", async () => {
    const store = createStoreFixture("uastasi-f308-cashier-");
    const sessions = bootstrapStore(store);
    const { io, url } = await startSocketServer(store);
    const cashier = await openSocket(url, sessions.cashier.token);
    const received = waitForEvent(cashier, "featureFlags:updated");
    const emitter = new ConfiguracionEventEmitter(event => {
      publishServerEvent(io, store, event.type, event.payload as unknown as Record<string, unknown>);
    });

    store.getDatabaseClient().withTransaction(tx =>
      setFeatureFlag(
        tx,
        {
          actorId: sessions.admin.employee.id,
          actorName: sessions.admin.employee.name,
          updatedAt: TS,
          commandId: "cmd-sock-cashier",
          key: "delivery.enabled",
          profileId: "restaurante",
          enabled: false,
        },
        { events: emitter },
      ),
    );
    const payload = await received;

    expect(payload).toMatchObject({
      commandId: "cmd-sock-cashier",
      actor_id: sessions.admin.employee.id,
      flags_diff: { "delivery.enabled": { from: true, to: false } },
    });
  });

  it("featureFlags:updated llega a cocina por Socket.io para reflejar kitchen.enabled", async () => {
    const store = createStoreFixture("uastasi-f308-kitchen-");
    const sessions = bootstrapStore(store);
    const { io, url } = await startSocketServer(store);
    const kitchen = await openSocket(url, sessions.kitchen.token);
    const received = waitForEvent(kitchen, "featureFlags:updated");
    const emitter = new ConfiguracionEventEmitter(event => {
      publishServerEvent(io, store, event.type, event.payload as unknown as Record<string, unknown>);
    });

    store.getDatabaseClient().withTransaction(tx =>
      setFeatureFlag(
        tx,
        {
          actorId: sessions.admin.employee.id,
          actorName: sessions.admin.employee.name,
          updatedAt: TS,
          commandId: "cmd-sock-kitchen",
          key: "kitchen.enabled",
          profileId: "restaurante",
          enabled: false,
        },
        { events: emitter },
      ),
    );
    const payload = await received;

    expect(payload).toMatchObject({
      commandId: "cmd-sock-kitchen",
      actor_id: sessions.admin.employee.id,
      flags_diff: { "kitchen.enabled": { from: true, to: false } },
    });
    expect(payload).toHaveProperty("flags");
  });

  it("expo.enabled controla la impresión de expo_ticket en runtime", () => {
    const client = createClient();
    createSessionPrinter(client, "kitchen");
    createSessionPrinter(client, "expo");
    const { burger } = setupCatalog(client);
    client.withTransaction(tx =>
      setSetting(tx, {
        ...CONTEXT,
        key: "print.expo_always",
        category: "print",
        value: true,
      }),
    );

    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-expo-on" },
        { origin: "direct", items: [{ productId: burger.id, qty: 1 }] },
      ),
    );
    expect(printJobs(client, "cmd-expo-on")).toEqual([
      { printer_id: "imp-expo", document_type: "expo_ticket", status: "queued" },
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);

    client.withTransaction(tx =>
      setFeatureFlag(tx, {
        ...CONTEXT,
        key: "expo.enabled",
        profileId: "restaurante",
        enabled: false,
      }),
    );
    client.withTransaction(tx =>
      createOrder(
        tx,
        { ...ORDER_CONTEXT, commandId: "cmd-expo-off" },
        { origin: "direct", items: [{ productId: burger.id, qty: 1 }] },
      ),
    );
    expect(printJobs(client, "cmd-expo-off")).toEqual([
      { printer_id: "imp-kitchen", document_type: "order_delta", status: "queued" },
    ]);
  });
});
