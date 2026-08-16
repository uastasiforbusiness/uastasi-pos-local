const { app, BrowserWindow, dialog, Menu, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

let runtime = null;
let mainWindow = null;

function dataFilePath() {
  return path.join(app.getPath("userData"), "data", "uastasi-pos.local.json");
}

function initialPinInfo() {
  const filePath = path.join(app.getPath("userData"), "initial-activation.json");
  if (fs.existsSync(filePath)) return { pin: JSON.parse(fs.readFileSync(filePath, "utf8")).pin, created: false };
  const pin = String(Math.floor(1000 + Math.random() * 9000));
  fs.writeFileSync(filePath, JSON.stringify({ pin, createdAt: new Date().toISOString() }), { mode: 0o600 });
  return { pin, created: true };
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
  process.env.UASTASI_INITIAL_ADMIN_PIN = initialPin.pin;
  process.env.POS_DATA_FILE = dataFilePath();
  process.env.UASTASI_STATIC_DIR = path.join(appRoot, "dist", "public");
  fs.mkdirSync(path.dirname(process.env.POS_DATA_FILE), { recursive: true });
  const serverModule = await import(path.join(appRoot, "dist", "index.js"));
  runtime = await serverModule.startServer();
  return initialPin;
}

app.whenReady().then(async () => {
  try {
    const initialPin = await startLocalPos();
    createWindow();
    createMenu();
    if (initialPin.created) await dialog.showMessageBox({ type: "warning", title: "Activa Uastasi POS", message: "Código de activación inicial", detail: `Ingresa este código una sola vez y cámbialo inmediatamente en la configuración: ${initialPin.pin}\n\nNo lo compartas. La operación no se habilita hasta definir el nuevo PIN de administrador.` });
  } catch (error) {
    await dialog.showMessageBox({ type: "error", title: "No se pudo iniciar Uastasi POS", message: "El servidor local no pudo iniciarse.", detail: error instanceof Error ? error.stack || error.message : String(error) });
    app.quit();
  }
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", () => { if (runtime?.server) runtime.server.close(); });
