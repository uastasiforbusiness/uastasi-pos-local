import "dotenv/config";
import express from "express";
import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../routers";
import { createSessionContext, type SessionActorResolver } from "./trpc";
import { serveStatic } from "./static";
import { LocalPosStore } from "../pos/store";
import { publishServerEvent, registerPosSocket } from "../pos/socketServer";
import { RespaldosEvents, RespaldosEventEmitter } from "../modules/respaldos/events";
import { subscribeConfiguracionEvents } from "../modules/configuracion/events";
import { subscribeMesasEvents } from "../modules/mesas/events";
import { subscribeComandasEvents } from "../modules/comandas/events";
import { reconcileEventSequence } from "../modules/tiempo-real/service";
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
import {
  bindLocalTransport,
  readHttpsSettings,
  resolveCertificateDirectory,
} from "./httpsLocal";
import { findAvailablePort } from "./ports";

export { findAvailablePort };

export async function startServer() {
  const app = express();
  const posStore = new LocalPosStore();
  posStore.initialize();
  // La secuencia de eventos nunca debe reutilizar seq ya emitidos (outbox).
  reconcileEventSequence(posStore.getDatabaseClient().connection);
  // Worker ESC/POS de fondo sobre la misma conexión SQLite y bus de eventos que el POS.
  getPrintRuntime(posStore.getDatabaseClient(), { events: posStore.getPrintEvents() });
  const nodeEnv = process.env.NODE_ENV ?? "development";
  const production = nodeEnv !== "development";

  // F3-07: CSP estricta en producción (`script-src 'self'`, sin unsafe-eval).
  applySecurityHeaders(app, { nodeEnv });

  const httpsConfig = readHttpsSettings(posStore.getDatabaseClient().connection);
  const allowedOrigins = resolveSocketAllowedOrigins({
    nodeEnv,
    extraOrigins: [
      posStore.publicState().settings.lanAddress,
      process.env.POS_SERVER_HOST,
      process.env.POS_SERVER_ORIGIN,
      ...(httpsConfig.enabled ? ["https://localhost:*", "https://127.0.0.1:*"] : []),
    ],
    localNetworkSchemes: httpsConfig.enabled ? ["http", "https"] : ["http"],
  });
  const socketCors = buildSocketCorsOptions(allowedOrigins);
  // Guard de arranque: en producción nunca se acepta un origen comodín.
  assertSocketCorsConfig(socketCors, nodeEnv);

  // Límite acotado de cuerpo HTTP (1 MB) y login por PIN vía HTTP para obtener el token de Socket.io.
  registerBodyParsers(app);
  app.post("/api/auth/login", createPinLoginHandler(posStore));
  // Resolutor de sesión: `getEmployeeFromToken` del store es la única fuente de identidad tRPC.
  const resolveSessionActor: SessionActorResolver = (token) => {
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
  // Producción sirve estáticos antes de abrir el puerto; desarrollo monta Vite tras escuchar.
  if (production) serveStatic(app);

  const preferredHttpPort = parseInt(process.env.PORT || "3000");
  const strictPort = process.env.UASTASI_EMBEDDED === "true" || production;
  const dbPath = posStore.getDatabaseClient().path;
  const transport = await bindLocalTransport(app, {
    https: httpsConfig,
    httpPort: preferredHttpPort,
    strictPort,
    certDir: resolveCertificateDirectory(dbPath),
  });
  const { server, port, protocol, fallbackReason } = transport;

  if (nodeEnv === "development") {
    const { setupVite } = await import("./vite");
    await setupVite(app, server as unknown as HttpServer);
  }

  const io = new SocketIOServer(server, { cors: socketCors });
  registerPosSocket(io, posStore, { allowedOrigins, nodeEnv });
  // F3-08: eventos de Configuración (perfil/flags/impresoras/onboarding) al Tiempo Real.
  const unsubscribeConfigEvents = subscribeConfiguracionEvents((event) => {
    publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
  });
  // F4-01: eventos de Mesas (CRUD y transferencias) al Tiempo Real y outbox.
  const unsubscribeMesasEvents = subscribeMesasEvents((event) => {
    publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
  });
  // Comandas por tRPC: avisar a KDS/pantallas abiertas sin recargar.
  const unsubscribeComandasEvents = subscribeComandasEvents((event) => {
    publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
  });
  // F3-04: job de respaldos automáticos cada `backups.interval_minutes` (15 min)
  // + copia externa diaria. Emite `backup:completed` a Admin vía Tiempo Real.
  const backupScheduler = startAutomaticBackupScheduler(posStore.getDatabaseClient(), {
    events: new RespaldosEventEmitter((event) => {
      if (event.type === RespaldosEvents.BackupCompleted) {
        publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
      } else if (event.type === RespaldosEvents.RestoreCompleted) {
        publishServerEvent(io, posStore, event.type, event.payload as unknown as Record<string, unknown>);
      }
    }),
  });
  server.once("close", () => {
    unsubscribeConfigEvents();
    unsubscribeMesasEvents();
    unsubscribeComandasEvents();
    backupScheduler.stop();
    try {
      posStore.close();
    } catch {
      // Cierre best-effort al apagar el servidor.
    }
  });

  posStore.setServerPort(port);
  if (port !== (protocol === "https" ? httpsConfig.port : preferredHttpPort)) {
    console.log(
      `Port ${protocol === "https" ? httpsConfig.port : preferredHttpPort} is busy, using port ${port} instead`,
    );
  }
  if (fallbackReason) {
    console.warn(`[HTTPS] Arranque en HTTP por fallback: ${fallbackReason}`);
  }
  console.log(`Server running on ${protocol}://localhost:${port}/`);
  return {
    server,
    port,
    protocol,
    httpsFallback: fallbackReason,
    posStore,
  };
}

if (process.env.UASTASI_EMBEDDED !== "true") {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
