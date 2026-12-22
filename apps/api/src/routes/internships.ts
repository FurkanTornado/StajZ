import type { createDatabase } from "@stajz/postgres";
import type { RouteModule } from "../http/route-context.js";

export function createInternshipRoutes(_database: ReturnType<typeof createDatabase>): RouteModule {
  return () => {};
}
