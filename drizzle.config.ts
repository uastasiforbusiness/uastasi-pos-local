import { defineConfig } from "drizzle-kit";

function resolveDatabasePath(): string {
  const candidate = process.env.POS_DATA_FILE || "data/uastasi-pos.local.db";
  if (candidate === ":memory:") return candidate;
  return candidate.endsWith(".json") ? candidate.replace(/\.json$/i, ".db") : candidate;
}

export default defineConfig({
  schema: "./drizzle/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    url: resolveDatabasePath(),
  },
});
