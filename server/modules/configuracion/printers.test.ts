import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { createSqlitePrinterRegistry } from "../impresion/service";
import {
  ConfiguracionError,
  createPrinter,
  deactivatePrinter,
  deletePrinterRoute,
  getPrinter,
  initializeConfiguration,
  listPrinterRoutes,
  listPrinters,
  resolvePrinterChain,
  resolvePrinterRoute,
  setPrinterRoute,
  updatePrinter,
  type CreatePrinterInput,
  type MutationContext,
  type PrinterEntry,
} from "./service";

const clients: PosDbClient[] = [];

const CONTEXT: MutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: "2026-12-17T20:00:00.000Z",
};

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  initializeConfiguration(client, CONTEXT);
  // `printer_routes.category_id` referencia `categories` (dueño: Catálogo, F2).
  client.connection
    .prepare(
      "INSERT INTO categories (id, name, station, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("cat-bebidas", "Bebidas", "bar", CONTEXT.actorId, CONTEXT.updatedAt ?? new Date().toISOString());
  clients.push(client);
  return client;
}

function addPrinter(
  client: PosDbClient,
  overrides: Partial<CreatePrinterInput> = {},
): PrinterEntry {
  return client.withTransaction(tx =>
    createPrinter(tx, {
      ...CONTEXT,
      name: "Cocina",
      ipAddress: "192.168.1.50",
      station: "kitchen",
      codepage: "PC858",
      ...overrides,
    }),
  );
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("impresoras y rutas (F1-01)", () => {
  it("crea, lista y actualiza impresoras con auditoría anterior/nueva", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-cocina", name: "Cocina" });

    expect(listPrinters(client.connection)).toHaveLength(1);
    expect(getPrinter(client.connection, "imp-cocina")).toMatchObject({
      name: "Cocina",
      station: "kitchen",
      port: 9100,
      active: true,
      isDefaultFallback: false,
    });

    const updated = client.withTransaction(tx =>
      updatePrinter(tx, { ...CONTEXT, printerId: "imp-cocina", name: "Cocina 80mm", port: 9101 }),
    );
    expect(updated).toMatchObject({ name: "Cocina 80mm", port: 9101 });

    const audit = client.connection
      .prepare(
        "SELECT previous_value, new_value FROM audit_log WHERE entity = 'printers' AND action = 'update'",
      )
      .get() as { previous_value: string; new_value: string };
    expect(JSON.parse(audit.previous_value)).toMatchObject({ name: "Cocina", port: 9100 });
    expect(JSON.parse(audit.new_value)).toMatchObject({ name: "Cocina 80mm", port: 9101 });
  });

  it("cambia is_default_fallback de forma atómica y desmarca la anterior", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-a", name: "A", isDefaultFallback: true });
    addPrinter(client, { id: "imp-b", name: "B", isDefaultFallback: true });

    expect(getPrinter(client.connection, "imp-a")?.isDefaultFallback).toBe(false);
    expect(getPrinter(client.connection, "imp-b")?.isDefaultFallback).toBe(true);
    const count = client.connection
      .prepare("SELECT COUNT(*) AS count FROM printers WHERE is_default_fallback = 1")
      .get() as { count: number };
    expect(count.count).toBe(1);

    client.withTransaction(tx =>
      updatePrinter(tx, { ...CONTEXT, printerId: "imp-a", isDefaultFallback: true }),
    );
    expect(getPrinter(client.connection, "imp-a")?.isDefaultFallback).toBe(true);
    expect(getPrinter(client.connection, "imp-b")?.isDefaultFallback).toBe(false);

    const audit = client.connection
      .prepare(
        "SELECT previous_value, new_value FROM audit_log WHERE entity = 'printers' AND entity_id = 'imp-a' AND action = 'update'",
      )
      .get() as { previous_value: string; new_value: string };
    expect(JSON.parse(audit.previous_value)).toMatchObject({ isDefaultFallback: false });
    expect(JSON.parse(audit.new_value)).toMatchObject({ isDefaultFallback: true });
  });

  it("rechaza desactivar una impresora con rutas activas (PRINTER_IN_USE)", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-cocina" });
    addPrinter(client, { id: "imp-barra", station: "bar" });
    const route = client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        station: "kitchen",
        printerId: "imp-cocina",
        priority: 0,
      }),
    );

    let code: string | undefined;
    try {
      client.withTransaction(tx => deactivatePrinter(tx, { ...CONTEXT, printerId: "imp-cocina" }));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfiguracionError);
      code = (error as ConfiguracionError).code;
    }
    expect(code).toBe("PRINTER_IN_USE");
    expect(getPrinter(client.connection, "imp-cocina")?.active).toBe(true);

    client.withTransaction(tx =>
      deletePrinterRoute(tx, { ...CONTEXT, routeId: route.id }),
    );
    const deactivated = client.withTransaction(tx =>
      deactivatePrinter(tx, { ...CONTEXT, printerId: "imp-cocina" }),
    );
    expect(deactivated.active).toBe(false);
  });

  it("hace CRUD de rutas y respeta la unicidad (estación, categoría, prioridad)", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-1" });
    addPrinter(client, { id: "imp-2" });

    const primary = client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        station: "kitchen",
        printerId: "imp-1",
        priority: 0,
      }),
    );
    expect(listPrinterRoutes(client.connection)).toHaveLength(1);

    expect(() =>
      client.withTransaction(tx =>
        setPrinterRoute(tx, { ...CONTEXT, station: "kitchen", printerId: "imp-2", priority: 0 }),
      ),
    ).toThrow(/CONFLICT/);

    const fallback = client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        station: "kitchen",
        printerId: "imp-2",
        priority: 1,
      }),
    );
    expect(listPrinterRoutes(client.connection)).toHaveLength(2);

    const moved = client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        id: primary.id,
        station: "kitchen",
        printerId: "imp-2",
        priority: 2,
      }),
    );
    expect(moved).toMatchObject({ id: primary.id, printerId: "imp-2", priority: 2 });

    client.withTransaction(tx =>
      deletePrinterRoute(tx, { ...CONTEXT, routeId: fallback.id }),
    );
    expect(listPrinterRoutes(client.connection)).toHaveLength(1);
  });

  it("resuelve primaria → fallback de ruta → is_default_fallback", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-cat", name: "Cat" });
    addPrinter(client, { id: "imp-fallback", name: "Fallback ruta" });
    addPrinter(client, { id: "imp-global", name: "Global", isDefaultFallback: true });

    client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        station: "kitchen",
        categoryId: "cat-bebidas",
        printerId: "imp-cat",
        priority: 0,
      }),
    );
    client.withTransaction(tx =>
      setPrinterRoute(tx, {
        ...CONTEXT,
        station: "kitchen",
        categoryId: "cat-bebidas",
        printerId: "imp-fallback",
        priority: 1,
      }),
    );

    const chain = resolvePrinterChain(client.connection, {
      categoryId: "cat-bebidas",
      categoryStation: "kitchen",
    });
    expect(chain.map(route => route.printerId)).toEqual([
      "imp-cat",
      "imp-fallback",
      "imp-global",
    ]);
    expect(chain.map(route => route.source)).toEqual([
      "category",
      "category",
      "default_fallback",
    ]);
    expect(
      resolvePrinterRoute(client.connection, {
        categoryId: "cat-bebidas",
        categoryStation: "kitchen",
      }).printerId,
    ).toBe("imp-cat");
  });

  it("usa rutas base de la estación cuando no hay ruta de categoría", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-base", name: "Base" });
    addPrinter(client, { id: "imp-global", name: "Global", isDefaultFallback: true });
    client.withTransaction(tx =>
      setPrinterRoute(tx, { ...CONTEXT, station: "kitchen", printerId: "imp-base", priority: 0 }),
    );

    const chain = resolvePrinterChain(client.connection, {
      categoryId: "cat-sin-ruta",
      categoryStation: "kitchen",
    });
    expect(chain.map(route => route.printerId)).toEqual(["imp-base", "imp-global"]);
    expect(chain[0].source).toBe("station");
  });

  it("el station_override del producto gana sobre la estación de la categoría", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-barra", station: "bar" });
    client.withTransaction(tx =>
      setPrinterRoute(tx, { ...CONTEXT, station: "bar", printerId: "imp-barra", priority: 0 }),
    );

    const route = resolvePrinterRoute(client.connection, {
      categoryStation: "kitchen",
      productStationOverride: "bar",
    });
    expect(route).toMatchObject({ printerId: "imp-barra", station: "bar" });
  });

  it("sin ruta ni fallback lanza MISSING_PRINTER", () => {
    const client = createClient();
    let code: string | undefined;
    try {
      resolvePrinterRoute(client.connection, { categoryStation: "kitchen" });
    } catch (error) {
      code = (error as ConfiguracionError).code;
    }
    expect(code).toBe("MISSING_PRINTER");
  });

  it("el PrinterRegistry SQLite proyecta printers y actualiza last_seen_at", () => {
    const client = createClient();
    addPrinter(client, { id: "imp-caja", station: "cashier", name: "Caja" });
    const registry = createSqlitePrinterRegistry(client.connection);

    expect(registry.listPrinters()).toHaveLength(1);
    expect(registry.getPrinter("imp-caja")).toMatchObject({
      station: "cashier",
      codepage: "PC858",
      supportsDleEot: true,
      active: true,
    });
    expect(registry.getPrinter("nope")).toBeUndefined();

    registry.updateLastSeen?.("imp-caja", "2026-12-17T21:00:00.000Z");
    expect(getPrinter(client.connection, "imp-caja")?.lastSeenAt).toBe(
      "2026-12-17T21:00:00.000Z",
    );
  });
});
