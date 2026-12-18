import express from "express";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { registerBodyParsers } from "./bodyLimits";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()?.();
});

async function startEchoServer() {
  const app = express();
  registerBodyParsers(app);
  app.post("/echo", (req, res) => {
    res.json({ ok: true, body: req.body });
  });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${port}`;
}

describe("Límite de payload HTTP (F2-15)", () => {
  it("acepta un JSON pequeño y responde 413 si supera 1 MB", async () => {
    const url = await startEchoServer();
    const small = await fetch(`${url}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "ok" }),
    });
    expect(small.status).toBe(200);

    const oversized = await fetch(`${url}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "x".repeat(1024 * 1024 + 64) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("responde 413 si un formulario urlencoded supera 1 MB", async () => {
    const url = await startEchoServer();
    const body = `data=${"x".repeat(1024 * 1024 + 64)}`;
    const oversized = await fetch(`${url}/echo`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    expect(oversized.status).toBe(413);
  });
});
