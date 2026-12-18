/**
 * Preload mínimo (F3-07, RN-ELE-01).
 * Compatible con `sandbox: true`: solo usa `contextBridge` e `ipcRenderer` de
 * Electron, nunca expone `ipcRenderer` crudo ni APIs de Node al renderer.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld(
  "uastasiDesktop",
  Object.freeze({
    getInfo: () => ipcRenderer.invoke("uastasi:desktop-info"),
  }),
);
