import { afterEach, describe, expect, it } from "vitest";

import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { AuditEventEmitter, type AuditEvent } from "./events";
import { createAuditService } from "./service";

const TS = "2026-12-18T10:00:00.000Z";
const clients: PosDbClient[] = [];

function createClient(): PosDbClient {
  const client = openDatabase(":memory:");
  applyCoreSchema(client.connection);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

describe("módulo Auditoría (F2-06)", () => {
  it("redacta pin, pin_hash, token y activation_code y guarda contexto actor/deviceId/ip", () => {
    const client = createClient();
    const service = createAuditService(
      client.connection,
      { actorId: "emp-1", actorName: "Gabriela", deviceId: "caja-01", ip: "192.168.1.20" },
      () => new Date(TS),
    );

    const row = service.record({
      module: "acceso",
      entity: "session",
      entityId: "emp-1",
      action: "login",
      previousValue: {
        pin: "1234",
        pin_hash: "scrypt2:salt:hash",
        token: "tok-secreto",
        activation_code: "ACT-999",
      },
      newValue: { employeeId: "emp-1", role: "admin" },
      commandId: "cmd-aud-1",
    });

    const persisted = client.connection
      .prepare("SELECT * FROM audit_log WHERE id = ?")
      .get(row.id) as Record<string, unknown>;
    expect(persisted.actor_id).toBe("emp-1");
    expect(persisted.actor_name).toBe("Gabriela");
    expect(persisted.device_id).toBe("caja-01");
    expect(persisted.ip).toBe("192.168.1.20");
    expect(persisted.created_at).toBe(TS);
    expect(persisted.command_id).toBe("cmd-aud-1");

    const serialized = JSON.stringify(persisted);
    for (const secret of ["1234", "scrypt2:salt:hash", "tok-secreto", "ACT-999"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(String(persisted.previous_value)).toContain("[REDACTED]");
  });

  it("es append-only: conserva entradas y no expone update ni delete", () => {
    const client = createClient();
    const service = createAuditService(client.connection, {
      actorId: "emp-2",
      actorName: "Cocinero",
    });

    service.record({ module: "reportes", entity: "report", action: "read", detail: "Lectura" });
    service.record({ module: "caja", entity: "shift", action: "write", detail: "Cierre" });
    service.recordDenied({ module: "caja", entity: "shift", reason: "Sin permiso" });

    expect(service.list()).toHaveLength(3);
    expect("update" in service).toBe(false);
    expect("delete" in service).toBe(false);
    expect(
      (client.connection.prepare("SELECT COUNT(*) AS count FROM audit_log").get() as { count: number })
        .count,
    ).toBe(3);
  });

  it("emite audit:entry-recorded con el payload interno ya persistido", () => {
    const client = createClient();
    const events: AuditEvent[] = [];
    const emitter = new AuditEventEmitter(event => events.push(event));
    const service = createAuditService(
      client.connection,
      { actorId: "emp-1", actorName: "Admin" },
      () => new Date(TS),
      emitter,
    );

    const row = service.record({
      module: "personal",
      entity: "employee",
      entityId: "emp-9",
      action: "create",
      commandId: "cmd-1",
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("audit:entry-recorded");
    expect(events[0]?.payload).toEqual({
      id: row.id,
      module: "personal",
      entity: "employee",
      entityId: "emp-9",
      action: "create",
      actorId: "emp-1",
      commandId: "cmd-1",
      createdAt: TS,
    });
  });
});
