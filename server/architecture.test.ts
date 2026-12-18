/**
 * Test de fronteras de módulos (`RT-11`, `RT-12`, `docs/reglas.md` §4.3–§4.4).
 *
 * Verifica que:
 * - Existan los 15 módulos canónicos con sus cuatro archivos base.
 * - Ningún módulo importe `repo.ts` ni archivos internos ajenos.
 * - Entre módulos solo se importen las fronteras públicas `service.ts` y `events.ts`.
 * - Ningún módulo dependa del monolito legado `server/pos/store.ts`.
 * - La UI no importe repositorios ni el store del servidor.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SERVER_DIR = path.resolve(import.meta.dirname);
const REPO_ROOT = path.resolve(SERVER_DIR, "..");
const MODULES_DIR = path.join(SERVER_DIR, "modules");
const CLIENT_SRC_DIR = path.join(REPO_ROOT, "client", "src");

const CANONICAL_MODULES = [
  "acceso",
  "auditoria",
  "caja",
  "catalogo",
  "comandas",
  "configuracion",
  "delivery",
  "impresion",
  "inventario",
  "mesas",
  "personal",
  "reportes",
  "respaldos",
  "tiempo-real",
  "ventas",
] as const;

const REQUIRED_FILES = ["service.ts", "repo.ts", "events.ts", "schema.ts"] as const;
const PUBLIC_ENTRIES = new Set(["service", "events"]);

const IMPORT_PATTERN =
  /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g;

function walkTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...walkTsFiles(full));
    } else if (/\.(?:ts|tsx)$/.test(entry) && !/\.test\.ts$|\.spec\.ts$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function importSpecifiers(filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  const specs: string[] = [];
  for (const match of source.matchAll(IMPORT_PATTERN)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec) specs.push(spec);
  }
  return specs;
}

/** Resuelve un especificador relativo a ruta sin extensión; los no relativos devuelven null. */
function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  return path.resolve(path.dirname(fromFile), specifier).replace(/\.(?:ts|tsx)$/, "");
}

function moduleOfResolvedPath(resolved: string): { module: string; target: string } | null {
  const relative = path.relative(MODULES_DIR, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  const [moduleName, ...rest] = relative.split(path.sep);
  return { module: moduleName, target: rest.join("/") };
}

function findBoundaryViolations(): string[] {
  const violations: string[] = [];
  for (const file of walkTsFiles(MODULES_DIR)) {
    const relativeFile = path.relative(MODULES_DIR, file);
    const owner = relativeFile.split(path.sep)[0];
    for (const spec of importSpecifiers(file)) {
      const resolved = resolveRelative(file, spec);
      if (!resolved) continue;

      if (resolved === path.join(SERVER_DIR, "pos", "store")) {
        violations.push(`${relativeFile}: importa el monolito legado server/pos/store`);
        continue;
      }

      const target = moduleOfResolvedPath(resolved);
      if (!target || target.module === owner) continue;

      const baseName = path.basename(target.target);
      if (PUBLIC_ENTRIES.has(baseName) && !target.target.includes("/")) continue;
      violations.push(
        `${relativeFile}: importa ${target.module}/${target.target} (solo service.ts y events.ts son públicos)`,
      );
    }
  }
  return violations;
}

function findUiBoundaryViolations(): string[] {
  const violations: string[] = [];
  for (const file of walkTsFiles(CLIENT_SRC_DIR)) {
    const relativeFile = path.relative(REPO_ROOT, file);
    for (const spec of importSpecifiers(file)) {
      const resolved = resolveRelative(file, spec);
      if (!resolved) continue;
      const normalized = resolved.split(path.sep).join("/");

      if (normalized.endsWith("/server/pos/store")) {
        violations.push(`${relativeFile}: la UI importa server/pos/store`);
        continue;
      }
      if (normalized.includes("/server/modules/")) {
        const moduleRelative = normalized.split("/server/modules/")[1] ?? "";
        const parts = moduleRelative.split("/");
        const entry = parts[1] ?? "";
        if (entry && !PUBLIC_ENTRIES.has(entry)) {
          violations.push(`${relativeFile}: la UI importa ${parts.slice(0, 2).join("/")} (solo service.ts/events.ts)`);
        }
      }
    }
  }
  return violations;
}

describe("Arquitectura de módulos (F0-03)", () => {
  it("existen los 15 módulos canónicos con service, repo, events y schema", () => {
    const expected = [...CANONICAL_MODULES].sort();
    const actual = readdirSync(MODULES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(actual).toEqual(expected);

    for (const moduleName of CANONICAL_MODULES) {
      for (const file of REQUIRED_FILES) {
        const full = path.join(MODULES_DIR, moduleName, file);
        expect(statSync(full).isFile(), `${moduleName}/${file} debe existir`).toBe(true);
      }
    }
  });

  it("ningún módulo importa repo.ts ni archivos internos ajenos (RT-12)", () => {
    const violations = findBoundaryViolations().filter((entry) => entry.includes("/repo"));
    expect(violations).toEqual([]);
  });

  it("entre módulos solo se cruzan fronteras públicas service.ts y events.ts", () => {
    expect(findBoundaryViolations()).toEqual([]);
  });

  it("ningún módulo depende del monolito legado server/pos/store.ts", () => {
    const violations = findBoundaryViolations().filter((entry) => entry.includes("server/pos/store"));
    expect(violations).toEqual([]);
  });

  it("la UI no importa repositorios ni la persistencia del servidor (§4.3)", () => {
    expect(findUiBoundaryViolations()).toEqual([]);
  });
});
