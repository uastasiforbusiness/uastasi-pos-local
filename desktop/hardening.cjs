/**
 * Reglas puras de endurecimiento de Electron (F3-07, RN-ELE-01).
 * Se separan de `main.cjs` para probarlas en Linux headless con Vitest.
 */

const INTERNAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function normalizeHost(hostname) {
  const lower = String(hostname || "").toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/** true solo para http/https sobre localhost/127.0.0.1/::1. */
function isInternalUrl(candidate) {
  let parsed;
  try {
    parsed = new URL(String(candidate || ""));
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return INTERNAL_HOSTS.has(normalizeHost(parsed.hostname));
}

/** Preferencias seguras de toda BrowserWindow (sandbox + aislamiento + sin Node). */
const HARDENED_WEB_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
});

/**
 * Decide `setWindowOpenHandler`: solo permite URLs internas; todo intento
 * externo o inválido se deniega y se registra en el log.
 */
function decideWindowOpen(candidate, options = {}) {
  const log = options.log || (() => {});
  if (isInternalUrl(candidate)) {
    return { action: "allow", url: String(candidate) };
  }
  log(`[Electron] window.open denegado: ${String(candidate)}`);
  return { action: "deny", url: String(candidate) };
}

/**
 * Guarda de navegación (`will-navigate` / `will-redirect`): bloquea cualquier
 * destino fuera de localhost y registra el intento.
 */
function isNavigationAllowed(candidate, options = {}) {
  const log = options.log || (() => {});
  if (isInternalUrl(candidate)) return true;
  log(`[Electron] navegación bloqueada: ${String(candidate)}`);
  return false;
}

/**
 * Valida el remitente de IPC: `event.senderFrame.url` debe ser una URL interna
 * y, si se indica `expectedOrigin`, del mismo origen que el servidor local.
 */
function validateIpcSender(event, expectedOrigin) {
  let senderUrl;
  try {
    senderUrl = event && event.senderFrame ? event.senderFrame.url : null;
  } catch {
    return { valid: false, reason: "senderFrame_no_disponible", url: null };
  }
  if (!senderUrl) {
    return { valid: false, reason: "senderFrame_sin_url", url: null };
  }
  if (!isInternalUrl(senderUrl)) {
    return { valid: false, reason: "origen_externo", url: String(senderUrl) };
  }
  if (expectedOrigin) {
    try {
      const actual = new URL(senderUrl).origin;
      const expected = new URL(expectedOrigin).origin;
      if (actual !== expected) {
        return { valid: false, reason: "origen_distinto", url: String(senderUrl) };
      }
    } catch {
      return { valid: false, reason: "origen_invalido", url: String(senderUrl) };
    }
  }
  return { valid: true, reason: null, url: String(senderUrl) };
}

/**
 * Electron acepta excepción de certificado solo para el servidor local
 * (HTTPS autofirmado opcional). Cualquier certificado externo se rechaza.
 */
function shouldAllowCertificateError(url) {
  return isInternalUrl(url);
}

module.exports = {
  INTERNAL_HOSTS,
  HARDENED_WEB_PREFERENCES,
  isInternalUrl,
  decideWindowOpen,
  isNavigationAllowed,
  validateIpcSender,
  shouldAllowCertificateError,
};
