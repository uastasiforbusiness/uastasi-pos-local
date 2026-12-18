/**
 * Watchdog del servidor embebido (F3-07, RN-ELE-02).
 *
 * El servidor corre en un proceso hijo (utilityProcess en Electron). Si el
 * hijo muere de forma inesperada, se reinicia con un retraso; tras
 * `maxRestarts` fallos acumulados sin estabilidad, reporta error fatal.
 * La fábrica `spawnChild` se inyecta para probar en Node headless.
 */

function createServerWatchdog(options) {
  if (typeof options?.spawnChild !== "function") {
    throw new Error("createServerWatchdog requiere spawnChild.");
  }
  const spawnChild = options.spawnChild;
  const maxRestarts = Number.isInteger(options.maxRestarts) ? options.maxRestarts : 3;
  const restartDelayMs = Number.isFinite(options.restartDelayMs) ? options.restartDelayMs : 1500;
  const stableResetMs = Number.isFinite(options.stableResetMs) ? options.stableResetMs : 60_000;
  const log = options.log || (() => {});
  const onFatal = options.onFatal || (() => {});
  const onReady = options.onReady || (() => {});
  const setTimeoutFn = options.setTimeout || setTimeout;
  const clearTimeoutFn = options.clearTimeout || clearTimeout;

  let child = null;
  let stopping = false;
  let restartCount = 0;
  let restartTimer = null;
  let stableTimer = null;
  let initial = null;
  let fatalReported = false;

  function clearStableTimer() {
    if (stableTimer) {
      clearTimeoutFn(stableTimer);
      stableTimer = null;
    }
  }

  function settleInitial(error, value) {
    if (!initial) return;
    const current = initial;
    initial = null;
    if (error) current.reject(error);
    else current.resolve(value);
  }

  function reportFatal(reason) {
    if (fatalReported) return;
    fatalReported = true;
    clearStableTimer();
    log(`[watchdog] error fatal: ${reason}`);
    settleInitial(new Error(reason));
    try {
      onFatal(reason);
    } catch {
      // El handler fatal no debe romper el proceso principal.
    }
  }

  function scheduleRestart(code, signal) {
    if (stopping || fatalReported) return;
    const detail = `el servidor local terminó inesperadamente (code=${code ?? "null"}, signal=${signal ?? "null"})`;
    if (restartCount >= maxRestarts) {
      reportFatal(`${detail}; se alcanzó el máximo de ${maxRestarts} reinicios.`);
      return;
    }
    restartCount += 1;
    log(`[watchdog] ${detail}. Reinicio ${restartCount}/${maxRestarts} en ${restartDelayMs} ms.`);
    restartTimer = setTimeoutFn(() => {
      restartTimer = null;
      if (stopping || fatalReported) return;
      launch(false);
    }, restartDelayMs);
  }

  function launch(isInitialLaunch) {
    let spawned;
    try {
      spawned = spawnChild();
    } catch (error) {
      scheduleRestart(undefined, undefined);
      return;
    }
    child = spawned;
    let sawReady = false;

    const handleMessage = (message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "ready") {
        if (sawReady) return;
        sawReady = true;
        const readyInfo = {
          port: Number(message.port),
          protocol: message.protocol === "https" ? "https" : "http",
          httpsFallback: message.httpsFallback || null,
        };
        log(
          `[watchdog] servidor listo en ${readyInfo.protocol}://localhost:${readyInfo.port}` +
            (readyInfo.httpsFallback ? ` (fallback HTTPS: ${readyInfo.httpsFallback})` : ""),
        );
        try {
          onReady(readyInfo, { restarted: !isInitialLaunch });
        } catch {
          // Un error del consumidor no reinicia el servidor.
        }
        settleInitial(null, readyInfo);
        clearStableTimer();
        stableTimer = setTimeoutFn(() => {
          restartCount = 0;
          stableTimer = null;
        }, stableResetMs);
      } else if (message.type === "error") {
        const detail = String(message.message || "Error desconocido del servidor.");
        log(`[watchdog] el servidor reportó error: ${detail}`);
        if (initial) settleInitial(new Error(detail));
      }
    };

    const handleExit = (code, signal) => {
      if (child === spawned) child = null;
      clearStableTimer();
      if (stopping) return;
      scheduleRestart(code, signal);
    };

    const handleError = (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      log(`[watchdog] error del proceso hijo: ${detail}`);
    };

    spawned.on("message", handleMessage);
    spawned.on("exit", handleExit);
    spawned.on("error", handleError);
  }

  return {
    start() {
      if (initial) return initial.promise;
      stopping = false;
      fatalReported = false;
      restartCount = 0;
      let resolveInitial;
      let rejectInitial;
      const promise = new Promise((resolve, reject) => {
        resolveInitial = resolve;
        rejectInitial = reject;
      });
      initial = { promise, resolve: resolveInitial, reject: rejectInitial };
      launch(true);
      return promise;
    },
    stop() {
      stopping = true;
      clearStableTimer();
      if (restartTimer) {
        clearTimeoutFn(restartTimer);
        restartTimer = null;
      }
      const active = child;
      child = null;
      if (active) {
        try {
          active.kill();
        } catch {
          // El hijo ya no está disponible.
        }
      }
      settleInitial(new Error("Watchdog detenido."));
    },
    isRunning() {
      return Boolean(child);
    },
  };
}

module.exports = { createServerWatchdog };
