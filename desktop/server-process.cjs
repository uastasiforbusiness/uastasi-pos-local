/**
 * Entrada del proceso hijo del servidor embebido (F3-07).
 * Se ejecuta dentro de `utilityProcess` de Electron (también acepta IPC de
 * Node en pruebas): importa `dist/index.js`, llama `startServer()` y avisa al
 * padre el puerto/protocolo cuando está listo.
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");

function sendToParent(message) {
  try {
    if (process.parentPort && typeof process.parentPort.postMessage === "function") {
      process.parentPort.postMessage(message);
    } else if (typeof process.send === "function") {
      process.send(message);
    }
  } catch {
    // El padre pudo cerrarse durante el arranque.
  }
}

function onParentMessage(handler) {
  if (process.parentPort && typeof process.parentPort.on === "function") {
    process.parentPort.on("message", (event) => handler(event?.data));
  } else if (typeof process.on === "function") {
    process.on("message", handler);
  }
}

async function main() {
  const appRoot = process.env.UASTASI_APP_ROOT || path.resolve(__dirname, "..");
  const serverEntry = path.join(appRoot, "dist", "index.js");
  let serverModule;
  try {
    serverModule = await import(pathToFileURL(serverEntry).href);
  } catch (error) {
    const missing =
      String(error?.code) === "ERR_MODULE_NOT_FOUND" ||
      /Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(error?.message || error));
    if (missing) {
      throw new Error(
        "Faltan archivos del servidor local (dist/index.js). Reinstala Uastasi POS Local para reparar la instalación.",
      );
    }
    throw error;
  }
  if (typeof serverModule.startServer !== "function") {
    throw new Error("El archivo del servidor local no expone startServer().");
  }
  const runtime = await serverModule.startServer();
  sendToParent({
    type: "ready",
    port: runtime.port,
    protocol: runtime.protocol || "http",
    httpsFallback: runtime.httpsFallback || null,
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const finish = () => process.exit(0);
    try {
      runtime.server.close(finish);
      setTimeout(finish, 1000).unref?.();
    } catch {
      finish();
    }
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  onParentMessage((message) => {
    if (message && message.type === "shutdown") shutdown();
  });
  if (typeof process.on === "function") {
    process.on("disconnect", shutdown);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  sendToParent({ type: "error", message });
  console.error(error);
  process.exit(1);
});
