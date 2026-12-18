import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PrinterHealthMonitor, type HealthMonitorOptions } from "./health";
import { createTcpSocketFactory } from "./tcp";
import type { PrinterConfig } from "./types";

const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers.length = 0;
});

function printer(port: number, overrides: Partial<PrinterConfig> = {}): PrinterConfig {
  return {
    id: "prn-1",
    name: "Caja 1",
    ip: "127.0.0.1",
    port,
    station: "cashier",
    paperWidthMm: 80,
    codepage: "PC858",
    supportsDleEot: true,
    isDefaultFallback: false,
    active: true,
    ...overrides,
  };
}

async function startPrinter(onChunk: (socket: net.Socket, command: Buffer) => void) {
  const received: Buffer[] = [];
  const server = net.createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      received.push(Buffer.from(chunk));
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 3) {
        const command = pending.subarray(0, 3);
        pending = pending.subarray(3);
        onChunk(socket, command);
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  return { port: address.port, received };
}

function responder(values: Record<number, number>) {
  return (socket: net.Socket, command: Buffer) => {
    if (command[0] === 0x10 && command[1] === 0x04) {
      socket.write(Buffer.from([values[command[2]] ?? 0]));
    }
  };
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

function monitor(overrides: Partial<HealthMonitorOptions> = {}) {
  return new PrinterHealthMonitor({
    connect: createTcpSocketFactory(),
    timeoutMs: 150,
    ...overrides,
  });
}

describe("PrinterHealthMonitor DLE EOT", () => {
  it("reporta online cuando la impresora responde sana", async () => {
    const { port } = await startPrinter(responder({ 1: 0x00, 2: 0x00, 3: 0x00, 4: 0x00 }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("online");
    expect(status.tcpReachable).toBe(true);
    expect(status.dleEotSupported).toBe(true);
    expect(status.cached).toBe(false);
  });

  it("detecta fin de papel", async () => {
    const { port } = await startPrinter(responder({ 2: 0x08 }));
    expect((await monitor().getStatus(printer(port))).status).toBe("no_paper");
  });

  it("detecta tapa abierta (prioridad sobre papel)", async () => {
    const { port } = await startPrinter(responder({ 2: 0x09 }));
    expect((await monitor().getStatus(printer(port))).status).toBe("open_cover");
  });

  it("detecta error de cutter", async () => {
    const { port } = await startPrinter(responder({ 3: 0x02 }));
    expect((await monitor().getStatus(printer(port))).status).toBe("cutter_error");
  });

  it("expone cajón abierto y papel near-end", async () => {
    const { port } = await startPrinter(responder({ 1: 0x01, 4: 0x01 }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("online");
    expect(status.drawerOpen).toBe(true);
    expect(status.paperNearEnd).toBe(true);
  });

  it("degrada a unknown si el clon acepta TCP pero no responde DLE EOT", async () => {
    const { port } = await startPrinter(() => undefined);
    const status = await monitor({ timeoutMs: 40 }).getStatus(printer(port));
    expect(status.status).toBe("unknown");
    expect(status.tcpReachable).toBe(true);
    expect(status.error).toBe("DLE EOT timeout");
  });

  it("con supports_dle_eot=false solo prueba TCP y no envía comandos", async () => {
    const { port, received } = await startPrinter(responder({}));
    const status = await monitor().getStatus(printer(port, { supportsDleEot: false }));
    expect(status.status).toBe("online");
    expect(status.tcpReachable).toBe(true);
    expect(received).toHaveLength(0);
  });

  it("reporta offline si TCP:9100 no acepta conexión", async () => {
    const port = await freePort();
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("offline");
    expect(status.tcpReachable).toBe(false);
  });

  it("cachea el resultado 30 s y evita re-sondear", async () => {
    const { port, received } = await startPrinter(responder({}));
    const health = monitor();
    const first = await health.getStatus(printer(port));
    const chunksAfterFirst = received.length;
    const second = await health.getStatus(printer(port));
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(received.length).toBe(chunksAfterFirst);
    await health.getStatus(printer(port), { force: true });
    expect(received.length).toBeGreaterThan(chunksAfterFirst);
  });
});
