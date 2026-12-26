import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { canOpen } from "../../routing.js";
import { IdempotencyKeyStore } from "./api.js";
import { knowledgeRoutes } from "./routes.js";
import { officialDocuments, internshipPageUrl } from "./officialDocuments.js";

describe("knowledge web routes and UI constraints", () => {
  it("keeps the ten official internship documents on Balıkesir University domains", () => {
    expect(officialDocuments).toHaveLength(10);
    for (const url of [...officialDocuments.map((document) => document.url), internshipPageUrl]) {
      expect(new URL(url).hostname).toMatch(/(^|\.)balikesir\.edu\.tr$/);
    }
  });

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

  it("reuses the same idempotency key on retry for identical payloads and rotates after success or payload change", () => {
    const store = new IdempotencyKeyStore();
    let seq = 0;
    const nextKey = () => `key-${++seq}`;

    const first = store.getOrCreate("create-draft", "{\"a\":1}", nextKey);
    const retryAfterNetworkError = store.getOrCreate("create-draft", "{\"a\":1}", nextKey);
    expect(retryAfterNetworkError).toBe(first);

    const changedPayload = store.getOrCreate("create-draft", "{\"a\":2}", nextKey);
    expect(changedPayload).not.toBe(first);

    store.clear("create-draft");
    const afterSuccess = store.getOrCreate("create-draft", "{\"a\":2}", nextKey);
    expect(afterSuccess).not.toBe(changedPayload);

    const actA = store.getOrCreate("activate:p1", "{\"expectedVersion\":1}", nextKey);
    const actB = store.getOrCreate("activate:p2", "{\"expectedVersion\":1}", nextKey);
    expect(actA).not.toBe(actB);
    expect(store.getOrCreate("activate:p1", "{\"expectedVersion\":1}", nextKey)).toBe(actA);
  });
});
