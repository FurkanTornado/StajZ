import type { FeatureRoute } from "../../routing.js";
import { AdminDashboardPage } from "./AdminDashboardPage.js";
import { FaqCorrectionsPage } from "./FaqCorrectionsPage.js";
import { KnowledgeDetailPage } from "./KnowledgeDetailPage.js";
import { PublicCalendarPage } from "./PublicCalendarPage.js";
import { PublicKnowledgePage } from "./PublicKnowledgePage.js";

export const knowledgeRoutes: readonly FeatureRoute[] = [
  {
    path: "/bilgi-merkezi",
    access: "public",
    navLabel: "Bilgi merkezi",
    render: (context) => <PublicKnowledgePage context={context} />,
  },
  {
    path: "/bilgi-merkezi/:knowledgeDocId",
    access: "public",
    render: (context) => <KnowledgeDetailPage context={context} />,
  },
  {
    path: "/takvim",
    access: "public",
    navLabel: "Takvim",
    render: () => <PublicCalendarPage />,
  },
  {
    path: "/cevap-duzeltme",
    access: ["commission"],
    navLabel: "Cevap düzeltme",
    render: (context) => <FaqCorrectionsPage context={context} />,
  },
  {
    path: "/yonetim",
    access: ["admin"],
    navLabel: "Yönetim",
    render: (context) => <AdminDashboardPage context={context} />,
  },
];
