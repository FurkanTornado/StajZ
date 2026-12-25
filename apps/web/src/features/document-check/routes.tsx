import type { FeatureRoute } from "../../routing.js";
import { DocumentCheckPage } from "./DocumentCheckPage.js";

export const documentCheckRoutes: readonly FeatureRoute[] = [
  {
    path: "/basvurular/:applicationId/belgeler/:documentId",
    access: ["student"],
    fullBleed: true,
    render: (context) => (
      <DocumentCheckPage
        key={`${context.params.applicationId ?? ""}:${context.params.documentId ?? ""}`}
        {...context}
      />
    ),
  },
];
