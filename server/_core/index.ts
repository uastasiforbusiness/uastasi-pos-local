import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { Server as SocketIOServer } from "socket.io";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createContext } from "./trpc";
import { serveStatic } from "./static";
import { LocalPosStore } from "../pos/store";
import { registerPosSocket } from "../pos/socketServer";
import { getPrintRuntime } from "../trpc/printRuntime";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

export async function startServer() {
  const app = express();
  const server = createServer(app);
  const posStore = new LocalPosStore();
  posStore.initialize();
  // Worker ESC/POS de fondo sobre la misma conexión SQLite y bus de eventos que el POS.
  getPrintRuntime(posStore.getDatabaseClient(), { events: posStore.getPrintEvents() });
  const io = new SocketIOServer(server, { cors: { origin: true, methods: ["GET", "POST"] } });
  registerPosSocket(io, posStore);
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    const { setupVite } = await import("./vite");
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  posStore.setServerPort(port);
  await new Promise<void>(resolve => server.listen(port, resolve));
  console.log(`Server running on http://localhost:${port}/`);
  return { server, port, posStore };
}

if (process.env.UASTASI_EMBEDDED !== "true") {
  startServer().catch(error => { console.error(error); process.exitCode = 1; });
}
