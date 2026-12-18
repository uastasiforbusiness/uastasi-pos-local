/**
 * Cliente SQLite compartido del servidor (F0-04, RN-DAT-07).
 *
 * Abre `node:sqlite` (`DatabaseSync`) con WAL + synchronous=FULL +
 * foreign_keys=ON + busy_timeout=5000, expone una instancia de Drizzle ORM
 * (sqlite-proxy sobre la misma conexión) y un helper `withTransaction(fn)`
 * síncrono con `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
 *
 * La propiedad `connection` es la instancia `DatabaseSync` subyacente: los
 * repositorios de `server/modules/*` la reciben para participar en la misma
 * transacción atómica.
 */

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { DatabaseSync as NodeDatabaseSync, SQLInputValue } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => NodeDatabaseSync;
};

export const DEFAULT_DB_RELATIVE_PATH = "data/uastasi-pos.local.db";

function createOrm(connection: NodeDatabaseSync) {
  return drizzle(async (sql, params, method) => {
    const statement = connection.prepare(sql);
    const values = params as SQLInputValue[];
    if (method === "run") {
      statement.run(...values);
      return { rows: [] };
    }
    if (method === "get") {
      const row = statement.get(...values) as Record<string, unknown> | undefined;
      return { rows: row ? Object.values(row) : [] };
    }
    const rows = statement.all(...values) as Array<Record<string, unknown>>;
    return { rows: rows.map((row) => Object.values(row)) };
  });
}

export type PosDrizzle = ReturnType<typeof createOrm>;

export type PosTransaction = {
  /** Misma conexión síncrona; participa de la transacción abierta. */
  connection: NodeDatabaseSync;
  /** Instancia Drizzle apuntando a la misma conexión. */
  orm: PosDrizzle;
};

export type PosDbClient = {
  readonly path: string;
  /** Instancia `DatabaseSync` subyacente (para repositorios síncronos). */
  readonly connection: NodeDatabaseSync;
  /** Instancia Drizzle ORM sobre la misma conexión. */
  readonly orm: PosDrizzle;
  readonly isClosed: boolean;
  withTransaction<T>(fn: (tx: PosTransaction) => T): T;
  close(): void;
};

/** Ruta local de la base: `POS_DATA_FILE` o `data/uastasi-pos.local.db` (`.json`→`.db`). */
export function resolveDatabasePath(explicitPath?: string): string {
  const candidate =
    explicitPath ||
    process.env.POS_DATA_FILE ||
    resolve(process.cwd(), DEFAULT_DB_RELATIVE_PATH);
  if (candidate === ":memory:") return candidate;
  return candidate.endsWith(".json") ? candidate.replace(/\.json$/i, ".db") : candidate;
}

function configureConnection(connection: NodeDatabaseSync): void {
  connection.exec("PRAGMA journal_mode = WAL;");
  connection.exec("PRAGMA synchronous = FULL;");
  connection.exec("PRAGMA foreign_keys = ON;");
  connection.exec("PRAGMA busy_timeout = 5000;");
}

let sharedClient: PosDbClient | null = null;
let sharedPath = "";

/**
 * Instancia SQLite única del proceso (F1-07): `LocalPosStore` y los
 * adaptadores tRPC/runtime de impresión comparten la misma conexión para
 * evitar locks entre el worker de fondo y las consultas administrativas.
 */
export function openSharedDatabase(databasePath?: string): PosDbClient {
  const resolved = resolveDatabasePath(databasePath);
  if (sharedClient && !sharedClient.isClosed && sharedPath === resolved) return sharedClient;
  const client = openDatabase(resolved);
  sharedClient = client;
  sharedPath = resolved;
  return client;
}

/** Desregistra la conexión compartida sin cerrarla (el dueño decide el cierre). */
export function releaseSharedDatabase(client: PosDbClient): void {
  if (sharedClient === client) {
    sharedClient = null;
    sharedPath = "";
  }
}

/** Cierra y descarta la conexión compartida (pruebas / apagado). */
export function resetSharedDatabase(): void {
  const client = sharedClient;
  sharedClient = null;
  sharedPath = "";
  if (client && !client.isClosed) client.close();
}

export function openDatabase(databasePath?: string): PosDbClient {
  const pathToOpen = resolveDatabasePath(databasePath);
  if (pathToOpen !== ":memory:") mkdirSync(dirname(pathToOpen), { recursive: true });

  const connection = new DatabaseSync(pathToOpen);
  configureConnection(connection);
  const orm = createOrm(connection);
  const tx: PosTransaction = { connection, orm };

  let closed = false;
  let depth = 0;

  return {
    path: pathToOpen,
    connection,
    orm,
    get isClosed() {
      return closed;
    },
    withTransaction<T>(fn: (tx: PosTransaction) => T): T {
      if (closed) throw new Error("La base local ya está cerrada.");
      const outer = depth === 0;
      const savepoint = `pos_sp_${depth}`;

      if (outer) connection.exec("BEGIN IMMEDIATE");
      else connection.exec(`SAVEPOINT ${savepoint}`);
      depth += 1;

      try {
        const result = fn(tx);
        if (result && typeof (result as { then?: unknown }).then === "function") {
          throw new Error("withTransaction requiere una función síncrona.");
        }
        if (outer) connection.exec("COMMIT");
        else connection.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        if (outer) {
          try {
            if (connection.isTransaction) connection.exec("ROLLBACK");
          } catch {
            // Se conserva el error original de la transacción.
          }
        } else {
          try {
            connection.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            connection.exec(`RELEASE SAVEPOINT ${savepoint}`);
          } catch {
            // Se conserva el error original de la transacción.
          }
        }
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close() {
      if (closed) return;
      connection.close();
      closed = true;
    },
  };
}
