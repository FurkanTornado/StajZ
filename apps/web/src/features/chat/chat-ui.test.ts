import { readFile } from "node:fs/promises";
import type { SessionUser } from "@stajz/contracts";
import { describe, expect, it } from "vitest";
import { findRoute } from "../../routing.js";
import { ChatTurnKeyTracker, extractSseFrames } from "./api.js";
import { describeChatError, describeUncertainty, formatToolStatusLabel, isMockExecution } from "./labels.js";
import { chatRoutes } from "./routes.js";

const studentUser: SessionUser = {
  id: "u-student",
  displayName: "Öğrenci A",
  roles: ["student"],
  assignedDepartmentIds: [],
  departmentId: "dept-a",
  isSynthetic: true,
  capabilities: ["student.home"],
};

const commissionUser: SessionUser = {
  id: "u-commission",
  displayName: "Komisyon A",
  roles: ["commission"],
  assignedDepartmentIds: ["dept-a"],
  isSynthetic: true,
  capabilities: ["commission.home"],
};

const adminUser: SessionUser = {
  id: "u-admin",
  displayName: "Yönetici",
  roles: ["admin"],
  assignedDepartmentIds: [],
  isSynthetic: true,
  capabilities: ["admin.home"],
};

describe("chat UI contracts, SSE parsing, retry keys, and safety", () => {
  it("opens /asistan for student and commission, hides from admin and anonymous", () => {
    expect(findRoute(chatRoutes, "/asistan", studentUser)?.route.path).toBe("/asistan");
    expect(findRoute(chatRoutes, "/asistan", commissionUser)?.route.path).toBe("/asistan");
    expect(findRoute(chatRoutes, "/asistan", adminUser)).toBeNull();
    expect(findRoute(chatRoutes, "/asistan", null)).toBeNull();
  });

  it("reuses the same Idempotency-Key for retries of the same question and changes on edit", () => {
    const tracker = new ChatTurnKeyTracker();
    let seq = 0;
    const gen = () => `key-${++seq}`;

    const k1 = tracker.getOrCreateKey("t1", "Yaz stajı kaç iş günü?", gen);
    const k2 = tracker.getOrCreateKey("t1", "  Yaz stajı kaç iş günü?  ", gen);
    expect(k2).toBe(k1);

    const k3 = tracker.getOrCreateKey("t1", "Belgeleri nereye vereceğim?", gen);
    expect(k3).not.toBe(k1);

    tracker.clear();
    const k4 = tracker.getOrCreateKey("t1", "Belgeleri nereye vereceğim?", gen);
    expect(k4).not.toBe(k3);
  });

  it("parses chunked SSE frames incrementally including citations and tool_status", () => {
    const part1 =
      'event: meta\ndata: {"messageId":"m1","threadId":"t1","aiExecution":{"mode":"mock","isMock":true,"providerId":"stajz-mock","modelId":"m","modelVersion":"1","taskProfileId":"p","taskProfileVersion":"1"}}\n\nevent: delta\ndata: {"text":"20 ';
    const first = extractSseFrames(part1);
    expect(first.frames).toHaveLength(1);
    expect(first.frames[0]?.event).toBe("meta");

    const part2 =
      'iş günü"}\n\nevent: citation\ndata: {"knowledgeVersionId":"v1","title":"Yönerge","version":2,"pageOrSectionRef":"Bölüm 3"}\n\n';
    const second = extractSseFrames(first.remainder + part2);
    expect(second.frames.map((f) => f.event)).toEqual(["delta", "citation"]);
    expect(second.remainder).toBe("");
  });

  it("distinguishes no_source, conflict, out_of_scope, AI_DISABLED, technical error, and mock labels", () => {
    expect(describeUncertainty("no_source").badge).toBe("Kaynak yok");
    expect(describeUncertainty("conflicting_sources").badge).toBe("Kaynak çelişkisi");
    expect(describeUncertainty("out_of_scope").badge).toBe("Kapsam dışı");
    expect(describeUncertainty("personal_tools_unavailable").badge).toBe("Kişisel bilgi kullanılamıyor");

    const disabled = describeChatError({ code: "AI_DISABLED", message: "Kapalı", retryable: false });
    expect(disabled.kind).toBe("ai_disabled");
    expect(disabled.title).toBe("Yapay zekâ kapalı");
    expect(disabled.canRetry).toBe(false);

    const tech = describeChatError({ code: "AI_TIMEOUT", message: "Zaman aşımı", retryable: true });
    expect(tech.kind).toBe("technical_error");
    expect(tech.canRetry).toBe(true);

    expect(
      isMockExecution({
        mode: "mock",
        isMock: true,
        providerId: "stajz-mock",
        modelId: "m",
        modelVersion: "1",
        taskProfileId: "p",
        taskProfileVersion: "1",
      }),
    ).toBe(true);

    expect(
      formatToolStatusLabel({
        toolName: "getMyDocumentChecklist",
        status: "unavailable",
        reasonCode: "unavailable",
      }).label,
    ).toContain("şu an kullanılamıyor");
  });

  it("never renders raw HTML or hardcodes hex colors in ChatPage", async () => {
    const source = await readFile(new URL("./ChatPage.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("dangerouslySetInnerHTML");
    expect(source).not.toContain("innerHTML");
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
