import type { FeatureRoute } from "../routing.js";
import { commissionRoutes } from "./commission/routes.js";
import { notificationRoutes } from "./notifications/routes.js";
import { chatRoutes } from "./chat/routes.js";
import { documentCheckRoutes } from "./document-check/routes.js";
import { internshipRoutes } from "./internships/routes.js";
import { knowledgeRoutes } from "./knowledge/routes.js";

export const featureRoutes: readonly FeatureRoute[] = [...commissionRoutes, ...notificationRoutes, ...internshipRoutes, ...documentCheckRoutes, ...knowledgeRoutes, ...chatRoutes];
