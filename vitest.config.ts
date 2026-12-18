import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    include: ["server/**/*.test.ts", "server/**/*.spec.ts", "shared/**/*.test.ts"],
    coverage: {
      provider: "v8",
      all: true,
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      include: [
        "server/modules/ventas/**/*.ts",
        "server/modules/caja/**/*.ts",
        "server/modules/inventario/**/*.ts",
        "server/middlewares/permissions.ts",
        "server/trpc/trpc.ts",
        "server/modules/acceso/**/*.ts",
        "server/pos/socketServer.ts",
        "server/pos/socketSecurity.ts",
        "server/pos/authHttp.ts",
      ],
      exclude: ["**/*.test.ts", "**/*.spec.ts"],
    },
  },
});
