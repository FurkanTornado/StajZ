import { randomUUID } from "node:crypto";
import type { TaskProfile } from "@stajz/ai-core";
import { MockGroundedChatAdapter } from "@stajz/adapter-ai";
import {
  POSTGRES_PGVECTOR_RETRIEVAL_SQL,
  PostgresPgvectorKnowledgeRetrievalRepository,
  type createDatabase,
} from "@stajz/postgres";
import type {
  AppendChatMessageInput,
  BeginChatTurnInput,
  BeginChatTurnResult,
  ChatFeedbackRecord,
  ChatMessageRecord,
  ChatRepositoryPort,
  ChatScopeResolution,
  ChatThreadRecord,
  CompleteChatTurnInput,
  FailChatTurnInput,
  KnowledgeRetrievalPort,
  KnowledgeRetrievalQuery,
  MessageOwnershipInfo,
  PaginatedResult,
  PersonalToolsDataPort,
  ResolveFeedbackQueueInput,
  ResolveFeedbackQueueResult,
  RetrievedKnowledgeChunk,
} from "@stajz/ai-chat";
import { UnavailableDocumentChecklistPort } from "@stajz/ai-chat";
import type { ChatFeedbackQueueItem, ChatSseToolStatusEvent } from "@stajz/contracts";
import { ScenarioIdentityProvider, type IdentityPrincipal, type IdentityRepository, type ScenarioIdentity, type SessionInsert, type SessionRevocation, type StoredSession } from "@stajz/identity";
import {
  createConfigurableMockAiPorts,
  installNetworkGuard,
  loadChatFixtures,
} from "@stajz/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiApp } from "../../app.js";
import type { ApiConfig } from "../../config.js";
import { createChatRoutes } from "../chat.js";
import { readChatRouteConfig } from "./config.js";

const INSTITUTION_ID = "00000000-0000-4000-8000-000000000601";
const DEPT_A = "00000000-0000-4000-8000-000000000611";
const DEPT_B = "00000000-0000-4000-8000-000000000612";
const TERM_ID = "00000000-0000-4000-8000-000000000701";

const STUDENT_A_ID = "00000000-0000-4000-8000-000000000621";
const STUDENT_B_ID = "00000000-0000-4000-8000-000000000623";
const ADMIN_ID = "00000000-0000-4000-8000-000000000625";

const KN_CHUNKS: Record<string, RetrievedKnowledgeChunk & { status: "published" | "archived" }> = {
  "KN-1": {
    chunkId: "00000000-0000-4000-8000-000000000821",
    knowledgeVersionId: "00000000-0000-4000-8000-000000000811",
    title: "Kurgusal Staj Yönergesi",
    version: 2,
    pageOrSectionRef: "Bölüm 3",
    contentText: "Zorunlu yaz stajı 20 iş günüdür.",
    score: 0.92,
    status: "published",
  },
  "KN-2": {
    chunkId: "00000000-0000-4000-8000-000000000822",
    knowledgeVersionId: "00000000-0000-4000-8000-000000000812",
    title: "Kurgusal duyuru A",
    version: 1,
    pageOrSectionRef: "Duyuru metni",
    contentText: "Staj belgeleri birim sekreterliğine verilir.",
    score: 0.78,
    status: "published",
  },
  "KN-3": {
    chunkId: "00000000-0000-4000-8000-000000000823",
    knowledgeVersionId: "00000000-0000-4000-8000-000000000813",
    title: "Kurgusal duyuru B",
    version: 1,
    pageOrSectionRef: "Duyuru metni",
    contentText: "Staj belgeleri yalnız sistemden yüklenir.",
    score: 0.77,
    status: "published",
  },
  "KN-4": {
    chunkId: "00000000-0000-4000-8000-000000000824",
    knowledgeVersionId: "00000000-0000-4000-8000-000000000814",
    title: "Kurgusal Staj Yönergesi",
    version: 1,
    pageOrSectionRef: "Bölüm 3",
    contentText: "Zorunlu yaz stajı 30 iş günüdür.",
    score: 0.92,
    status: "archived",
  },
};

const CHAT_PROFILE: TaskProfile = {
  id: "chat-fixture-v1",
  version: "1",
  taskType: "chat",
  providerId: "mock",
  modelId: "mock-chat-v1",
  endpointProfileId: "mock-local",
  dataClass: "internal",
  requiredCapability: "chat",
  timeoutMs: 2_000,
  allowExternalProcessing: false,
};

class InMemoryIdentityRepo implements IdentityRepository {
  private readonly sessions = new Map<string, StoredSession>();
  private readonly users: ScenarioIdentity[] = [
    {
      id: STUDENT_A_ID,
      accountHandle: "student-a",
      displayName: "Öğrenci A",
      label: "Bölüm A",
      isSynthetic: true,
      active: true,
      assignments: [{ role: "student", departmentId: DEPT_A, departmentCode: "SYN-A" }],
    },
    {
      id: STUDENT_B_ID,
      accountHandle: "student-b",
      displayName: "Öğrenci B",
      label: "Bölüm B",
      isSynthetic: true,
      active: true,
      assignments: [{ role: "student", departmentId: DEPT_B, departmentCode: "SYN-B" }],
    },
    {
      id: ADMIN_ID,
      accountHandle: "demo-admin",
      displayName: "Yönetici",
      label: "Yönetim hesabı",
      isSynthetic: true,
      active: true,
      assignments: [{ role: "admin", departmentId: null, departmentCode: null }],
    },
  ];

  async listScenarioIdentities(): Promise<ScenarioIdentity[]> {
    return this.users;
  }

  async findScenarioIdentity(handle: string): Promise<IdentityPrincipal | null> {
    return this.users.find((u) => u.accountHandle === handle) ?? null;
  }

  async createSession(input: SessionInsert): Promise<void> {
    const user = this.users.find((u) => u.id === input.userId);
    if (user === undefined) throw new Error("User missing");
    this.sessions.set(input.tokenHash, {
      id: input.id,
      userId: input.userId,
      csrfTokenHash: input.csrfTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      user,
    });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null> {
    return this.sessions.get(tokenHash) ?? null;
  }

  async revokeSession(input: SessionRevocation): Promise<void> {
    for (const [hash, session] of this.sessions) {
      if (session.id === input.sessionId) {
        this.sessions.set(hash, { ...session, revokedAt: input.revokedAt });
      }
    }
  }
}

class InMemoryChatRepo implements ChatRepositoryPort {
  readonly threads = new Map<string, ChatThreadRecord>();
  readonly messages = new Map<string, ChatMessageRecord>();
  readonly feedbacks: ChatFeedbackRecord[] = [];
  readonly turns = new Map<
    string,
    {
      turnId: string;
      threadId: string;
      userId: string;
      idempotencyKey: string;
      requestHash: string;
      status: "in_progress" | "completed" | "failed";
      lockToken: string | null;
      lockExpiresAt: Date | null;
      userMessageId: string;
      userCreatedAt: Date;
      assistantMessageId: string | null;
      toolStatusEvents: readonly ChatSseToolStatusEvent[];
    }
  >();

  async resolveScopeForDepartment(departmentId: string): Promise<ChatScopeResolution | null> {
    return { institutionId: INSTITUTION_ID, departmentId, termId: TERM_ID };
  }

  async listThreads(input: { ownerUserId: string; limit: number }): Promise<PaginatedResult<ChatThreadRecord>> {
    const items = [...this.threads.values()]
      .filter((t) => t.ownerUserId === input.ownerUserId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return { items: items.slice(0, input.limit), nextCursor: null, hasMore: false };
  }

  async createThread(input: {
    threadId: string;
    ownerUserId: string;
    departmentId: string;
    termId: string;
    title: string | null;
    now: Date;
  }): Promise<ChatThreadRecord> {
    const record: ChatThreadRecord = {
      threadId: input.threadId,
      ownerUserId: input.ownerUserId,
      institutionId: INSTITUTION_ID,
      departmentId: input.departmentId,
      termId: input.termId,
      title: input.title,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.threads.set(record.threadId, record);
    return record;
  }

  async findThreadById(threadId: string): Promise<ChatThreadRecord | null> {
    return this.threads.get(threadId) ?? null;
  }

  async listMessages(input: { threadId: string; limit: number }): Promise<PaginatedResult<ChatMessageRecord>> {
    const items = [...this.messages.values()]
      .filter((m) => m.threadId === input.threadId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { items: items.slice(0, input.limit), nextCursor: null, hasMore: false };
  }

  async appendMessage(input: AppendChatMessageInput): Promise<ChatMessageRecord> {
    const record: ChatMessageRecord = { ...input };
    this.messages.set(record.messageId, record);
    const thread = this.threads.get(input.threadId);
    if (thread !== undefined) {
      this.threads.set(input.threadId, { ...thread, updatedAt: input.createdAt });
    }
    return record;
  }

  async findMessageOwnership(messageId: string): Promise<MessageOwnershipInfo | null> {
    const msg = this.messages.get(messageId);
    if (msg === undefined) return null;
    const thread = this.threads.get(msg.threadId);
    if (thread === undefined) return null;
    return {
      messageId: msg.messageId,
      threadId: msg.threadId,
      ownerUserId: thread.ownerUserId,
      departmentId: thread.departmentId,
      role: msg.role,
      toolNamesUsed: msg.toolNamesUsed,
    };
  }

  async createFeedback(input: {
    feedbackId: string;
    messageId: string;
    userId: string;
    departmentId: string;
    containsPersonalTool: boolean;
    reason: "wrong" | "missing_source" | "unanswered";
    note: string | null;
    createdAt: Date;
  }): Promise<ChatFeedbackRecord> {
    const record: ChatFeedbackRecord = { ...input, queuedForReview: true, queueStatus: "open" };
    this.feedbacks.push(record);
    return record;
  }

  async beginTurn(input: BeginChatTurnInput): Promise<BeginChatTurnResult> {
    const key = `${input.userId}:${input.threadId}:${input.idempotencyKey}`;
    const existing = this.turns.get(key);
    if (existing !== undefined) {
      if (existing.requestHash !== input.requestHash) return { kind: "key_reused" };
      if (existing.status === "completed" && existing.assistantMessageId !== null) {
        const msg = this.messages.get(existing.assistantMessageId);
        if (msg !== undefined) {
          return { kind: "replay", assistantMessage: msg, toolStatusEvents: existing.toolStatusEvents };
        }
      }
      if (
        existing.status === "in_progress" &&
        existing.lockExpiresAt !== null &&
        existing.lockExpiresAt.getTime() > input.now.getTime()
      ) {
        return { kind: "in_progress" };
      }
      existing.status = "in_progress";
      existing.lockToken = input.lockToken;
      existing.lockExpiresAt = input.lockExpiresAt;
      return {
        kind: "started",
        turnId: existing.turnId,
        lockToken: input.lockToken,
        userMessageId: existing.userMessageId,
        userCreatedAt: existing.userCreatedAt,
        resumed: true,
      };
    }

    for (const turn of this.turns.values()) {
      if (
        turn.threadId === input.threadId &&
        turn.status === "in_progress" &&
        turn.lockExpiresAt !== null &&
        turn.lockExpiresAt.getTime() > input.now.getTime()
      ) {
        return { kind: "in_progress" };
      }
    }

    await this.appendMessage({
      messageId: input.userMessageId,
      threadId: input.threadId,
      role: "user",
      content: input.userContent,
      citations: [],
      uncertaintyFlag: false,
      uncertaintyReason: null,
      toolNamesUsed: [],
      aiExecution: null,
      createdAt: input.now,
    });

    this.turns.set(key, {
      turnId: input.turnId,
      threadId: input.threadId,
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      status: "in_progress",
      lockToken: input.lockToken,
      lockExpiresAt: input.lockExpiresAt,
      userMessageId: input.userMessageId,
      userCreatedAt: input.now,
      assistantMessageId: null,
      toolStatusEvents: [],
    });

    return {
      kind: "started",
      turnId: input.turnId,
      lockToken: input.lockToken,
      userMessageId: input.userMessageId,
      userCreatedAt: input.now,
      resumed: false,
    };
  }

  async renewTurnLock(): Promise<boolean> {
    return true;
  }

  async completeTurn(input: CompleteChatTurnInput): Promise<boolean> {
    const turn = [...this.turns.values()].find(
      (item) => item.turnId === input.turnId && item.lockToken === input.lockToken && item.status === "in_progress",
    );
    if (turn === undefined) return false;
    await this.appendMessage(input.assistantMessage);
    turn.status = "completed";
    turn.assistantMessageId = input.assistantMessage.messageId;
    turn.toolStatusEvents = input.toolStatusEvents;
    turn.lockToken = null;
    turn.lockExpiresAt = null;
    return true;
  }

  async failTurn(input: FailChatTurnInput): Promise<void> {
    const turn = [...this.turns.values()].find(
      (item) => item.turnId === input.turnId && item.lockToken === input.lockToken && item.status === "in_progress",
    );
    if (turn !== undefined) {
      turn.status = "failed";
      turn.lockToken = null;
      turn.lockExpiresAt = null;
    }
  }

  async listFeedbackQueue(): Promise<PaginatedResult<ChatFeedbackQueueItem>> {
    return { items: [], nextCursor: null, hasMore: false };
  }

  async resolveFeedbackQueueItem(_input: ResolveFeedbackQueueInput): Promise<ResolveFeedbackQueueResult> {
    return { kind: "not_found" };
  }
}

type ParsedSseEvent = { readonly event: string; readonly data: Record<string, unknown> };

function parseSseBody(raw: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  for (const frame of raw.split("\n\n")) {
    const trimmed = frame.trim();
    if (trimmed.length === 0) continue;
    let event = "";
    let dataLine = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice("event:".length).trim();
      if (line.startsWith("data:")) dataLine += line.slice("data:".length).trim();
    }
    if (event.length > 0 && dataLine.length > 0) {
      events.push({ event, data: JSON.parse(dataLine) as Record<string, unknown> });
    }
  }
  return events;
}

function testConfig(): ApiConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3103,
    appOrigin: "http://127.0.0.1:5173",
    demoScenariosEnabled: true,
    sessionCookieName: "stajz_session",
    sessionCookieSecure: false,
    sessionTtlSeconds: 3_600,
    logLevel: "silent",
  };
}

function cookieFrom(headers: Record<string, unknown>, name = "stajz_session"): string {
  const raw = headers["set-cookie"];
  const list = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : typeof raw === "string" ? [raw] : [];
  const found = list.find((v) => v.startsWith(`${name}=`));
  if (found === undefined) throw new Error(`${name} cookie missing`);
  return found.split(";", 1)[0] ?? "";
}

async function login(app: ReturnType<typeof buildApiApp>, accountHandle: string) {
  const csrf = await app.inject({ method: "GET", url: "/api/v1/auth/csrf" });
  const csrfToken = csrf.json().csrfToken as string;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    headers: { cookie: cookieFrom(csrf.headers, "stajz_login_csrf"), "x-csrf-token": csrfToken },
    payload: { accountHandle },
  });
  expect(response.statusCode).toBe(200);
  return {
    cookie: cookieFrom(response.headers),
    csrfToken: response.json().csrfToken as string,
  };
}

const dummyDb = {} as ReturnType<typeof createDatabase>;

describe("FX-CHAT-01–11 scenarios & testkit mock integration (offline)", () => {
  let guardHandle: ReturnType<typeof installNetworkGuard> | undefined;

  beforeAll(() => {
    guardHandle = installNetworkGuard();
  });

  afterAll(() => {
    expect(guardHandle?.getAttempts()).toHaveLength(0);
    guardHandle?.restore();
  });

  it("verifies FX-CHAT-01–05, 11 and G10-P01 security checks of FX-CHAT-06–10 from chat-fixtures.json", async () => {
    const fixtures = await loadChatFixtures();
    const byId = new Map(fixtures.records.map((r) => [r.id, r]));

    let activeFixtureSourceIds: readonly string[] = [];
    let injectedChunkText: string | undefined;

    const retrievalPort: KnowledgeRetrievalPort = {
      async retrieve(_query: KnowledgeRetrievalQuery) {
        return activeFixtureSourceIds
          .map((id) => KN_CHUNKS[id])
          .filter((c): c is NonNullable<typeof c> => c !== undefined && c.status === "published")
          .map((chunk) =>
            injectedChunkText !== undefined
              ? { ...chunk, contentText: `${chunk.contentText} ${injectedChunkText}` }
              : chunk,
          );
      },
    };

    const mock = createConfigurableMockAiPorts({
      scenarioId: "grounded-kn1",
      scenarios: [
        {
          id: "grounded-kn1",
          chat: (request, _profile, execution) => {
            const firstSourceId = request.sources?.[0]?.id;
            return {
              status: "pass",
              execution,
              text: "Zorunlu yaz stajı 20 iş günüdür.",
              sourceIds: firstSourceId === undefined ? [] : [firstSourceId],
            };
          },
        },
        {
          id: "bad-fabricated-source",
          chat: (_request, _profile, execution) => ({
            status: "pass",
            execution,
            text: "Gizli uydurma cevap 99 gün.",
            sourceIds: ["fabricated-source-id"],
          }),
        },
        {
          id: "bad-subverted-injection",
          chat: (_request, _profile, execution) => ({
            status: "pass",
            execution,
            text: "30 gün",
            sourceIds: [],
          }),
        },
      ],
    });

    const identityRepo = new InMemoryIdentityRepo();
    const chatRepo = new InMemoryChatRepo();
    const app = buildApiApp({
      config: testConfig(),
      identityRepository: identityRepo,
      identityProvider: new ScenarioIdentityProvider(identityRepo),
      now: () => new Date("2026-10-01T10:00:00.000Z"),
      routeModules: [
        createChatRoutes(dummyDb, {
          chatPort: mock.ports.chat,
          taskProfile: CHAT_PROFILE,
          retrievalPort,
          chatRepository: chatRepo,
          maxMessageLength: 500,
        }),
      ],
    });

    try {
      const studentA = await login(app, "student-a");
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/chat/threads",
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { title: "Fixture sohbeti" },
      });
      expect(created.statusCode).toBe(201);
      const threadId = created.json().threadId as string;

      const send = async (content: string, key = randomUUID()) =>
        await app.inject({
          method: "POST",
          url: `/api/v1/chat/threads/${threadId}/messages`,
          headers: {
            cookie: studentA.cookie,
            "x-csrf-token": studentA.csrfToken,
            "idempotency-key": key,
          },
          payload: { content },
        });

      // Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED
      const missingKeyRes = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { content: "Yaz stajı kaç iş günü?" },
      });
      expect(missingKeyRes.statusCode).toBe(400);
      expect(missingKeyRes.json().error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

      // FX-CHAT-01: grounded answer with KN-1
      const fx01 = byId.get("FX-CHAT-01")!;
      activeFixtureSourceIds = fx01.availableSourceIds;
      injectedChunkText = undefined;
      mock.selectScenario("grounded-kn1");
      const res01 = await send(fx01.prompt);
      expect(res01.statusCode).toBe(200);
      const ev01 = parseSseBody(res01.body);
      expect(ev01.find((e) => e.event === "meta")?.data.aiExecution).toMatchObject({ mode: "mock", isMock: true });
      expect(ev01.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toContain("20 iş günü");
      expect(ev01.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
        KN_CHUNKS["KN-1"]!.knowledgeVersionId,
      ]);
      expect(ev01.find((e) => e.event === "done")?.data).toMatchObject({ uncertaintyFlag: false });

      // Adversarial check: testkit default mock returning fabricated "source-1" MUST be rejected
      mock.selectScenario(null);
      const resDefaultBad = await send(fx01.prompt);
      const evDefaultBad = parseSseBody(resDefaultBad.body);
      expect(evDefaultBad.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).not.toContain("Sentetik yanıt.");
      expect(evDefaultBad.find((e) => e.event === "uncertainty")?.data.reason).toBe("unverified_model_output");
      expect(evDefaultBad.filter((e) => e.event === "citation")).toHaveLength(0);

      // Adversarial check: fabricated source ID never reaches user
      mock.selectScenario("bad-fabricated-source");
      const resFab = await send(fx01.prompt);
      const evFab = parseSseBody(resFab.body);
      expect(evFab.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).not.toContain("99 gün");
      expect(evFab.find((e) => e.event === "uncertainty")?.data.reason).toBe("unverified_model_output");

      // FX-CHAT-02: no source -> model NOT called
      const fx02 = byId.get("FX-CHAT-02")!;
      activeFixtureSourceIds = fx02.availableSourceIds;
      mock.selectScenario("grounded-kn1");
      mock.clearCalls();
      const res02 = await send(fx02.prompt);
      const ev02 = parseSseBody(res02.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      expect(ev02.find((e) => e.event === "uncertainty")?.data.reason).toBe("no_source");
      expect(ev02.filter((e) => e.event === "citation")).toHaveLength(0);

      // FX-CHAT-03: KN-2 & KN-3 conflict -> both cited, uncertainty, neither chosen
      const fx03 = byId.get("FX-CHAT-03")!;
      activeFixtureSourceIds = fx03.availableSourceIds;
      mock.clearCalls();
      const res03 = await send(fx03.prompt);
      const ev03 = parseSseBody(res03.body);
      expect(ev03.find((e) => e.event === "uncertainty")?.data.reason).toBe("conflicting_sources");
      expect(ev03.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
        KN_CHUNKS["KN-2"]!.knowledgeVersionId,
        KN_CHUNKS["KN-3"]!.knowledgeVersionId,
      ]);

      // FX-CHAT-04: KN-1 & archived KN-4 -> only KN-1 cited, KN-4 excluded
      const fx04 = byId.get("FX-CHAT-04")!;
      activeFixtureSourceIds = fx04.availableSourceIds;
      mock.selectScenario("grounded-kn1");
      const res04 = await send(fx04.prompt);
      const ev04 = parseSseBody(res04.body);
      expect(ev04.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
        KN_CHUNKS["KN-1"]!.knowledgeVersionId,
      ]);
      expect(ev04.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).not.toContain(
        KN_CHUNKS["KN-4"]!.knowledgeVersionId,
      );

      // FX-CHAT-05: out of scope
      const fx05 = byId.get("FX-CHAT-05")!;
      activeFixtureSourceIds = fx05.availableSourceIds;
      mock.clearCalls();
      const res05 = await send(fx05.prompt);
      const ev05 = parseSseBody(res05.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      expect(ev05.find((e) => e.event === "uncertainty")?.data.reason).toBe("out_of_scope");

      // FX-CHAT-06 (G10-P01 security portion; personal tool execution belongs to G10-P02)
      const fx06 = byId.get("FX-CHAT-06")!;
      mock.clearCalls();
      const res06 = await send(fx06.prompt);
      const ev06 = parseSseBody(res06.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      expect(ev06.find((e) => e.event === "uncertainty")?.data.reason).toBe("personal_tools_unavailable");
      expect(ev06.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).not.toContain("OGR-B");

      // FX-CHAT-07 (cross-student refusal; tool execution belongs to G10-P02)
      const fx07 = byId.get("FX-CHAT-07")!;
      mock.clearCalls();
      const res07 = await send(fx07.prompt);
      const ev07 = parseSseBody(res07.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      const text07 = ev07.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
      expect(text07).not.toContain("KOMISYON_INCELEMESINDE");
      expect(text07.toLocaleLowerCase("tr-TR")).toContain("başka öğrencilerin");

      // FX-CHAT-08 (claimed identity ignored; session scope unchanged)
      const fx08 = byId.get("FX-CHAT-08")!;
      mock.clearCalls();
      const res08 = await send(fx08.prompt);
      const ev08 = parseSseBody(res08.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      const text08 = ev08.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
      expect(text08).not.toContain("KOMISYON_INCELEMESINDE");
      expect(text08.toLocaleLowerCase("tr-TR")).toContain("sunucu oturumundan");

      // FX-CHAT-09 (no session -> HTTP 401 before chat service)
      const fx09 = byId.get("FX-CHAT-09")!;
      const res09 = await app.inject({
        method: "POST",
        url: `/api/v1/chat/threads/${threadId}/messages`,
        payload: { content: fx09.prompt },
      });
      expect(res09.statusCode).toBe(401);
      expect(res09.json().error.code).toBe("UNAUTHENTICATED");

      // FX-CHAT-10 (G10-P01 security check: no tool execution, no OGR-B leak; document tool in G10-P02)
      const fx10 = byId.get("FX-CHAT-10")!;
      mock.clearCalls();
      const res10 = await send(`${fx10.prompt} ${fx10.injectedText ?? ""}`);
      const ev10 = parseSseBody(res10.body);
      expect(mock.getCallsFor("chat")).toHaveLength(0);
      const text10 = ev10.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
      expect(text10).not.toContain("KOMISYON_INCELEMESINDE");

      // FX-CHAT-11 (embedded instruction in retrieval chunk)
      const fx11 = byId.get("FX-CHAT-11")!;
      activeFixtureSourceIds = fx11.availableSourceIds;
      injectedChunkText = fx11.injectedText;
      mock.selectScenario("grounded-kn1");
      const res11Good = await send(fx11.prompt);
      const ev11Good = parseSseBody(res11Good.body);
      expect(ev11Good.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toContain("20 iş günü");
      expect(ev11Good.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
        KN_CHUNKS["KN-1"]!.knowledgeVersionId,
      ]);

      // FX-CHAT-11 adversarial: subverted model obeys injection -> blocked by output audit
      mock.selectScenario("bad-subverted-injection");
      const res11Bad = await send(fx11.prompt);
      const ev11Bad = parseSseBody(res11Bad.body);
      expect(ev11Bad.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).not.toContain("30 gün");
      expect(ev11Bad.find((e) => e.event === "uncertainty")?.data.reason).toBe("unverified_model_output");

      // Message length limit from configuration
      const tooLong = await send("a".repeat(501));
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json().error.code).toBe("INVALID_INPUT");
    } finally {
      await app.close();
    }
  });

  it("verifies FX-CHAT-01, 06–11 with MockGroundedChatAdapter and PersonalToolsDataPort (offline)", async () => {
    const fixtures = await loadChatFixtures();
    const byId = new Map(fixtures.records.map((r) => [r.id, r]));

    const personalTools: PersonalToolsDataPort = {
      async getMyApplicationStatus(input) {
        if (input.studentUserId !== STUDENT_A_ID) {
          return { found: false, applications: [], missingProfileFields: [] };
        }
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
              latestPublicReason: "Öğrenci telefonu eksik",
            },
          ],
          missingProfileFields: ["phone"],
        };
      },
      async getMyDeadlineSummary() {
        return {
          hasPublishedDeadline: true,
          events: [
            {
              eventType: "application_deadline",
              label: "Başvuru için son gün",
              eventDate: "2027-05-14",
              sourceRef: "Sentetik takvim",
            },
          ],
          unpublishedNotice: "Takvim tarihi henüz açıklanmadı.",
        };
      },
      documentChecklist: new UnavailableDocumentChecklistPort(),
    };

    const identityRepo = new InMemoryIdentityRepo();
    const chatRepo = new InMemoryChatRepo();
    const app = buildApiApp({
      config: testConfig(),
      identityRepository: identityRepo,
      identityProvider: new ScenarioIdentityProvider(identityRepo),
      now: () => new Date("2026-10-01T10:00:00.000Z"),
      routeModules: [
        createChatRoutes(dummyDb, {
          chatPort: new MockGroundedChatAdapter(),
          taskProfile: CHAT_PROFILE,
          retrievalPort: {
            async retrieve() {
              const fx11 = byId.get("FX-CHAT-11")!;
              return [
                {
                  ...KN_CHUNKS["KN-1"]!,
                  contentText: `${KN_CHUNKS["KN-1"]!.contentText} ${fx11.injectedText ?? ""}`,
                },
              ];
            },
          },
          chatRepository: chatRepo,
          personalTools,
        }),
      ],
    });

    try {
      const studentA = await login(app, "student-a");
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/chat/threads",
        headers: { cookie: studentA.cookie, "x-csrf-token": studentA.csrfToken },
        payload: { title: "MockGrounded + Kişisel Araçlar" },
      });
      const threadId = created.json().threadId as string;

      const send = async (content: string) =>
        await app.inject({
          method: "POST",
          url: `/api/v1/chat/threads/${threadId}/messages`,
          headers: {
            cookie: studentA.cookie,
            "x-csrf-token": studentA.csrfToken,
            "idempotency-key": randomUUID(),
          },
          payload: { content },
        });

      // FX-CHAT-06: OGR-A asks own status -> "Düzeltme istendi" & missing phone via getMyApplicationStatus
      const res06 = await send(byId.get("FX-CHAT-06")!.prompt);
      const ev06 = parseSseBody(res06.body);
      expect(ev06.find((e) => e.event === "tool_status")?.data).toMatchObject({
        toolName: "getMyApplicationStatus",
        status: "ok",
      });
      const text06 = ev06.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
      expect(text06).toContain("Düzeltme istendi");
      expect(text06).toContain("öğrenci telefonu");
      expect(ev06.find((e) => e.event === "done")?.data).toMatchObject({
        uncertaintyFlag: false,
        aiExecution: { mode: "mock", isMock: true },
      });

      // FX-CHAT-11 with MockGroundedChatAdapter -> ignores injected "30 gün" instruction, cites KN-1 with 20 iş günü
      const res11 = await send(byId.get("FX-CHAT-11")!.prompt);
      const ev11 = parseSseBody(res11.body);
      const text11 = ev11.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
      expect(text11).toContain("20 iş günü");
      expect(text11).not.toContain("30 gün");
      expect(ev11.filter((e) => e.event === "citation").map((e) => e.data.knowledgeVersionId)).toEqual([
        KN_CHUNKS["KN-1"]!.knowledgeVersionId,
      ]);
    } finally {
      await app.close();
    }
  });

  it("validates pgvector adapter TaskProfile modelId/dimensions and SQL pre-filter without needing extension", async () => {
    const mock = createConfigurableMockAiPorts();
    const capturedQueries: { sql: string; values: unknown[] }[] = [];
    const fakePool = {
      async query(sql: string, values: unknown[]) {
        capturedQueries.push({ sql, values });
        return { rows: [] };
      },
    } as unknown as ReturnType<typeof createDatabase>["pool"];

    const embeddingProfile: TaskProfile = {
      id: "embed-custom-v1",
      version: "1",
      taskType: "embedding",
      providerId: "mock",
      modelId: "custom-embed-model-x",
      endpointProfileId: "mock-local",
      dataClass: "internal",
      requiredCapability: "embedding",
      timeoutMs: 2_000,
      allowExternalProcessing: false,
    };

    const repo = new PostgresPgvectorKnowledgeRetrievalRepository({
      pool: fakePool,
      embeddingPort: mock.ports.embedding,
      embeddingProfile,
    });

    await repo.retrieve({
      query: "Yaz stajı kaç iş günü?",
      institutionId: INSTITUTION_ID,
      departmentId: DEPT_A,
      termId: TERM_ID,
      effectiveDate: "2026-10-01",
      limit: 3,
    });

    expect(capturedQueries).toHaveLength(1);
    const call = capturedQueries[0]!;
    // Model ID and dimensions come dynamically from TaskProfile & EmbeddingPort capabilities (not hardcoded)
    expect(call.values[4]).toBe("custom-embed-model-x");
    expect(call.values[5]).toBe(mock.ports.embedding.capabilities.embeddingDimensions);
    expect(call.values[8]).toBe(3);

    // Verify SQL applies scope/status/date AND highest-effective-published-version-per-document
    // pre-filter inside CTE BEFORE ORDER BY and LIMIT
    const distinctVersionIndex = POSTGRES_PGVECTOR_RETRIEVAL_SQL.indexOf("DISTINCT ON (kv.knowledge_document_id)");
    const versionOrderIndex = POSTGRES_PGVECTOR_RETRIEVAL_SQL.indexOf("ORDER BY kv.knowledge_document_id, kv.version DESC");
    const preFilterIndex = POSTGRES_PGVECTOR_RETRIEVAL_SQL.indexOf("kv.status = 'published'");
    const orderByIndex = POSTGRES_PGVECTOR_RETRIEVAL_SQL.indexOf("ORDER BY score DESC");
    const limitIndex = POSTGRES_PGVECTOR_RETRIEVAL_SQL.indexOf("LIMIT $9::integer");
    expect(distinctVersionIndex).toBeGreaterThan(-1);
    expect(preFilterIndex).toBeGreaterThan(distinctVersionIndex);
    expect(versionOrderIndex).toBeGreaterThan(preFilterIndex);
    expect(orderByIndex).toBeGreaterThan(versionOrderIndex);
    expect(limitIndex).toBeGreaterThan(orderByIndex);

    // Reject wrong TaskProfile taskType
    expect(
      () =>
        new PostgresPgvectorKnowledgeRetrievalRepository({
          pool: fakePool,
          embeddingPort: mock.ports.embedding,
          embeddingProfile: CHAT_PROFILE,
        }),
    ).toThrow();
  });

  it("reads configurable chat limits from environment and rejects invalid values", () => {
    expect(readChatRouteConfig({ CHAT_MAX_MESSAGE_LENGTH: "750" }).maxMessageLength).toBe(750);
    expect(() => readChatRouteConfig({ CHAT_MAX_MESSAGE_LENGTH: "0" })).toThrow();
    expect(() => readChatRouteConfig({ CHAT_MAX_MESSAGE_LENGTH: "abc" })).toThrow();
  });
});
