const { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess } = require("electron");
const { randomInt } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const {
  HARDENED_WEB_PREFERENCES,
  decideWindowOpen,
  isNavigationAllowed,
  shouldAllowCertificateError,
  validateIpcSender,
} = require("./hardening.cjs");
const { createServerWatchdog } = require("./watchdog.cjs");

let runtime = null;
let watchdog = null;
let mainWindow = null;
let isQuitting = false;

function logHardening(message) {
  console.warn(message);
}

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

function serverProtocol() {
  return runtime?.protocol === "https" ? "https" : "http";
}

function serverUrl() {
  return runtime
    ? `${serverProtocol()}://127.0.0.1:${runtime.port}`
    : "http://127.0.0.1:3000";
}

function lanUrls() {
  const addresses = [];
  const protocol = serverProtocol();
  for (const addressesForInterface of Object.values(os.networkInterfaces())) {
    for (const address of addressesForInterface || []) {
      if (address.family === "IPv4" && !address.internal) {
        addresses.push(`${protocol}://${address.address}:${runtime?.port || 3000}`);
      }
    }
  }
  return addresses;
}

function preloadPath() {
  return path.join(__dirname, "preload.cjs");
}

function wireWebContents(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    const decision = decideWindowOpen(url, { log: logHardening });
    if (decision.action === "allow") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: { ...HARDENED_WEB_PREFERENCES, preload: preloadPath() },
        },
      };
    }
    return { action: "deny" };
  });
  const blockExternalNavigation = (event, url) => {
    if (!isNavigationAllowed(url, { log: logHardening })) event.preventDefault();
  };
  contents.on("will-navigate", blockExternalNavigation);
  contents.on("will-redirect", blockExternalNavigation);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 720,
    title: "Uastasi POS Local",
    backgroundColor: "#103b37",
    webPreferences: { ...HARDENED_WEB_PREFERENCES, preload: preloadPath() },
  });
  wireWebContents(mainWindow.webContents);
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

function serverChildEnv(initialPin) {
  const appRoot = app.getAppPath();
  const env = {
    ...process.env,
    NODE_ENV: "production",
    UASTASI_EMBEDDED: "true",
    UASTASI_APP_ROOT: appRoot,
    POS_DATA_FILE: dataFilePath(),
    // El servicio de onboarding/personal purga este archivo al completar o cambiar PIN.
    UASTASI_INITIAL_PIN_FILE: activationFilePath(),
    UASTASI_STATIC_DIR: path.join(appRoot, "dist", "public"),
  };
  if (initialPin.pin) env.UASTASI_INITIAL_ADMIN_PIN = initialPin.pin;
  return env;
}

async function startLocalPos() {
  const appRoot = app.getAppPath();
  const initialPin = initialPinInfo();
  fs.mkdirSync(path.dirname(dataFilePath()), { recursive: true });
  const env = serverChildEnv(initialPin);
  const serverEntry = path.join(appRoot, "desktop", "server-process.cjs");
  watchdog = createServerWatchdog({
    spawnChild: () =>
      utilityProcess.fork(serverEntry, [], {
        env,
        cwd: appRoot,
        serviceName: "Uastasi POS Server",
      }),
    maxRestarts: 3,
    restartDelayMs: 1500,
    log: (message) => console.warn(message),
    onReady: (info, meta) => {
      const previous = runtime;
      runtime = info;
      if (meta.restarted && mainWindow && !mainWindow.isDestroyed()) {
        if (!previous || previous.port !== info.port || previous.protocol !== info.protocol) {
          mainWindow.loadURL(serverUrl());
        }
      }
    },
    onFatal: (reason) => {
      if (isQuitting) return;
      dialog
        .showMessageBox({
          type: "error",
          title: "Servidor local detenido",
          message: "El servidor local falló repetidamente y no pudo reiniciarse.",
          detail: reason,
        })
        .finally(() => app.quit());
    },
  });
  runtime = await watchdog.start();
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

  // HTTPS local autofirmado (F3-07): acepta excepción solo para localhost/127.0.0.1.
  app.on("certificate-error", (event, _webContents, url, error, _certificate, callback) => {
    if (shouldAllowCertificateError(url)) {
      console.warn(`[Electron] Certificado local aceptado (${error}): ${url}`);
      event.preventDefault();
      callback(true);
      return;
    }
    console.warn(`[Electron] Certificado externo rechazado (${error}): ${url}`);
    callback(false);
  });

  app.whenReady().then(async () => {
    // IPC mínimo con validación de senderFrame.url (RN-ELE-01).
    ipcMain.handle("uastasi:desktop-info", (event) => {
      const check = validateIpcSender(event, serverUrl());
      if (!check.valid) {
        console.warn(`[Electron] IPC rechazado (${check.reason}): ${check.url || "sin URL"}`);
        throw new Error("Remitente de IPC no autorizado.");
      }
      return { version: app.getVersion(), platform: process.platform };
    });

    try {
      const initialPin = await startLocalPos();
      createWindow();
      createMenu();
      if (initialPin.created) {
        await dialog.showMessageBox({
          type: "warning",
          title: "Activa Uastasi POS",
          message: "Código de activación inicial",
          detail: `Ingresa este código una sola vez y cámbialo inmediatamente en la configuración: ${initialPin.pin}\n\nNo lo compartas. La operación no se habilita hasta definir el nuevo PIN de administrador.`,
        });
      }
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const missingFiles = /Faltan archivos del servidor local|ERR_MODULE_NOT_FOUND|Cannot find module/i.test(rawMessage);
      const portBusy = /puerto .*ocupado|EADDRINUSE/i.test(rawMessage);
      await dialog.showMessageBox({
        type: "error",
        title: missingFiles ? "Instalación dañada" : "No se pudo iniciar Uastasi POS",
        message: missingFiles
          ? "No se pudo iniciar el servidor local."
          : portBusy
            ? "El puerto local ya está en uso."
            : "El servidor local no pudo iniciarse.",
        detail: missingFiles
          ? rawMessage
          : portBusy
            ? `${rawMessage}\n\nCierra la otra instancia de Uastasi POS o el programa que usa el puerto.`
            : rawMessage,
      });
      watchdog?.stop();
      app.quit();
    }
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("before-quit", () => {
    isQuitting = true;
    watchdog?.stop();
  });
}
