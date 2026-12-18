import { publicProcedure, router } from "./trpc/trpc";
import {
  printJobsRouter,
  printerRoutesRouter,
  printersRouter,
} from "./trpc/routers/printers";

export const appRouter = router({
  system: router({
    health: publicProcedure.query(() => ({ ok: true })),
  }),
  printers: printersRouter,
  printerRoutes: printerRoutesRouter,
  printJobs: printJobsRouter,
});

export type AppRouter = typeof appRouter;
