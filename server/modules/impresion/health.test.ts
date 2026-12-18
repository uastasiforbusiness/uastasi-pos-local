import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PrinterHealthMonitor, isValidDleEotByte, type HealthMonitorOptions } from "./health";
import { createTcpSocketFactory } from "./tcp";
import type { PrinterConfig } from "./types";

const servers: net.Server[] = [];

const HEALTHY = 0x12; // bits fijos: bit1=1, bit4=1; bit0=0, bit7=0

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

/** Responde DLE EOT; los comandos no indicados responden sano (0x12). */
function responder(values: Record<number, number>) {
  return (socket: net.Socket, command: Buffer) => {
    if (command[0] === 0x10 && command[1] === 0x04) {
      socket.write(Buffer.from([values[command[2]] ?? HEALTHY]));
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
  it("valida el byte DLE EOT por sus bits fijos", () => {
    expect(isValidDleEotByte(0x12)).toBe(true);
    expect(isValidDleEotByte(0x1a)).toBe(true);
    expect(isValidDleEotByte(0x00)).toBe(false);
    expect(isValidDleEotByte(0x10)).toBe(false);
    expect(isValidDleEotByte(0x92)).toBe(false);
    expect(isValidDleEotByte(null)).toBe(false);
  });

  it("reporta online sin fallos cuando los cuatro bytes son sanos (0x12)", async () => {
    const { port } = await startPrinter(responder({ 1: HEALTHY, 2: HEALTHY, 3: HEALTHY, 4: HEALTHY }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("online");
    expect(status.tcpReachable).toBe(true);
    expect(status.dleEotSupported).toBe(true);
    expect(status.cached).toBe(false);
    expect(status.paperNearEnd).toBe(false);
    expect(status.drawerOpen).toBe(false);
  });

  it("detecta offline por EOT1 bit3 (0x1A)", async () => {
    const { port } = await startPrinter(responder({ 1: 0x1a }));
    expect((await monitor().getStatus(printer(port))).status).toBe("offline");
  });

  it("detecta tapa abierta por EOT2 bit2 (0x16)", async () => {
    const { port } = await startPrinter(responder({ 2: 0x16 }));
    expect((await monitor().getStatus(printer(port))).status).toBe("open_cover");
  });

  it("detecta fin de papel por EOT2 bit5 (0x32)", async () => {
    const { port } = await startPrinter(responder({ 2: 0x32 }));
    expect((await monitor().getStatus(printer(port))).status).toBe("no_paper");
  });

  it("detecta error de cutter por EOT3 bit3 (0x1A), no por el bit1 fijo", async () => {
    const { port } = await startPrinter(responder({ 3: 0x1a }));
    expect((await monitor().getStatus(printer(port))).status).toBe("cutter_error");
    // Un EOT3 sano (0x12, con bit1=1) no debe reportar cutter_error.
    const healthy = await startPrinter(responder({ 3: HEALTHY }));
    expect((await monitor().getStatus(printer(healthy.port))).status).toBe("online");
  });

  it("detecta fin de papel por EOT4 bits5-6 (0x32 / 0x52) antes que near-end", async () => {
    const bit5 = await startPrinter(responder({ 4: 0x32 }));
    expect((await monitor().getStatus(printer(bit5.port))).status).toBe("no_paper");
    const bit6 = await startPrinter(responder({ 4: 0x52 }));
    expect((await monitor().getStatus(printer(bit6.port))).status).toBe("no_paper");
  });

  it("trata near-end de EOT4 bits2-3 como aviso y no como sin papel", async () => {
    const { port } = await startPrinter(responder({ 4: 0x16 }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("online");
    expect(status.paperNearEnd).toBe(true);
  });

  it("expone cajón abierto por EOT1 bit2 sin tumbar el estado online", async () => {
    const { port } = await startPrinter(responder({ 1: 0x16 }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("online");
    expect(status.drawerOpen).toBe(true);
  });

  it("no considera sano un byte inválido (0x00)", async () => {
    const { port } = await startPrinter(responder({ 1: 0x00, 2: 0x00, 3: 0x00, 4: 0x00 }));
    const status = await monitor().getStatus(printer(port));
    expect(status.status).toBe("unknown");
    expect(status.status).not.toBe("online");
    expect(status.error).toBe("DLE EOT inválido");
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
