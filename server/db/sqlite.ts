/**
 * Tipos mínimos de la conexión SQLite síncrona (`node:sqlite` `DatabaseSync`).
 *
 * Los repositorios de los módulos reciben esta interfaz estructural en vez de
 * importar el tipo nativo, de modo que los tests pueden pasar la misma
 * conexión del cliente y participar de su transacción (`RN-DAT-07`).
 */

import type { SQLInputValue } from "node:sqlite";

export type SqliteRunResult = {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
};

export type SqliteStatement = {
  all: (...params: SQLInputValue[]) => unknown[];
  get: (...params: SQLInputValue[]) => unknown;
  run: (...params: SQLInputValue[]) => SqliteRunResult;
};

export type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};
