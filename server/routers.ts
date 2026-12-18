import { getMigrationHealth } from "./db/migrations/v2Migration";
import { publicProcedure, router } from "./trpc/trpc";
import {
  printJobsRouter,
  printerRoutesRouter,
  printersRouter,
} from "./trpc/routers/printers";

export const appRouter = router({
  system: router({
    health: publicProcedure.query(() => {
      const migration = getMigrationHealth();
      return { ok: !migration.diverged, migration };
    }),
  }),
  printers: printersRouter,
  printerRoutes: printerRoutesRouter,
  printJobs: printJobsRouter,
});

export type AppRouter = typeof appRouter;
