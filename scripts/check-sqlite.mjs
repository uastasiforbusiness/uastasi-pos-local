import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE healthcheck (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
db.prepare("INSERT INTO healthcheck (value) VALUES (?)").run("ok");
const result = db.prepare("SELECT value FROM healthcheck WHERE id = 1").get();
db.close();

if (result?.value !== "ok") throw new Error("SQLite no devolvió el resultado esperado.");
console.log("SQLite healthcheck OK");
