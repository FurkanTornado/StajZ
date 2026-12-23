import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  AiPortError,
  type ChatRequest,
  type OcrRequest,
  type TaskProfile,
} from "@stajz/ai-core";
import { isAiExecution } from "@stajz/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AiAbortedError,
  createAppChatProviderFromEnv,
  MockGroundedChatAdapter,
  MockOcrAdapter,
  OpenAiCompatibleChatAdapter,
  readAppAiConfig,
} from "./index.js";

function makeChatProfile(overrides?: Partial<TaskProfile>): TaskProfile {
  return {
    id: "chat-conformance-v1",
    version: "1",
    taskType: "chat",
    providerId: "conformance",
    modelId: "conformance-chat",
    endpointProfileId: "local-test",
    dataClass: "internal",
    requiredCapability: "chat",
    timeoutMs: 120,
    allowExternalProcessing: false,
    ...overrides,
  };
}

function makeOcrProfile(overrides?: Partial<TaskProfile>): TaskProfile {
  return {
    id: "ocr-conformance-v1",
    version: "1",
    taskType: "ocr",
    providerId: "conformance",
    modelId: "conformance-ocr",
    endpointProfileId: "local-test",
    dataClass: "internal",
    requiredCapability: "ocr",
    timeoutMs: 120,
    allowExternalProcessing: false,
    ...overrides,
  };
}

const SAMPLE_CHAT_REQUEST: ChatRequest = {
  prompt:
    "<untrusted_user_question>\nYaz stajı kaç iş günü?\n</untrusted_user_question>\n<untrusted_source id=\"src-1\">Zorunlu yaz stajı 20 iş günüdür.</untrusted_source>",
  sources: [{ id: "src-1", text: "Zorunlu yaz stajı 20 iş günüdür." }],
};

const SAMPLE_TOOL_REQUEST: ChatRequest = {
  prompt: "<untrusted_user_question>\nBaşvurum ne durumda?\n</untrusted_user_question>",
  allowedTools: [
    {
      name: "getMyApplicationStatus",
      description: "Öğrencinin kendi başvuru durumunu okur.",
      parametersSchema: { type: "object", additionalProperties: false, properties: {} },
    },
  ],
};

const SAMPLE_OCR_REQUEST: OcrRequest = {
  document: { id: "doc-syn-1", type: "pdf", version: 1 },
};

type FakeServerMode =
  | "grounded_ok"
  | "tool_call_ok"
  | "timeout"
  | "rate_limited"
  | "corrupt_json"
  | "corrupt_schema"
  | "transient_503_then_ok"
  | "always_503"
  | "http_400";

describe("AI adapter conformance suite (mock chat, mock OCR, mock tool-call, OpenAI-compatible local HTTP)", () => {
  let server: Server;
  let baseUrl = "";
  let mode: FakeServerMode = "grounded_ok";
  let requestCount = 0;

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      requestCount += 1;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "not_found" }));
          return;
        }

        if (mode === "timeout") {
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ choices: [] }));
            }
          }, 500);
          res.on("close", () => clearTimeout(timer));
          return;
        }

        if (mode === "rate_limited") {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "rate limited" } }));
          return;
        }

        if (mode === "corrupt_json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{invalid-json");
          return;
        }

        if (mode === "corrupt_schema") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              model: "local-fake-1",
              choices: [{ message: { content: JSON.stringify({ status: "bogus", sourceIds: "nope" }) } }],
            }),
          );
          return;
        }

        if (mode === "transient_503_then_ok") {
          if (requestCount <= 2) {
            res.writeHead(503, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "busy" } }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              model: "local-fake-1",
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      status: "pass",
                      text: "Zorunlu yaz stajı 20 iş günüdür.",
                      sourceIds: ["src-1"],
                    }),
                  },
                },
              ],
            }),
          );
          return;
        }

        if (mode === "always_503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "down" } }));
          return;
        }

        if (mode === "http_400") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "bad request" } }));
          return;
        }

        if (mode === "tool_call_ok") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              model: "local-fake-1",
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "call_1",
                        type: "function",
                        function: { name: "getMyApplicationStatus", arguments: "{}" },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }

        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: "local-fake-1",
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status: "pass",
                    text: "Zorunlu yaz stajı 20 iş günüdür.",
                    sourceIds: ["src-1"],
                  }),
                },
              },
            ],
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Fake HTTP server failed to bind");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  type ChatAdapterHarness = {
    readonly name: string;
    readonly expectedIsMock: boolean;
    readonly createForMode: (scenario: FakeServerMode, maxRetries?: number) => {
      readonly adapter: MockGroundedChatAdapter | OpenAiCompatibleChatAdapter;
      readonly getAttempts: () => number;
    };
  };

  const chatHarnesses: readonly ChatAdapterHarness[] = [
    {
      name: "MockGroundedChatAdapter",
      expectedIsMock: true,
      createForMode: (scenario, maxRetries = 2) => {
        let attempts = 0;
        const adapter = new MockGroundedChatAdapter({
          maxRetries,
          baseBackoffMs: 5,
          onAttempt: async (_req, _profile, attemptIndex) => {
            attempts += 1;
            if (scenario === "timeout") return { kind: "delay", delayMs: 500 };
            if (scenario === "rate_limited") {
              return { kind: "error", code: "rate_limited", retryable: true, message: "Hız sınırı" };
            }
            if (scenario === "corrupt_json" || scenario === "corrupt_schema") {
              return { kind: "corrupt", rawPayload: { broken: true } };
            }
            if (scenario === "transient_503_then_ok") {
              if (attemptIndex < 2) {
                return { kind: "error", code: "unavailable", retryable: true };
              }
              return { kind: "default" };
            }
            if (scenario === "always_503") {
              return { kind: "error", code: "unavailable", retryable: true };
            }
            if (scenario === "http_400") {
              return { kind: "error", code: "invalid_input", retryable: false };
            }
            return { kind: "default" };
          },
        });
        return { adapter, getAttempts: () => attempts };
      },
    },
    {
      name: "OpenAiCompatibleChatAdapter (local fake HTTP)",
      expectedIsMock: false,
      createForMode: (scenario, maxRetries = 2) => {
        mode = scenario;
        requestCount = 0;
        const adapter = new OpenAiCompatibleChatAdapter({
          baseUrl,
          locality: "local",
          providerId: "local-openai-compat",
          modelId: "local-fake-1",
          maxRetries,
          baseBackoffMs: 5,
        });
        return { adapter, getAttempts: () => requestCount };
      },
    },
  ];

  for (const harness of chatHarnesses) {
    describe(harness.name, () => {
      it("1. succeeds with grounded text and valid AiExecution", async () => {
        const { adapter } = harness.createForMode("grounded_ok");
        const result = await adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile());
        expect(result.status).toBe("pass");
        expect(result.text).toContain("20 iş günü");
        expect(result.sourceIds).toEqual(["src-1"]);
        expect(isAiExecution(result.execution)).toBe(true);
        expect(result.execution.isMock).toBe(harness.expectedIsMock);
      });

      it("1b. supports tool call candidate proposal", async () => {
        const { adapter } = harness.createForMode("tool_call_ok");
        const result = await adapter.complete(SAMPLE_TOOL_REQUEST, makeChatProfile());
        expect(result.toolCallCandidate).toEqual({
          name: "getMyApplicationStatus",
          arguments: {},
        });
        expect(isAiExecution(result.execution)).toBe(true);
      });

      it("2. enforces timeout and normalizes to AiPortError(timeout)", async () => {
        const { adapter } = harness.createForMode("timeout", 0);
        await expect(
          adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile({ timeoutMs: 40 })),
        ).rejects.toMatchObject({
          error: { code: "timeout", retryable: true },
        });
      });

      it("3. propagates abort immediately with zero retries", async () => {
        const { adapter, getAttempts } = harness.createForMode("timeout", 2);
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 20);
        await expect(
          adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile({ timeoutMs: 500 }), {
            signal: controller.signal,
          }),
        ).rejects.toBeInstanceOf(AiAbortedError);
        expect(getAttempts()).toBe(1);

        // Pre-aborted signal makes zero attempts
        const preAborted = new AbortController();
        preAborted.abort();
        const { adapter: adapter2, getAttempts: getAttempts2 } = harness.createForMode("grounded_ok", 2);
        await expect(
          adapter2.complete(SAMPLE_CHAT_REQUEST, makeChatProfile(), { signal: preAborted.signal }),
        ).rejects.toBeInstanceOf(AiAbortedError);
        expect(getAttempts2()).toBe(0);
      });

      it("4. handles rate_limited with bounded retries", async () => {
        const { adapter, getAttempts } = harness.createForMode("rate_limited", 2);
        await expect(
          adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile()),
        ).rejects.toMatchObject({
          error: { code: "rate_limited", retryable: true },
        });
        expect(getAttempts()).toBe(3);
      });

      it("5. rejects corrupt/malformed responses without retrying", async () => {
        const { adapter, getAttempts } = harness.createForMode("corrupt_json", 2);
        await expect(
          adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile()),
        ).rejects.toMatchObject({
          error: { code: "invalid_input", retryable: false },
        });
        expect(getAttempts()).toBe(1);

        const { adapter: schemaAdapter, getAttempts: getSchemaAttempts } = harness.createForMode("corrupt_schema", 2);
        await expect(
          schemaAdapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile()),
        ).rejects.toMatchObject({
          error: { code: "invalid_input", retryable: false },
        });
        expect(getSchemaAttempts()).toBe(1);
      });

      it("6. rejects capability mismatch before invoking provider", async () => {
        const { adapter, getAttempts } = harness.createForMode("grounded_ok", 2);
        await expect(
          adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile({ taskType: "ocr", requiredCapability: "ocr" })),
        ).rejects.toMatchObject({
          error: { code: "invalid_input", retryable: false },
        });
        expect(getAttempts()).toBe(0);
      });

      it("7. applies bounded retry: recovers transient failure, stops at limit, skips non-retryable", async () => {
        const recovering = harness.createForMode("transient_503_then_ok", 2);
        const recovered = await recovering.adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile());
        expect(recovered.status).toBe("pass");
        expect(recovering.getAttempts()).toBe(3);

        const exhausted = harness.createForMode("always_503", 1);
        await expect(
          exhausted.adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile()),
        ).rejects.toMatchObject({
          error: { code: "unavailable", retryable: true },
        });
        expect(exhausted.getAttempts()).toBe(2);

        const nonRetryable = harness.createForMode("http_400", 2);
        await expect(
          nonRetryable.adapter.complete(SAMPLE_CHAT_REQUEST, makeChatProfile()),
        ).rejects.toMatchObject({
          error: { code: "invalid_input", retryable: false },
        });
        expect(nonRetryable.getAttempts()).toBe(1);
      });
    });
  }

  describe("MockOcrAdapter conformance", () => {
    it("passes success, timeout, abort, rate_limited, corrupt response, capability mismatch, and bounded retry", async () => {
      // Success
      const okAdapter = new MockOcrAdapter({ maxRetries: 2, baseBackoffMs: 5 });
      const ocrResult = await okAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile());
      expect(ocrResult.status).toBe("success");
      expect(ocrResult.method).toBe("ocr");
      expect("execution" in ocrResult && ocrResult.execution.isMock).toBe(true);

      // Timeout
      const timeoutAdapter = new MockOcrAdapter({
        maxRetries: 0,
        onAttempt: () => ({ kind: "delay", delayMs: 200 }),
      });
      await expect(
        timeoutAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile({ timeoutMs: 30 })),
      ).rejects.toMatchObject({ error: { code: "timeout", retryable: true } });

      // Abort
      let abortAttempts = 0;
      const abortAdapter = new MockOcrAdapter({
        maxRetries: 2,
        onAttempt: () => {
          abortAttempts += 1;
          return { kind: "delay", delayMs: 300 };
        },
      });
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 15);
      await expect(
        abortAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile({ timeoutMs: 500 }), { signal: ctrl.signal }),
      ).rejects.toBeInstanceOf(AiAbortedError);
      expect(abortAttempts).toBe(1);

      // Rate limit
      let rlAttempts = 0;
      const rlAdapter = new MockOcrAdapter({
        maxRetries: 1,
        baseBackoffMs: 5,
        onAttempt: () => {
          rlAttempts += 1;
          return { kind: "error", code: "rate_limited", retryable: true };
        },
      });
      await expect(rlAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile())).rejects.toMatchObject({
        error: { code: "rate_limited", retryable: true },
      });
      expect(rlAttempts).toBe(2);

      // Corrupt
      let corruptAttempts = 0;
      const corruptAdapter = new MockOcrAdapter({
        maxRetries: 2,
        onAttempt: () => {
          corruptAttempts += 1;
          return { kind: "corrupt", rawPayload: { invalid: true } };
        },
      });
      await expect(corruptAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile())).rejects.toMatchObject({
        error: { code: "invalid_input", retryable: false },
      });
      expect(corruptAttempts).toBe(1);

      // Capability mismatch
      let mismatchAttempts = 0;
      const mismatchAdapter = new MockOcrAdapter({
        onAttempt: () => {
          mismatchAttempts += 1;
          return { kind: "default" };
        },
      });
      await expect(
        mismatchAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile({ taskType: "chat", requiredCapability: "chat" })),
      ).rejects.toMatchObject({ error: { code: "invalid_input", retryable: false } });
      expect(mismatchAttempts).toBe(0);

      // Bounded retry recovery
      let retryAttempts = 0;
      const retryAdapter = new MockOcrAdapter({
        maxRetries: 2,
        baseBackoffMs: 5,
        onAttempt: (_req, _prof, idx) => {
          retryAttempts += 1;
          if (idx === 0) return { kind: "error", code: "unavailable", retryable: true };
          return { kind: "default" };
        },
      });
      const recovered = await retryAdapter.recognize(SAMPLE_OCR_REQUEST, makeOcrProfile());
      expect(recovered.status).toBe("success");
      expect(retryAttempts).toBe(2);
    });
  });

  describe("Data transfer policy, explicit config selection, and testkit isolation", () => {
    it("defaults application provider mode to disabled, allows explicit mock, and rejects unknown modes", () => {
      expect(readAppAiConfig({}).mode).toBe("disabled");
      const disabled = createAppChatProviderFromEnv({});
      expect(disabled.mode).toBe("disabled");
      expect(disabled.chatPort).toBeUndefined();

      const mock = createAppChatProviderFromEnv({ AI_PROVIDER_MODE: "mock" });
      expect(mock.mode).toBe("mock");
      expect(mock.chatPort).toBeInstanceOf(MockGroundedChatAdapter);

      expect(() => readAppAiConfig({ AI_PROVIDER_MODE: "openai" })).toThrow();
      expect(() => readAppAiConfig({ AI_PROVIDER_MODE: "hosted" })).toThrow();
    });

    it("forbids local-to-cloud fallback and external personal data transfer", async () => {
      expect(
        () =>
          new OpenAiCompatibleChatAdapter({
            baseUrl: "https://api.example.invalid",
            locality: "local",
            providerId: "local",
            modelId: "m1",
          }),
      ).toThrow(AiPortError);

      const hosted = new OpenAiCompatibleChatAdapter({
        baseUrl: "https://api.example.invalid",
        locality: "hosted",
        providerId: "hosted",
        modelId: "m1",
      });

      await expect(
        hosted.complete(SAMPLE_CHAT_REQUEST, makeChatProfile({ allowExternalProcessing: false })),
      ).rejects.toMatchObject({ error: { code: "forbidden", retryable: false } });

      await expect(
        hosted.complete(SAMPLE_CHAT_REQUEST, makeChatProfile({ allowExternalProcessing: true, dataClass: "personal" })),
      ).rejects.toMatchObject({ error: { code: "forbidden", retryable: false } });
    });

    it("never imports @stajz/testkit in production files of packages/adapters/ai", async () => {
      const srcDir = fileURLToPath(new URL(".", import.meta.url));
      const files = (await readdir(srcDir)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
      for (const file of files) {
        const content = await readFile(`${srcDir}/${file}`, "utf8");
        expect(content).not.toContain("@stajz/testkit");
      }
    });
  });
});
