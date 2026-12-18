#!/usr/bin/env node
/**
 * Cutover v1→v2 con el servidor DETENIDO (`docs/esquema-v2.md` §3, F2-12).
 *
 * Uso:
 *   node scripts/remigrate-v2.mjs [--force] [ruta-a-la-base.db]
 *
 * Si no se pasa ruta, usa `POS_DATA_FILE` o `data/uastasi-pos.local.db`.
 * - Si la base ya está migrada con el mismo hash → no-op (no toca nada).
 * - Si está divergente o en `not_ready` → exige `--force` explícito.
 * - Antes de borrar tablas crea un respaldo `backups/remigrate-*.bak` verificado.
 * - Limpia tablas de dominio v2, borra marcadores y re-ejecuta `migrateV1ToV2`.
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const rawArgs = process.argv.slice(2);
const force = rawArgs.includes("--force");
const positional = rawArgs.filter(arg => arg !== "--force");
const argPath = positional[0];
const candidate = argPath || process.env.POS_DATA_FILE || resolve(projectRoot, "data/uastasi-pos.local.db");
const dbPath = candidate.endsWith(".json") ? candidate.replace(/\.json$/i, ".db") : candidate;

if (dbPath !== ":memory:" && !existsSync(dbPath)) {
  console.error(`No existe la base local: ${dbPath}`);
  process.exit(1);
}

const runner = `
import { openDatabase } from "./server/db/client.ts";
import { remigrateV1ToV2 } from "./server/db/migrations/remigrateV2.ts";

const dbPath = process.argv[1];
const force = process.argv[2] === "force";
const client = openDatabase(dbPath);
try {
  const result = remigrateV1ToV2(client, { force });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(\`[remigrate-v2] ERROR: \${message}\`);
  process.exitCode = 1;
} finally {
  client.close();
}
`;

const child = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    runner,
    "--",
    dbPath,
    force ? "force" : "noforce",
  ],
  { cwd: projectRoot, stdio: "inherit" },
);

process.exit(child.status ?? 1);
