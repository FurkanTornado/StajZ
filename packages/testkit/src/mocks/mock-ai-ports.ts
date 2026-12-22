import {
  AiPortError,
  type AiPorts,
  type CapabilityDeclaration,
  type ChatRequest,
  type ChatResult,
  type EmbeddingRequest,
  type EmbeddingResult,
  type ExtractionRequest,
  type OcrRequest,
  type RerankingRequest,
  type RerankingResult,
  type StructuredExtractionResult,
  type TaskProfile,
  type VisionReviewRequest,
  type VisionReviewResult,
} from "@stajz/ai-core";
import {
  isAiExecution,
  type AiExecution,
  type CommonError,
  type Finding,
  type TextExtractionResult,
} from "@stajz/contracts";
import { FakeClock, type Clock } from "./clock.js";

export type MockBehavior = "success" | "uncertain" | "timeout" | "technical_error";

export type AiPortKey = keyof AiPorts;

export const defaultMockCapabilities: CapabilityDeclaration = {
  taskTypes: [
    "chat",
    "structured_extraction",
    "vision_review",
    "embedding",
    "reranking",
    "ocr",
  ],
  structuredOutput: true,
  toolCalls: true,
  visionInput: true,
  streaming: true,
  embeddingDimensions: 3,
  contextWindowTokens: 4096,
  maxInputTokens: 2048,
};

export interface MockPortCallConfig {
  readonly behavior?: MockBehavior;
  readonly delayMs?: number;
  readonly waitForClock?: boolean;
  readonly errorCode?: CommonError["code"];
  readonly errorMessage?: string;
  readonly retryable?: boolean;
}

export interface MockScenarioHandlers {
  readonly id: string;
  readonly description?: string;
  readonly chat?: (request: ChatRequest, profile: TaskProfile, execution: AiExecution) => ChatResult;
  readonly extraction?: (
    request: ExtractionRequest,
    profile: TaskProfile,
    execution: AiExecution,
  ) => StructuredExtractionResult;
  readonly vision?: (
    request: VisionReviewRequest,
    profile: TaskProfile,
    execution: AiExecution,
  ) => VisionReviewResult;
  readonly embedding?: (
    request: EmbeddingRequest,
    profile: TaskProfile,
    execution: AiExecution,
  ) => EmbeddingResult;
  readonly reranking?: (
    request: RerankingRequest,
    profile: TaskProfile,
    execution: AiExecution,
  ) => RerankingResult;
  readonly ocr?: (
    request: OcrRequest,
    profile: TaskProfile,
    execution: AiExecution,
  ) => TextExtractionResult;
}

export interface MockAiCallRecord {
  readonly sequence: number;
  readonly portKey: AiPortKey;
  readonly taskType: TaskProfile["taskType"];
  readonly scenarioId: string | null;
  readonly behavior: MockBehavior;
  readonly outcome: "success" | "uncertain" | "timeout" | "technical_error";
  readonly startedAt: string;
  readonly completedAt: string;
  readonly simulatedDelayMs: number;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly execution: AiExecution;
  readonly requestSummary: Readonly<Record<string, string | number | boolean>>;
  readonly errorCode?: CommonError["code"];
}

export interface MockAiPortsOptions {
  readonly behavior?: MockBehavior;
  readonly delayMs?: number;
  readonly waitForClock?: boolean;
  readonly errorCode?: CommonError["code"];
  readonly errorMessage?: string;
  readonly retryable?: boolean;
  readonly clock?: FakeClock;
  readonly capabilities?: CapabilityDeclaration;
  readonly perPort?: Partial<Record<AiPortKey, MockPortCallConfig>>;
  readonly scenarioId?: string;
  readonly scenarios?: readonly MockScenarioHandlers[];
  readonly beforeResolve?: (portKey: AiPortKey, profile: TaskProfile) => Promise<void> | void;
}

export interface MockAiPortsController {
  readonly ports: AiPorts;
  readonly clock: Clock;
  getCalls(): readonly MockAiCallRecord[];
  getCallsFor(portKey: AiPortKey): readonly MockAiCallRecord[];
  clearCalls(): void;
  registerScenario(scenario: MockScenarioHandlers): void;
  selectScenario(scenarioId: string | null): void;
  setBehavior(behavior: MockBehavior, portKey?: AiPortKey): void;
  setDelay(delayMs: number, portKey?: AiPortKey): void;
}

const DEFAULT_UNCERTAIN_FINDING: Finding = {
  id: "mock:1:EK1-01",
  ruleId: "EK1-01",
  ruleVersion: "mock-v1",
  document: { id: "mock-document", type: "pdf", version: 1 },
  status: "uncertain",
  sourceType: "ai",
  blocksSubmission: false,
  aiExecution: {
    mode: "mock",
    isMock: true,
    providerId: "mock",
    modelId: "mock-model",
    modelVersion: "fixture-v1",
    taskProfileId: "vision-review",
    taskProfileVersion: "1",
  },
  explanation: "Mock sağlayıcı değeri kesinleştiremedi.",
  location: { kind: "document" },
};

function makeMockExecution(profile: TaskProfile): AiExecution {
  const execution: AiExecution = {
    mode: "mock",
    isMock: true,
    providerId: profile.providerId.trim().length > 0 ? profile.providerId : "mock",
    modelId: profile.modelId.trim().length > 0 ? profile.modelId : "mock-model",
    modelVersion: "fixture-v1",
    taskProfileId: profile.id,
    taskProfileVersion: profile.version,
  };
  assertMockExecution(execution);
  return execution;
}

function assertMockExecution(execution: AiExecution): void {
  if (!isAiExecution(execution) || execution.mode !== "mock" || !execution.isMock) {
    throw new Error("Mock AI ports must always label outputs with AiExecution { mode: 'mock', isMock: true }.");
  }
}

function validateDelayMs(delayMs: number): number {
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RangeError(`delayMs must be a non-negative finite number, received: ${delayMs}`);
  }
  return Math.trunc(delayMs);
}

function buildError(
  behavior: "timeout" | "technical_error",
  config: MockPortCallConfig,
): CommonError {
  if (behavior === "timeout") {
    return {
      code: "timeout",
      message: config.errorMessage ?? "Mock işlem zaman aşımına uğradı.",
      retryable: config.retryable ?? true,
    };
  }
  const code = config.errorCode ?? "unavailable";
  return {
    code,
    message: config.errorMessage ?? "Mock teknik hata üretti.",
    retryable: config.retryable ?? (code === "unavailable" || code === "rate_limited" || code === "timeout"),
  };
}

function summarizeRequest(
  portKey: AiPortKey,
  request: ChatRequest | ExtractionRequest | VisionReviewRequest | EmbeddingRequest | RerankingRequest | OcrRequest,
): Readonly<Record<string, string | number | boolean>> {
  switch (portKey) {
    case "chat": {
      const r = request as ChatRequest;
      return {
        promptLength: r.prompt.length,
        sourceCount: r.sources?.length ?? 0,
      };
    }
    case "extraction": {
      const r = request as ExtractionRequest;
      return {
        schemaId: r.schemaId,
        textLength: r.text.length,
      };
    }
    case "vision": {
      const r = request as VisionReviewRequest;
      return {
        documentId: r.document.id,
        documentVersion: r.document.version,
        page: r.page,
      };
    }
    case "embedding": {
      const r = request as EmbeddingRequest;
      return { textCount: r.texts.length };
    }
    case "reranking": {
      const r = request as RerankingRequest;
      return {
        queryLength: r.query.length,
        candidateCount: r.candidates.length,
      };
    }
    case "ocr": {
      const r = request as OcrRequest;
      return {
        documentId: r.document.id,
        documentType: r.document.type,
        documentVersion: r.document.version,
      };
    }
  }
}

/**
 * Creates a configurable, deterministic mock AI port suite with scenario selection,
 * virtual latency (no real-time waiting), timeout/error/uncertainty injection, and call logs.
 */
export function createConfigurableMockAiPorts(options: MockAiPortsOptions = {}): MockAiPortsController {
  const clock = options.clock ?? new FakeClock();
  const capabilities = options.capabilities ?? defaultMockCapabilities;
  const scenarios = new Map<string, MockScenarioHandlers>();
  const calls: MockAiCallRecord[] = [];
  let nextSequence = 1;
  let activeScenarioId: string | null = options.scenarioId ?? null;

  let globalBehavior: MockBehavior = options.behavior ?? "success";
  let globalDelayMs = validateDelayMs(options.delayMs ?? 0);
  const globalWaitForClock = options.waitForClock ?? false;
  const globalErrorConfig: MockPortCallConfig = {
    ...(options.errorCode === undefined ? {} : { errorCode: options.errorCode }),
    ...(options.errorMessage === undefined ? {} : { errorMessage: options.errorMessage }),
    ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
  };

  const portOverrides = new Map<AiPortKey, MockPortCallConfig>();
  if (options.perPort !== undefined) {
    for (const [key, cfg] of Object.entries(options.perPort) as [AiPortKey, MockPortCallConfig | undefined][]) {
      if (cfg === undefined) continue;
      if (cfg.delayMs !== undefined) validateDelayMs(cfg.delayMs);
      portOverrides.set(key, { ...cfg });
    }
  }

  for (const scenario of options.scenarios ?? []) {
    scenarios.set(scenario.id, scenario);
  }

  if (activeScenarioId !== null && !scenarios.has(activeScenarioId)) {
    throw new RangeError(`Unknown mock scenario id: "${activeScenarioId}"`);
  }

  const resolveConfig = (portKey: AiPortKey): Required<Pick<MockPortCallConfig, "behavior" | "delayMs" | "waitForClock">> & MockPortCallConfig => {
    const override = portOverrides.get(portKey);
    return {
      ...globalErrorConfig,
      ...override,
      behavior: override?.behavior ?? globalBehavior,
      delayMs: validateDelayMs(override?.delayMs ?? globalDelayMs),
      waitForClock: override?.waitForClock ?? globalWaitForClock,
    };
  };

  const recordCall = (entry: Omit<MockAiCallRecord, "sequence">): void => {
    calls.push({
      sequence: nextSequence++,
      ...entry,
      execution: { ...entry.execution },
      requestSummary: { ...entry.requestSummary },
    });
  };

  const execute = async <TResult extends { readonly execution: AiExecution; readonly status: string }>(
    portKey: AiPortKey,
    request: ChatRequest | ExtractionRequest | VisionReviewRequest | EmbeddingRequest | RerankingRequest | OcrRequest,
    profile: TaskProfile,
    defaultHandler: (execution: AiExecution, behavior: "success" | "uncertain") => TResult,
    scenarioHandler: ((execution: AiExecution) => TResult) | undefined,
  ): Promise<TResult> => {
    const cfg = resolveConfig(portKey);
    const execution = makeMockExecution(profile);
    const startedAt = clock.toIsoString();
    const requestSummary = summarizeRequest(portKey, request);
    const scenarioId = activeScenarioId;

    const timedOutByDelay = cfg.behavior !== "technical_error" && cfg.delayMs > profile.timeoutMs;
    const effectiveDelay = timedOutByDelay ? profile.timeoutMs : cfg.delayMs;

    if (effectiveDelay > 0) {
      if (cfg.waitForClock) {
        await clock.sleep(effectiveDelay);
      } else {
        clock.advanceBy(effectiveDelay);
      }
    }

    if (options.beforeResolve !== undefined) {
      await options.beforeResolve(portKey, profile);
    }

    const completedAt = clock.toIsoString();

    if (cfg.behavior === "timeout" || timedOutByDelay) {
      const error = buildError("timeout", cfg);
      recordCall({
        portKey,
        taskType: profile.taskType,
        scenarioId,
        behavior: cfg.behavior,
        outcome: "timeout",
        startedAt,
        completedAt,
        simulatedDelayMs: effectiveDelay,
        profileId: profile.id,
        profileVersion: profile.version,
        execution,
        requestSummary,
        errorCode: error.code,
      });
      throw new AiPortError(error);
    }

    if (cfg.behavior === "technical_error") {
      const error = buildError("technical_error", cfg);
      recordCall({
        portKey,
        taskType: profile.taskType,
        scenarioId,
        behavior: cfg.behavior,
        outcome: "technical_error",
        startedAt,
        completedAt,
        simulatedDelayMs: effectiveDelay,
        profileId: profile.id,
        profileVersion: profile.version,
        execution,
        requestSummary,
        errorCode: error.code,
      });
      throw new AiPortError(error);
    }

    const result =
      cfg.behavior === "success" && scenarioHandler !== undefined
        ? scenarioHandler(execution)
        : defaultHandler(execution, cfg.behavior);

    assertMockExecution(result.execution);

    if (portKey === "vision") {
      const visionFindings = (result as unknown as VisionReviewResult).findings;
      for (const finding of visionFindings) {
        if (finding.aiExecution !== undefined) {
          assertMockExecution(finding.aiExecution);
        }
      }
    }

    const outcome: MockAiCallRecord["outcome"] = result.status === "uncertain" ? "uncertain" : "success";
    recordCall({
      portKey,
      taskType: profile.taskType,
      scenarioId,
      behavior: cfg.behavior,
      outcome,
      startedAt,
      completedAt,
      simulatedDelayMs: effectiveDelay,
      profileId: profile.id,
      profileVersion: profile.version,
      execution: result.execution,
      requestSummary,
    });
    return result;
  };

  const getActiveScenario = (): MockScenarioHandlers | undefined =>
    activeScenarioId === null ? undefined : scenarios.get(activeScenarioId);

  const ports: AiPorts = {
    chat: {
      capabilities,
      complete: (request, profile) => {
        const scenario = getActiveScenario();
        return execute<ChatResult>(
          "chat",
          request,
          profile,
          (execution, behavior): ChatResult =>
            behavior === "uncertain"
              ? { status: "uncertain", execution, sourceIds: [] }
              : { status: "pass", execution, text: "Sentetik yanıt.", sourceIds: ["source-1"] },
          scenario?.chat === undefined ? undefined : (execution) => scenario.chat!(request, profile, execution),
        );
      },
    },
    extraction: {
      capabilities,
      extract: (request, profile) => {
        const scenario = getActiveScenario();
        return execute<StructuredExtractionResult>(
          "extraction",
          request,
          profile,
          (execution, behavior): StructuredExtractionResult =>
            behavior === "uncertain"
              ? {
                  status: "uncertain",
                  execution,
                  fields: [{ name: "studentNumber", value: null, confidence: "uncertain", source: { kind: "document" } }],
                }
              : {
                  status: "pass",
                  execution,
                  fields: [{ name: "studentNumber", value: "202313709999", confidence: "certain", source: { kind: "document" } }],
                },
          scenario?.extraction === undefined
            ? undefined
            : (execution) => scenario.extraction!(request, profile, execution),
        );
      },
    },
    vision: {
      capabilities,
      review: (request, profile) => {
        const scenario = getActiveScenario();
        return execute<VisionReviewResult>(
          "vision",
          request,
          profile,
          (execution, behavior): VisionReviewResult =>
            behavior === "uncertain"
              ? {
                  status: "uncertain",
                  execution,
                  findings: [{ ...DEFAULT_UNCERTAIN_FINDING, aiExecution: execution }],
                }
              : { status: "pass", execution, findings: [] },
          scenario?.vision === undefined
            ? undefined
            : (execution) => scenario.vision!(request, profile, execution),
        );
      },
    },
    embedding: {
      capabilities,
      embed: (request, profile) => {
        const scenario = getActiveScenario();
        return execute<EmbeddingResult>(
          "embedding",
          request,
          profile,
          (execution, behavior): EmbeddingResult =>
            behavior === "uncertain"
              ? { status: "uncertain", execution, vectors: [], dimensions: 3 }
              : { status: "pass", execution, vectors: [[0.1, 0.2, 0.3]], dimensions: 3 },
          scenario?.embedding === undefined
            ? undefined
            : (execution) => scenario.embedding!(request, profile, execution),
        );
      },
    },
    reranking: {
      capabilities,
      rerank: (request, profile) => {
        const scenario = getActiveScenario();
        return execute<RerankingResult>(
          "reranking",
          request,
          profile,
          (execution, behavior): RerankingResult =>
            behavior === "uncertain"
              ? { status: "uncertain", execution, ranked: [] }
              : { status: "pass", execution, ranked: [{ id: "candidate-1", score: 0.9 }] },
          scenario?.reranking === undefined
            ? undefined
            : (execution) => scenario.reranking!(request, profile, execution),
        );
      },
    },
    ocr: {
      capabilities,
      recognize: (request, profile) => {
        const scenario = getActiveScenario();
        const document = {
          id: request.document.id,
          type: request.document.type,
          version: request.document.version,
        } as const;
        return execute<TextExtractionResult & { readonly execution: AiExecution }>(
          "ocr",
          request,
          profile,
          (execution, behavior): Extract<TextExtractionResult, { method: "ocr" }> =>
            behavior === "uncertain"
              ? {
                  status: "uncertain",
                  execution,
                  document,
                  method: "ocr",
                  explanation: "Sentetik OCR sonucu belirsiz.",
                  alternatives: ["A", "8"],
                }
              : {
                  status: "success",
                  execution,
                  document,
                  method: "ocr",
                  text: "Sentetik OCR metni.",
                  segments: [
                    {
                      text: "Sentetik OCR metni.",
                      location: { kind: "page_region", page: 1, x: 0.1, y: 0.1, width: 0.5, height: 0.1 },
                    },
                  ],
                },
          scenario?.ocr === undefined
            ? undefined
            : (execution) => {
                const candidate = scenario.ocr!(request, profile, execution);
                if (!("execution" in candidate)) {
                  throw new Error("Mock OCR scenarios must include AiExecution { mode: 'mock', isMock: true }.");
                }
                return candidate;
              },
        );
      },
    },
  };

  return {
    ports,
    clock,
    getCalls: () => calls.map((entry) => ({ ...entry, execution: { ...entry.execution }, requestSummary: { ...entry.requestSummary } })),
    getCallsFor: (portKey) =>
      calls
        .filter((entry) => entry.portKey === portKey)
        .map((entry) => ({ ...entry, execution: { ...entry.execution }, requestSummary: { ...entry.requestSummary } })),
    clearCalls: () => {
      calls.length = 0;
      nextSequence = 1;
    },
    registerScenario: (scenario) => {
      scenarios.set(scenario.id, scenario);
    },
    selectScenario: (scenarioId) => {
      if (scenarioId !== null && !scenarios.has(scenarioId)) {
        throw new RangeError(`Unknown mock scenario id: "${scenarioId}"`);
      }
      activeScenarioId = scenarioId;
    },
    setBehavior: (behavior, portKey) => {
      if (portKey === undefined) {
        globalBehavior = behavior;
        return;
      }
      const existing = portOverrides.get(portKey) ?? {};
      portOverrides.set(portKey, { ...existing, behavior });
    },
    setDelay: (delayMs, portKey) => {
      const normalized = validateDelayMs(delayMs);
      if (portKey === undefined) {
        globalDelayMs = normalized;
        return;
      }
      const existing = portOverrides.get(portKey) ?? {};
      portOverrides.set(portKey, { ...existing, delayMs: normalized });
    },
  };
}
