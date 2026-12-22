import { describe, expect, it } from "vitest";
import type { SessionUser } from "@stajz/contracts";
import { findRoute, matchPath } from "./routing.js";
import type { FeatureRoute } from "./routing.js";

const student: SessionUser = { id: "u1", displayName: "Öğrenci", roles: ["student"], assignedDepartmentIds: [], isSynthetic: true, capabilities: [] };
const routes: FeatureRoute[] = [
  { path: "/bilgi", access: "public", render: () => null },
  { path: "/yonetim", access: ["admin"], render: () => null },
  { path: "/basvurular/:applicationId", access: ["student"], render: () => null },
];

describe("routing", () => {
  it("reads path parameters and rejects other shapes", () => {
    expect(matchPath("/basvurular/:applicationId", "/basvurular/a%201")).toEqual({ applicationId: "a 1" });
    expect(matchPath("/basvurular/:applicationId", "/basvurular")).toBeNull();
    expect(matchPath("/basvurular/:applicationId", "/basvurular/%E0%A4%A")).toBeNull();
  });

  it("opens public pages without a session and hides pages of other roles", () => {
    expect(findRoute(routes, "/bilgi", null)?.route.path).toBe("/bilgi");
    expect(findRoute(routes, "/basvurular/1", null)).toBeNull();
    expect(findRoute(routes, "/yonetim", student)).toBeNull();
    expect(findRoute(routes, "/basvurular/1", student)?.params).toEqual({ applicationId: "1" });
  });
});
