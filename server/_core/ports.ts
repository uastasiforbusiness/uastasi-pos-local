import net from "node:net";

export function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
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
 *   SQLite se pisarían el estado.
 * - `strict=false` (desarrollo): conserva la búsqueda hasta +20.
 */
export async function findAvailablePort(
  startPort: number = 3000,
  options: { strict?: boolean } = {},
): Promise<number> {
  const normalized = Math.max(1, Math.trunc(Number(startPort) || 3000));
  if (options.strict) {
    if (await isPortAvailable(normalized)) return normalized;
    throw new Error(
      `El puerto ${normalized} está ocupado. Uastasi POS Local necesita ese puerto para operar ` +
        `y no debe compartir la base SQLite con otro servidor. Cierra el programa que lo usa o cambia PORT.`,
    );
  }
  for (let port = normalized; port < normalized + 20; port++) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(`No available port found starting from ${normalized}`);
}
