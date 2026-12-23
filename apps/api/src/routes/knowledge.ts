import type { createDatabase } from "@stajz/postgres";
import type { RouteModule } from "../http/route-context.js";
import { registerAdminRoutes } from "./knowledge/admin-routes.js";
import { registerFaqCorrectionRoutes } from "./knowledge/faq-correction-routes.js";
import { createKnowledgeServices } from "./knowledge/helpers.js";
import { registerPublicKnowledgeRoutes } from "./knowledge/public-knowledge-routes.js";
import type { DocumentStoragePort, MalwareScannerPort } from "@stajz/adapter-documents";

export function createKnowledgeRoutes(database: ReturnType<typeof createDatabase>, uploadDependencies?: { storage: DocumentStoragePort; scanner?: MalwareScannerPort }): RouteModule {
  const services = createKnowledgeServices(database);
  return (app, context) => {
    registerPublicKnowledgeRoutes(app, context, services);
    registerFaqCorrectionRoutes(app, context, services);
    registerAdminRoutes(app, context, services, database, uploadDependencies);
  };
}
