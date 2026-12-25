import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockGroundedChatAdapter } from "@stajz/adapter-ai";
import {
  ChatService,
  UnavailableDocumentChecklistPort,
  type KnowledgeRetrievalPort,
  type PersonalToolsDataPort,
  type RetrievedKnowledgeChunk,
} from "@stajz/ai-chat";
import type { TaskProfile } from "@stajz/ai-core";
import type { AuthenticatedSession } from "@stajz/identity";

const INSTITUTION_ID = "00000000-0000-4000-8000-000000000601";
const DEPT_A = "00000000-0000-4000-8000-000000000611";
const TERM_ID = "00000000-0000-4000-8000-000000000701";

const STUDENT_SESSION: AuthenticatedSession = {
  id: "session-student-a",
  csrfToken: "a".repeat(43),
  expiresAt: new Date("2026-12-31T00:00:00Z"),
  actor: {
    userId: "user-student-a",
    roles: ["student"],
    assignedDepartmentIds: [],
  },
  user: {
    id: "user-student-a",
    displayName: "Sentetik Öğrenci",
    roles: ["student"],
    assignedDepartmentIds: [],
    departmentId: DEPT_A,
    isSynthetic: true,
    capabilities: ["student.home"],
  },
};

const THREAD_SCOPE = {
  institutionId: INSTITUTION_ID,
  departmentId: DEPT_A,
  termId: TERM_ID,
};

const NOW = new Date("2026-10-01T12:00:00.000Z");

const KN1_CHUNK: RetrievedKnowledgeChunk = {
  chunkId: "00000000-0000-4000-8000-000000000821",
  knowledgeVersionId: "00000000-0000-4000-8000-000000000811",
  title: "Kurgusal Staj Yönergesi",
  version: 2,
  pageOrSectionRef: "Bölüm 3",
  contentText: "Zorunlu yaz stajı 20 iş günüdür.",
  score: 0.95,
};

const RETRIEVAL_PORT: KnowledgeRetrievalPort = {
  async retrieve() {
    return [KN1_CHUNK];
  },
};

const PERSONAL_TOOLS: PersonalToolsDataPort = {
  async getMyApplicationStatus() {
    return {
      found: true,
      applications: [
        {
          applicationId: "00000000-0000-4000-8000-000000000901",
          status: "DUZELTME_ISTENDI",
          internshipType: "zorunlu_yaz",
          companyName: "Örnek Yazılım",
          plannedStartDate: "2026-08-17",
          plannedEndDate: "2026-09-11",
          submittedAt: null,
          updatedAt: "2026-10-01T09:00:00Z",
          latestPublicReason: "Telefon eksik",
        },
      ],
      missingProfileFields: [],
    };
  },
  async getMyDeadlineSummary() {
    return {
      hasPublishedDeadline: false,
      events: [],
      unpublishedNotice: "Takvim tarihi henüz açıklanmadı.",
    };
  },
  documentChecklist: new UnavailableDocumentChecklistPort(),
};

function makeProfile(timeoutMs: number): TaskProfile {
  return {
    id: "chat-grounded-v1",
    version: "1",
    taskType: "chat",
    providerId: "stajz-mock",
    modelId: "stajz-mock-grounded-v1",
    endpointProfileId: "mock-local",
    dataClass: "internal",
    requiredCapability: "chat",
    timeoutMs,
    allowExternalProcessing: false,
  };
}

describe("ChatService timeout, abort, and retry behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops provider retries after timeout in grounded reply turn", async () => {
    let attempts = 0;
    let lastSignal: AbortSignal | undefined;
    const chatPort = new MockGroundedChatAdapter({
      maxRetries: 2,
      baseBackoffMs: 10,
      onAttempt(_req, _profile, _idx, signal) {
        attempts += 1;
        lastSignal = signal;
        return { kind: "delay", delayMs: 5_000, then: "unavailable" };
      },
    });
    const service = new ChatService({
      retrievalPort: RETRIEVAL_PORT,
      chatPort,
      taskProfile: makeProfile(100),
    });

    const pending = service.generateReply({
      session: STUDENT_SESSION,
      threadScope: THREAD_SCOPE,
      question: "Yaz stajı kaç iş günü?",
      now: NOW,
    });

    await vi.advanceTimersByTimeAsync(100);
    const outcome = await pending;
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.error.code).toBe("AI_TIMEOUT");
      expect(outcome.aiExecution).toBeNull();
    }
    expect(attempts).toBe(1);
    expect(lastSignal?.aborted).toBe(true);

    // Ensure no further retry attempts fire after timeout
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toBe(1);
  });

  it("stops provider retries after timeout in personal tool turn", async () => {
    let attempts = 0;
    let lastSignal: AbortSignal | undefined;
    const chatPort = new MockGroundedChatAdapter({
      maxRetries: 2,
      baseBackoffMs: 10,
      onAttempt(_req, _profile, _idx, signal) {
        attempts += 1;
        lastSignal = signal;
        return { kind: "delay", delayMs: 5_000, then: "unavailable" };
      },
    });
    const service = new ChatService({
      retrievalPort: RETRIEVAL_PORT,
      chatPort,
      personalTools: PERSONAL_TOOLS,
      taskProfile: makeProfile(100),
    });

    const pending = service.generateReply({
      session: STUDENT_SESSION,
      threadScope: THREAD_SCOPE,
      question: "Başvurum ne durumda?",
      now: NOW,
    });

    await vi.advanceTimersByTimeAsync(100);
    const outcome = await pending;
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.error.code).toBe("AI_TIMEOUT");
      expect(outcome.aiExecution).toBeNull();
    }
    expect(attempts).toBe(1);
    expect(lastSignal?.aborted).toBe(true);

    // Ensure no further retry attempts fire after timeout
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toBe(1);
  });

  it("stops provider retries after user abort in grounded reply turn", async () => {
    let attempts = 0;
    let lastSignal: AbortSignal | undefined;
    const chatPort = new MockGroundedChatAdapter({
      maxRetries: 2,
      baseBackoffMs: 10,
      onAttempt(_req, _profile, _idx, signal) {
        attempts += 1;
        lastSignal = signal;
        return { kind: "delay", delayMs: 5_000, then: "unavailable" };
      },
    });
    const service = new ChatService({
      retrievalPort: RETRIEVAL_PORT,
      chatPort,
      taskProfile: makeProfile(5_000),
    });

    const userController = new AbortController();
    const pending = service.generateReply({
      session: STUDENT_SESSION,
      threadScope: THREAD_SCOPE,
      question: "Yaz stajı kaç iş günü?",
      now: NOW,
      signal: userController.signal,
    });

    await vi.advanceTimersByTimeAsync(0);
    userController.abort();
    const outcome = await pending;
    expect(outcome).toEqual({ kind: "aborted" });
    expect(attempts).toBe(1);
    expect(lastSignal?.aborted).toBe(true);

    // Ensure no further retry attempts fire after abort
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toBe(1);
  });

  it("stops provider retries after user abort in personal tool turn", async () => {
    let attempts = 0;
    let lastSignal: AbortSignal | undefined;
    const chatPort = new MockGroundedChatAdapter({
      maxRetries: 2,
      baseBackoffMs: 10,
      onAttempt(_req, _profile, _idx, signal) {
        attempts += 1;
        lastSignal = signal;
        return { kind: "delay", delayMs: 5_000, then: "unavailable" };
      },
    });
    const service = new ChatService({
      retrievalPort: RETRIEVAL_PORT,
      chatPort,
      personalTools: PERSONAL_TOOLS,
      taskProfile: makeProfile(5_000),
    });

    const userController = new AbortController();
    const pending = service.generateReply({
      session: STUDENT_SESSION,
      threadScope: THREAD_SCOPE,
      question: "Başvurum ne durumda?",
      now: NOW,
      signal: userController.signal,
    });

    await vi.advanceTimersByTimeAsync(0);
    userController.abort();
    const outcome = await pending;
    expect(outcome).toEqual({ kind: "aborted" });
    expect(attempts).toBe(1);
    expect(lastSignal?.aborted).toBe(true);

    // Ensure no further retry attempts fire after abort
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toBe(1);
  });

  it("still retries after a transient retryable provider error", async () => {
    let attempts = 0;
    const chatPort = new MockGroundedChatAdapter({
      maxRetries: 2,
      baseBackoffMs: 10,
      onAttempt(_req, _profile, attemptIndex) {
        attempts += 1;
        if (attemptIndex === 0) {
          return { kind: "error", code: "unavailable", retryable: true };
        }
        return { kind: "default" };
      },
    });
    const service = new ChatService({
      retrievalPort: RETRIEVAL_PORT,
      chatPort,
      taskProfile: makeProfile(1_000),
    });

    const pending = service.generateReply({
      session: STUDENT_SESSION,
      threadScope: THREAD_SCOPE,
      question: "Yaz stajı kaç iş günü?",
      now: NOW,
    });

    await vi.advanceTimersByTimeAsync(100);
    const outcome = await pending;
    expect(outcome.kind).toBe("reply");
    if (outcome.kind === "reply") {
      expect(outcome.reply.uncertaintyFlag).toBe(false);
      expect(outcome.reply.citations).toHaveLength(1);
    }
    expect(attempts).toBe(2);
  });
});
