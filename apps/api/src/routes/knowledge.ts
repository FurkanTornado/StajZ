import type { createDatabase } from "@stajz/postgres";
import type { RouteModule } from "../http/route-context.js";

export function createKnowledgeRoutes(_database: ReturnType<typeof createDatabase>): RouteModule {
  return () => {};
}
