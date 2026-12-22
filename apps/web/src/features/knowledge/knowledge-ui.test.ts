import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { canOpen } from "../../routing.js";
import { knowledgeRoutes } from "./routes.js";

describe("knowledge web routes and UI constraints", () => {
  it("never defines root '/' and exposes concise role-appropriate nav labels", () => {
    expect(knowledgeRoutes.some((route) => route.path === "/")).toBe(false);

    const navLabelsFor = (roles: readonly ("student" | "commission" | "admin")[] | null) => {
      const user = roles === null ? null : {
        id: "u1",
        displayName: "Kullanıcı",
        roles: [...roles],
        assignedDepartmentIds: [],
        isSynthetic: true,
        capabilities: [],
      };
      return knowledgeRoutes
        .filter((route) => route.navLabel !== undefined && canOpen(route, user))
        .map((route) => route.navLabel);
    };

    expect(navLabelsFor(null)).toEqual(["Bilgi merkezi", "Takvim"]);
    expect(navLabelsFor(["student"])).toEqual(["Bilgi merkezi", "Takvim"]);
    expect(navLabelsFor(["commission"])).toEqual(["Bilgi merkezi", "Takvim", "Cevap düzeltme"]);
    expect(navLabelsFor(["admin"])).toEqual(["Bilgi merkezi", "Takvim", "Yönetim"]);
  });

  it("renders plain text only, uses theme tokens without hex colors, and avoids developer jargon or phase IDs in screens", async () => {
    const dir = new URL(".", import.meta.url);
    const files = (await readdir(dir)).filter((name) => name.endsWith(".tsx"));
    for (const file of files) {
      const source = await readFile(new URL(file, dir), "utf8");
      expect(source).not.toContain("dangerouslySetInnerHTML");
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(source).not.toMatch(/M01-W02|G07-P01|G08-P02/);
      expect(source).not.toMatch(/\b(403|404|409|415|422|500)\b/);
    }
  });
});
