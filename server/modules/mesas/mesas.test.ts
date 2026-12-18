import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { MesasEventEmitter, type MesasEvent } from "./events";
import {
  createTable,
  createZone,
  deactivateTable,
  deactivateZone,
  getTableStatus,
  listTables,
  transferTable,
  type MesasMutationContext,
  type TableOrdersPort,
} from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const CONTEXT: MesasMutationContext = {
  actorId: "emp-admin",
  actorName: "Admin",
  updatedAt: TS,
  commandId: "cmd-mesa",
  deviceId: "device-1",
};

const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  client.connection
    .prepare(
      `INSERT INTO business_profile (id, name, active, activated_at, updated_by, updated_at)
       VALUES ('restaurante', 'Restaurante', 1, ?, 'test', ?)`,
    )
    .run(TS, TS);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

function seedOpenOrder(client: PosDbClient, tableId: string, id = "ord-1"): string {
  client.connection
    .prepare(
      `INSERT OR IGNORE INTO employees (id, name, role, pin_hash, created_at, updated_at)
       VALUES ('emp-admin', 'Admin', 'admin', 'scrypt2:x:y', ?, ?)`,
    )
    .run(TS, TS);
  client.connection
    .prepare(
      `INSERT INTO orders (id, code, group_id, origin, station, table_id, created_at, created_by, updated_at)
       VALUES (?, ?, ?, 'table', 'kitchen', ?, ?, 'emp-admin', ?)`,
    )
    .run(id, `ORD-${id}`, `grp-${id}`, tableId, TS, TS);
  return id;
}

/** Puerto de Comandas simulado: mueve las comandas abiertas entre mesas. */
function createOrdersPort(initial: Record<string, string[]>): TableOrdersPort & {
  openByTable: Map<string, string[]>;
} {
  const openByTable = new Map(Object.entries(initial).map(([tableId, ids]) => [tableId, [...ids]]));
  return {
    openByTable,
    listOpenOrderIds: tableId => [...(openByTable.get(tableId) ?? [])],
    moveOpenOrders: (fromTableId, toTableId) => {
      const moved = openByTable.get(fromTableId) ?? [];
      openByTable.set(toTableId, [...(openByTable.get(toTableId) ?? []), ...moved]);
      openByTable.set(fromTableId, []);
      return moved;
    },
  };
}

function setupTable(
  client: PosDbClient,
  number = "1",
  name = "Mesa 1",
): { zoneId: string; tableId: string } {
  const zone = client.withTransaction(tx =>
    createZone(tx, CONTEXT, { name: "Salón", profileId: "restaurante" }),
  );
  const table = client.withTransaction(tx =>
    createTable(tx, CONTEXT, { zoneId: zone.id, number, name, capacity: 4 }),
  );
  return { zoneId: zone.id, tableId: table.id };
}

describe("módulo Mesas (F2-04)", () => {
  it("crea zona y mesa y rechaza el número duplicado dentro de la zona", () => {
    const client = createClient();
    const { zoneId } = setupTable(client);

    expect(() =>
      client.withTransaction(tx =>
        createTable(tx, CONTEXT, { zoneId, number: "1", capacity: 2 }),
      ),
    ).toThrowError(/CONFLICT/);
  });

  it("el estado derivado coincide con v_table_status y cambia al pagar la comanda", () => {
    const client = createClient();
    const { tableId } = setupTable(client);
    const orderId = seedOpenOrder(client, tableId);

    const view = () => {
      const row = client.connection
        .prepare("SELECT status FROM v_table_status WHERE table_id = ?")
        .get(tableId) as { status: string } | undefined;
      return row?.status;
    };

    expect(getTableStatus(client.connection, tableId)).toBe("occupied");
    expect(view()).toBe("occupied");
    expect(listTables(client.connection).find(table => table.id === tableId)?.status).toBe(
      "occupied",
    );

    client.connection
      .prepare("UPDATE orders SET payment_status = 'paid', paid_at = ? WHERE id = ?")
      .run(TS, orderId);

    expect(getTableStatus(client.connection, tableId)).toBe("free");
    expect(view()).toBe("free");
  });

  it("no da de baja una mesa con comandas abiertas (TABLE_HAS_OPEN_ORDERS)", () => {
    const client = createClient();
    const { tableId } = setupTable(client);
    seedOpenOrder(client, tableId);

    expect(() =>
      client.withTransaction(tx => deactivateTable(tx, CONTEXT, tableId)),
    ).toThrowError(/TABLE_HAS_OPEN_ORDERS/);
    expect(listTables(client.connection).find(table => table.id === tableId)?.active).toBe(true);
  });

  it("la baja lógica de una mesa libre emite tables:updated con sobre completo", () => {
    const client = createClient();
    const { zoneId, tableId } = setupTable(client);
    const events: MesasEvent[] = [];
    const emitter = new MesasEventEmitter(event => events.push(event));

    const table = client.withTransaction(tx =>
      deactivateTable(tx, CONTEXT, tableId, { events: emitter }),
    );

    expect(table.active).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("tables:updated");
    expect(events[0]?.payload).toMatchObject({
      tableId,
      zoneId,
      action: "deactivate",
      commandId: "cmd-mesa",
      deviceId: "device-1",
      actor: "emp-admin",
      timestamp: TS,
    });
    expect(events[0]?.payload.seq).toBeGreaterThan(0);
  });

  it("no transfiere a una mesa ocupada (TABLE_HAS_OPEN_ORDERS)", () => {
    const client = createClient();
    const source = setupTable(client, "1", "Mesa 1");
    const destination = client.withTransaction(tx =>
      createTable(tx, CONTEXT, { zoneId: source.zoneId, number: "2", capacity: 4 }),
    );
    seedOpenOrder(client, destination.id);
    const orders = createOrdersPort({ [source.tableId]: ["ord-from"] });

    expect(() =>
      client.withTransaction(tx =>
        transferTable(
          tx,
          CONTEXT,
          { fromTableId: source.tableId, toTableId: destination.id },
          orders,
        ),
      ),
    ).toThrowError(/TABLE_HAS_OPEN_ORDERS/);
  });

  it("transfiere solo a mesa libre delegando el movimiento en Comandas", () => {
    const client = createClient();
    const source = setupTable(client, "1", "Mesa 1");
    const destination = client.withTransaction(tx =>
      createTable(tx, CONTEXT, { zoneId: source.zoneId, number: "2", capacity: 4 }),
    );
    const orders = createOrdersPort({ [source.tableId]: ["ord-a", "ord-b"] });
    const events: MesasEvent[] = [];
    const emitter = new MesasEventEmitter(event => events.push(event));

    const result = client.withTransaction(tx =>
      transferTable(
        tx,
        CONTEXT,
        { fromTableId: source.tableId, toTableId: destination.id },
        orders,
        { events: emitter },
      ),
    );

    expect(result.orderIds).toEqual(["ord-a", "ord-b"]);
    expect(orders.listOpenOrderIds(source.tableId)).toEqual([]);
    expect(orders.listOpenOrderIds(destination.id)).toEqual(["ord-a", "ord-b"]);
    expect(events[0]?.payload).toMatchObject({
      tableId: destination.id,
      zoneId: source.zoneId,
      action: "move",
    });
  });

  it("no transfiere una mesa de origen sin comandas pendientes", () => {
    const client = createClient();
    const source = setupTable(client);
    const destination = client.withTransaction(tx =>
      createTable(tx, CONTEXT, { zoneId: source.zoneId, number: "2", capacity: 4 }),
    );

    expect(() =>
      client.withTransaction(tx =>
        transferTable(
          tx,
          CONTEXT,
          { fromTableId: source.tableId, toTableId: destination.id },
          createOrdersPort({}),
        ),
      ),
    ).toThrowError(/CONFLICT/);
  });

  it("no desactiva una zona con mesas activas", () => {
    const client = createClient();
    const { zoneId } = setupTable(client);

    expect(() =>
      client.withTransaction(tx => deactivateZone(tx, CONTEXT, zoneId)),
    ).toThrowError(/CONFLICT/);
  });
});
