import { beforeEach, describe, expect, it, vi } from "vitest";

const emitted: Array<{ event: string; payload: unknown }> = [];
let ackResult: { ok: boolean; data?: unknown; error?: string } = { ok: true, data: "ok" };

vi.mock("socket.io-client", () => ({
  io: () => ({
    autoConnect: false,
    connected: false,
    auth: {},
    connect: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    emit: (event: string, payload: unknown, ack: (result: typeof ackResult) => void) => {
      emitted.push({ event, payload });
      ack(ackResult);
    },
  }),
}));

describe("commandId generado por el cliente antes del primer intento", () => {
  beforeEach(() => {
    emitted.length = 0;
    ackResult = { ok: true, data: "ok" };
  });

  it("requestPos agrega un commandId UUID no vacío antes de emitir", async () => {
    const { requestPos } = await import("../../client/src/lib/posSocket");
    await requestPos("order:create", { origin: "direct", items: [] });
    expect(emitted).toHaveLength(1);
    const payload = emitted[0]!.payload as { commandId?: string; origin?: string };
    expect(payload.origin).toBe("direct");
    expect(typeof payload.commandId).toBe("string");
    expect(payload.commandId!.length).toBeGreaterThan(10);
  });

  it("requestPos preserva el commandId explícito del llamador para reintentos idempotentes", async () => {
    const { requestPos } = await import("../../client/src/lib/posSocket");
    await requestPos("table:checkout", {
      commandId: "cmd-cliente-reintento",
      tableId: "table-1",
      paymentMethod: "cash",
    });
    expect((emitted[0]!.payload as { commandId: string }).commandId).toBe("cmd-cliente-reintento");
    expect((emitted[0]!.payload as { tableId: string }).tableId).toBe("table-1");
  });
});
