import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, type PosDbClient } from "../../db/client";
import { applyCoreSchema } from "../../db/migrations";
import { AuditRepo } from "./repo";
import type { AuditLogRow } from "./schema";
import {
  REDACTED_VALUE,
  createAuditService,
  isSensitiveAuditKey,
  redactSecrets,
  serializeAuditValue,
} from "./service";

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

describe("redacción de secretos en auditoría (F0-05, RN-AUD-06)", () => {
  it("reconoce pin, pin_hash, activation_code y tokens (snake y camelCase)", () => {
    for (const key of [
      "pin",
      "pin_hash",
      "pinHash",
      "activation_code",
      "activationCode",
      "token",
      "sessionToken",
      "access_token",
      "refreshToken",
      "password",
      "apiKey",
    ]) {
      expect(isSensitiveAuditKey(key), key).toBe(true);
    }
    for (const key of ["name", "employeeId", "pin_rate_socket", "amount_cents"]) {
      expect(isSensitiveAuditKey(key), key).toBe(false);
    }
  });

  it("redacta recursivamente sin mutar el original", () => {
    const original = {
      pin: "1234",
      pin_hash: "hash-viejo",
      activation_code: "ACT-1",
      token: "tok-1",
      name: "La Recaída",
      nested: { sessionToken: "sess-1", iva_rate: 16 },
      list: [{ refresh_token: "ref-1" }, { ok: true }],
    };

    expect(redactSecrets(original)).toEqual({
      pin: REDACTED_VALUE,
      pin_hash: REDACTED_VALUE,
      activation_code: REDACTED_VALUE,
      token: REDACTED_VALUE,
      name: "La Recaída",
      nested: { sessionToken: REDACTED_VALUE, iva_rate: 16 },
      list: [{ refresh_token: REDACTED_VALUE }, { ok: true }],
    });
    expect(original.pin).toBe("1234");
    expect(original.nested.sessionToken).toBe("sess-1");

    // Una referencia compartida no es un ciclo: se conserva en ambas ramas.
    const shared = { name: "compartido" };
    expect(redactSecrets({ a: shared, b: shared })).toEqual({
      a: { name: "compartido" },
      b: { name: "compartido" },
    });
  });

  it("serializa el valor ya redactado", () => {
    expect(serializeAuditValue({ pin: "1234", ok: 1 })).toBe(
      `{"pin":"${REDACTED_VALUE}","ok":1}`,
    );
    expect(serializeAuditValue(null)).toBeNull();
    expect(serializeAuditValue(undefined)).toBeNull();
  });

  it("nunca escribe secretos en audit_log", () => {
    const client = createClient();
    const service = createAuditService(
      client.connection,
      { actorId: "emp-1", actorName: "Gabriele", deviceId: "caja-01", ip: "192.168.1.10" },
      () => new Date("2026-12-17T20:00:00.000Z"),
    );

    const entry = service.record({
      module: "personal",
      entity: "employees",
      entityId: "emp-1",
      action: "update",
      previousValue: { pin: "1234", pin_hash: "hash-viejo", activation_code: "ACT-VIEJA" },
      newValue: {
        pin: "5678",
        pin_hash: "hash-nuevo",
        activation_code: "ACT-NUEVA",
        token: "tok-secreto",
      },
      commandId: "cmd-audit-1",
    });

    const raw = client.connection
      .prepare("SELECT * FROM audit_log WHERE id = ?")
      .get(entry.id) as AuditLogRow;

    expect(raw.previous_value).toBe(
      `{"pin":"${REDACTED_VALUE}","pin_hash":"${REDACTED_VALUE}","activation_code":"${REDACTED_VALUE}"}`,
    );
    const serialized = JSON.stringify(raw);
    for (const secret of ["1234", "5678", "hash-viejo", "hash-nuevo", "ACT-VIEJA", "ACT-NUEVA", "tok-secreto"]) {
      expect(serialized, secret).not.toContain(secret);
    }
    expect(raw.actor_id).toBe("emp-1");
    expect(raw.device_id).toBe("caja-01");
    expect(raw.ip).toBe("192.168.1.10");
    expect(raw.command_id).toBe("cmd-audit-1");
    expect(raw.created_at).toBe("2026-12-17T20:00:00.000Z");
  });

  it("registra intentos denegados y lectura por módulo/actor", () => {
    const client = createClient();
    const service = createAuditService(client.connection, {
      actorId: "emp-2",
      actorName: "Cocinero",
    });

    service.recordDenied({
      module: "caja",
      entity: "shifts",
      action: "denied",
      reason: "Rol sin permiso",
      commandId: "cmd-denied",
    });
    service.record({
      module: "settings",
      entity: "settings",
      entityId: "tax.iva_rate",
      action: "update",
      previousValue: { value: 16 },
      newValue: { value: 8 },
    });

    expect(service.list({ module: "caja" })).toHaveLength(1);
    expect(service.list({ actorId: "emp-2" })).toHaveLength(2);
    expect(service.list({ module: "caja" })[0].action).toBe("denied");
  });

  it("el repositorio es append-only: no expone update ni delete", () => {
    const repo = new AuditRepo(createClient().connection);
    expect("update" in repo).toBe(false);
    expect("delete" in repo).toBe(false);
    expect(Object.getOwnPropertyNames(AuditRepo.prototype).sort()).toEqual(
      ["constructor", "ensureSchema", "getById", "insert", "list"].sort(),
    );
  });
});
