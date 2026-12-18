import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { Server as SocketIOServer } from "socket.io";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createSessionContext, type SessionActorResolver } from "./trpc";
import { serveStatic } from "./static";
import { LocalPosStore } from "../pos/store";
import { publishServerEvent, registerPosSocket } from "../pos/socketServer";
import { RespaldosEvents, RespaldosEventEmitter } from "../modules/respaldos/events";
import { subscribeConfiguracionEvents } from "../modules/configuracion/events";
import { startAutomaticBackupScheduler } from "../modules/respaldos/service";
import { createPinLoginHandler } from "../pos/authHttp";
import {
  assertSocketCorsConfig,
  buildSocketCorsOptions,
  resolveSocketAllowedOrigins,
} from "../pos/socketSecurity";
import { registerBodyParsers } from "./bodyLimits";
import { getPrintRuntime } from "../trpc/printRuntime";
import { applySecurityHeaders } from "./securityHeaders";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

/**
 * Busca puerto libre desde `startPort`.
 * - `strict=true` (producción embebida): el puerto configurado debe estar libre;
 *   no se deriva en silencio a otro puerto porque dos servidores sobre el mismo
 *   SQLite se pisarían el blob `pos_state`.
 * - `strict=false` (desarrollo): conserva la búsqueda hasta +20.
 */
export async function findAvailablePort(
  startPort: number = 3000,
  options: { strict?: boolean } = {},
): Promise<number> {
  if (options.strict) {
    if (await isPortAvailable(startPort)) return startPort;
    throw new Error(
      `El puerto ${startPort} está ocupado. Uastasi POS Local necesita ese puerto para operar ` +
        `y no debe compartir la base SQLite con otro servidor. Cierra el programa que lo usa o cambia PORT.`,
    );
  }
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
  // F3-07: CSP estricta en producción (`script-src 'self'`, sin unsafe-eval).
  applySecurityHeaders(app, { nodeEnv: process.env.NODE_ENV ?? "development" });
  const posStore = new LocalPosStore();
  posStore.initialize();
  // Worker ESC/POS de fondo sobre la misma conexión SQLite y bus de eventos que el POS.
  getPrintRuntime(posStore.getDatabaseClient(), { events: posStore.getPrintEvents() });
  const nodeEnv = process.env.NODE_ENV ?? "development";
  const allowedOrigins = resolveSocketAllowedOrigins({
    nodeEnv,
    extraOrigins: [
      posStore.publicState().settings.lanAddress,
      process.env.POS_SERVER_HOST,
      process.env.POS_SERVER_ORIGIN,
    ],
  });
  const socketCors = buildSocketCorsOptions(allowedOrigins);
  // Guard de arranque: en producción nunca se acepta un origen comodín.
  assertSocketCorsConfig(socketCors, nodeEnv);
  const io = new SocketIOServer(server, { cors: socketCors });
  registerPosSocket(io, posStore, { allowedOrigins, nodeEnv });
  // F3-08: eventos de Configuración (perfil/flags/impresoras/onboarding) al Tiempo Real.
  const unsubscribeConfigEvents = subscribeConfiguracionEvents(event => {
    publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
  });
  server.once("close", () => unsubscribeConfigEvents());
  // F3-04: job de respaldos automáticos cada `backups.interval_minutes` (15 min)
  // + copia externa diaria. Emite `backup:completed` a Admin vía Tiempo Real.
  const backupScheduler = startAutomaticBackupScheduler(posStore.getDatabaseClient(), {
    events: new RespaldosEventEmitter(event => {
      if (event.type === RespaldosEvents.BackupCompleted) {
        publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
      } else if (event.type === RespaldosEvents.RestoreCompleted) {
        publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
      }
    }),
  });
  server.once("close", () => backupScheduler.stop());
  // Límite acotado de cuerpo HTTP (1 MB) y login por PIN vía HTTP para obtener el token de Socket.io.
  registerBodyParsers(app);
  app.post("/api/auth/login", createPinLoginHandler(posStore));
  // Resolutor de sesión: `getEmployeeFromToken` del store es la única fuente de identidad tRPC.
  const resolveSessionActor: SessionActorResolver = token => {
    try {
      const employee = posStore.getEmployeeFromToken(token);
      return { id: employee.id, name: employee.name, role: employee.role };
    } catch {
      return null;
    }
  };
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext: createSessionContext(resolveSessionActor),
    }),
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    const { setupVite } = await import("./vite");
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const strictPort = process.env.UASTASI_EMBEDDED === "true" || process.env.NODE_ENV === "production";
  const port = await findAvailablePort(preferredPort, { strict: strictPort });

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  posStore.setServerPort(port);
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(
          new Error(
            `El puerto ${port} está ocupado (EADDRINUSE). Cierra la otra instancia de Uastasi POS ` +
              `o el programa que usa el puerto antes de arrancar.`,
          ),
        );
      } else {
        reject(error);
      }
    };
    server.once("error", onError);
    server.listen(port, () => {
      server.off("error", onError);
      resolve();
    });
  });
  console.log(`Server running on http://localhost:${port}/`);
  return { server, port, posStore };
}

if (process.env.UASTASI_EMBEDDED !== "true") {
  startServer().catch(error => { console.error(error); process.exitCode = 1; });
}
