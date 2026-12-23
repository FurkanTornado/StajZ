import type { FeatureRoute } from "../../routing.js";
import { ChatPage } from "./ChatPage.js";

export const chatRoutes: readonly FeatureRoute[] = [
  {
    path: "/asistan",
    access: ["student", "commission"],
    navLabel: "Asistan",
    render: (context) => <ChatPage context={context} />,
  },
];
