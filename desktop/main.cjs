const { app, BrowserWindow, dialog, Menu, shell } = require("electron");
const { randomInt } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

let runtime = null;
let mainWindow = null;

function dataFilePath() {
  return path.join(app.getPath("userData"), "data", "uastasi-pos.local.db");
}

function activationFilePath() {
  return path.join(app.getPath("userData"), "initial-activation.json");
}

function activationCompletedPath() {
  return path.join(app.getPath("userData"), "activation-complete.json");
}

function initialPinInfo() {
  // Una vez completada la activación, el PIN inicial ya no debe existir en disco.
  if (fs.existsSync(activationCompletedPath())) return { pin: "", created: false };
  const filePath = activationFilePath();
  if (fs.existsSync(filePath)) return { pin: JSON.parse(fs.readFileSync(filePath, "utf8")).pin, created: false };
  const pin = String(randomInt(0, 10000)).padStart(4, "0");
  fs.writeFileSync(filePath, JSON.stringify({ pin, createdAt: new Date().toISOString() }), { mode: 0o600 });
  return { pin, created: true };
}

// Elimina el archivo con el PIN inicial en cuanto la instalación quedó activada
// y deja un marcador sin datos sensibles para no regenerar PINes.
function purgeInitialPinOnce(posStore) {
  if (!posStore || !fs.existsSync(activationFilePath())) return;
  try {
    if (posStore.publicState().settings.setupCompleted) {
      fs.unlinkSync(activationFilePath());
      fs.writeFileSync(activationCompletedPath(), JSON.stringify({ completedAt: new Date().toISOString() }));
    }
  } catch {
    // Si el servidor aún no responde, se reintenta en el siguiente intervalo.
  }
}

function serverUrl() {
  return runtime ? `http://127.0.0.1:${runtime.port}` : "http://127.0.0.1:3000";
}

function lanUrls() {
  const addresses = [];
  for (const addressesForInterface of Object.values(os.networkInterfaces())) {
    for (const address of addressesForInterface || []) {
      if (address.family === "IPv4" && !address.internal) addresses.push(`http://${address.address}:${runtime?.port || 3000}`);
    }
  }
  return addresses;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 720,
    title: "Uastasi POS Local",
    backgroundColor: "#103b37",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.loadURL(serverUrl());
}

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: "Uastasi POS",
      submenu: [
        { label: "Abrir POS de caja", click: () => mainWindow?.loadURL(serverUrl()) },
        { label: "Abrir en navegador", click: () => shell.openExternal(serverUrl()) },
        {
          label: "Conectar estaciones en la red local",
          click: () => dialog.showMessageBox({ type: "info", title: "Direcciones para meseros, cocina y reparto", message: "Conecta cada estación al mismo Wi-Fi o cableado y abre una de estas direcciones:", detail: lanUrls().join("\n") || "No se detectó una dirección de red. Revisa Wi-Fi o Ethernet." }),
        },
        ...(process.platform === "win32" ? [{
          label: "Iniciar al encender Windows",
          type: "checkbox",
          checked: app.getLoginItemSettings().openAtLogin,
          click: item => app.setLoginItemSettings({ openAtLogin: item.checked }),
        }] : []),
        { type: "separator" },
        {
          label: "Mostrar ubicación de datos",
          click: () => dialog.showMessageBox({ type: "info", title: "Datos locales", message: "Archivo de datos del restaurante", detail: dataFilePath() }),
        },
        { type: "separator" },
        { role: "quit", label: "Salir" },
      ],
    },
    { role: "editMenu", label: "Editar" },
    { role: "viewMenu", label: "Ver" },
  ]));
}

async function startLocalPos() {
  const appRoot = app.getAppPath();
  const initialPin = initialPinInfo();
  process.env.NODE_ENV = "production";
  process.env.UASTASI_EMBEDDED = "true";
  if (initialPin.pin) process.env.UASTASI_INITIAL_ADMIN_PIN = initialPin.pin;
  process.env.POS_DATA_FILE = dataFilePath();
  // El servicio de onboarding/personal purga este archivo al completar o cambiar PIN.
  process.env.UASTASI_INITIAL_PIN_FILE = activationFilePath();
  process.env.UASTASI_STATIC_DIR = path.join(appRoot, "dist", "public");
  fs.mkdirSync(path.dirname(process.env.POS_DATA_FILE), { recursive: true });
  let serverModule;
  try {
    serverModule = await import(path.join(appRoot, "dist", "index.js"));
  } catch (error) {
    // Instalación sin los archivos del servidor: mensaje claro en vez del stack crudo.
    const detail = String(error?.code) === "ERR_MODULE_NOT_FOUND"
      ? "Faltan archivos del servidor local (dist/index.js). Reinstala Uastasi POS Local para reparar la instalación."
      : error instanceof Error ? error.stack || error.message : String(error);
    await dialog.showMessageBox({ type: "error", title: "Instalación dañada", message: "No se pudo iniciar el servidor local.", detail });
    app.quit();
    throw error;
  }
  runtime = await serverModule.startServer();
  // Mientras exista el archivo del PIN inicial se vigila la activación para eliminarlo.
  if (fs.existsSync(activationFilePath())) {
    const purgeTimer = setInterval(() => {
      purgeInitialPinOnce(runtime?.posStore);
      if (!fs.existsSync(activationFilePath())) clearInterval(purgeTimer);
    }, 10_000);
  }
  return initialPin;
}

// Una sola instancia de Electron sobre la misma base SQLite (F2-14).
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    try {
      const initialPin = await startLocalPos();
      createWindow();
      createMenu();
      if (initialPin.created) await dialog.showMessageBox({ type: "warning", title: "Activa Uastasi POS", message: "Código de activación inicial", detail: `Ingresa este código una sola vez y cámbialo inmediatamente en la configuración: ${initialPin.pin}\n\nNo lo compartas. La operación no se habilita hasta definir el nuevo PIN de administrador.` });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const portBusy = /puerto .*ocupado|EADDRINUSE/i.test(message);
      await dialog.showMessageBox({
        type: "error",
        title: "No se pudo iniciar Uastasi POS",
        message: portBusy ? "El puerto local ya está en uso." : "El servidor local no pudo iniciarse.",
        detail: portBusy
          ? `${message}\n\nCierra la otra instancia de Uastasi POS o el programa que usa el puerto.`
          : error instanceof Error ? error.stack || message : message,
      });
      app.quit();
    }
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", () => { if (runtime?.server) runtime.server.close(); });
}
