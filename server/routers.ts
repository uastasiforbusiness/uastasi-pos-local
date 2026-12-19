import { getMigrationHealth } from "./db/migrations/v2Migration";
import { getSharedDatabase, publicProcedure, router } from "./trpc/trpc";
import { collectSystemHealth } from "./trpc/health";
import {
  printJobsRouter,
  printerRoutesRouter,
  printersRouter,
} from "./trpc/routers/printers";
import { settingsRouter } from "./trpc/routers/settings";
import { businessRouter } from "./trpc/routers/business";
import { tablesRouter } from "./trpc/routers/tables";
import { employeesRouter } from "./trpc/routers/employees";
import { deliveryRouter } from "./trpc/routers/delivery";
import { paymentsRouter } from "./trpc/routers/payments";
import { securityRouter } from "./trpc/routers/security";
import { auditRouter } from "./trpc/routers/audit";
import { reportsRouter } from "./trpc/routers/reports";
import { networkRouter } from "./trpc/routers/network";
import { backupsRouter } from "./trpc/routers/backups";
import { catalogRouter } from "./trpc/routers/catalog";
import { posRouter } from "./trpc/routers/pos";
import { ordersRouter } from "./trpc/routers/orders";
import { salesRouter } from "./trpc/routers/sales";
import { cashRouter } from "./trpc/routers/cash";
import { kdsRouter } from "./trpc/routers/kds";

export const appRouter = router({
  system: router({
    health: publicProcedure.query(({ ctx }) => {
      const migration = getMigrationHealth();
      const health = collectSystemHealth(ctx.db ?? getSharedDatabase());
      return { ...health, ok: health.ok && !migration.diverged, migration };
    }),
  }),
  settings: settingsRouter,
  business: businessRouter,
  tables: tablesRouter,
  employees: employeesRouter,
  printers: printersRouter,
  printerRoutes: printerRoutesRouter,
  printJobs: printJobsRouter,
  delivery: deliveryRouter,
  payments: paymentsRouter,
  security: securityRouter,
  audit: auditRouter,
  reports: reportsRouter,
  network: networkRouter,
  backups: backupsRouter,
  catalog: catalogRouter,
  orders: ordersRouter,
  sales: salesRouter,
  cash: cashRouter,
  kds: kdsRouter,
  pos: posRouter,
});

export type AppRouter = typeof appRouter;
