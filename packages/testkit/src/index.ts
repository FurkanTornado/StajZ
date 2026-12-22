import type { AiPorts, TaskProfile } from "@stajz/ai-core";
import type { Finding, TextExtractionResult } from "@stajz/contracts";
import { evaluateRule, type RuleContext, type RuleInput, type RuleValues } from "@stajz/rules";
import { fixtureContext } from "./fixtures/rule-fixtures.js";
import { createConfigurableMockAiPorts, type MockBehavior } from "./mocks/mock-ai-ports.js";

export type { MockBehavior } from "./mocks/mock-ai-ports.js";
export {
  createConfigurableMockAiPorts,
  defaultMockCapabilities,
  type AiPortKey,
  type MockAiCallRecord,
  type MockAiPortsController,
  type MockAiPortsOptions,
  type MockPortCallConfig,
  type MockScenarioHandlers,
} from "./mocks/mock-ai-ports.js";
export {
  createDeferred,
  DEFAULT_SYNTHETIC_NOW_ISO,
  FakeClock,
  type Clock,
  type Deferred,
} from "./mocks/clock.js";
export {
  installNetworkGuard,
  NetworkAccessBlockedError,
  withNetworkGuard,
  type NetworkAttempt,
  type NetworkGuardHandle,
} from "./mocks/network-guard.js";
export {
  InMemoryObjectStore,
  ObjectStoreError,
  type ObjectStoreBehavior,
  type ObjectStoreOperation,
  type ObjectStorePort,
  type PutObjectInput,
  type StoredObject,
  type StoredObjectMeta,
} from "./mocks/object-store.js";
export {
  InMemoryJobQueue,
  type ClaimedJobHandle,
  type EnqueueJobInput,
  type EnqueueJobResult,
  type JobEvent,
  type JobHandler,
  type QueuedJob,
} from "./mocks/job-queue.js";
export {
  MockMalwareScanner,
  SYNTHETIC_MALWARE_MARKER,
  type MalwareScanCall,
  type MalwareScanInput,
  type MalwareScannerBehavior,
  type MalwareScannerPort,
  type MalwareScanResult,
} from "./mocks/malware-scanner.js";
export {
  assertValidTestDatabaseName,
  buildTestDatabaseName,
  TEST_DB_PREFIX,
  TestDatabaseGuardError,
  TestDatabaseHelper,
  type DatabaseCliCommand,
  type DatabaseCommandOutput,
  type DatabaseCommandRunner,
  type TestDatabaseConnection,
  type TestDatabaseHandle,
  type TestDatabaseHelperOptions,
} from "./db/test-database.js";
export {
  createSyntheticScenario,
  SYNTHETIC_IDS,
  type ScenarioApplicationStatus,
  type ScenarioRole,
  type SyntheticActor,
  type SyntheticAnalysisRun,
  type SyntheticApplication,
  type SyntheticDepartment,
  type SyntheticDocumentVersion,
  type SyntheticScenarioDataset,
} from "./scenarios/synthetic-scenarios.js";
export {
  VersionedAnalysisHarness,
  type AnalysisJobPayload,
  type VersionRecord,
} from "./scenarios/versioned-analysis.js";
export {
  ChatActorFixtureSchema,
  ChatFixtureFileSchema,
  ChatFixtureRecordSchema,
  ChatSourceSchema,
  loadChatFixtures,
  loadSystemFixtures,
  SystemFixtureFileSchema,
  SystemFixtureRecordSchema,
  type ChatActorFixture,
  type ChatFixtureFile,
  type ChatFixtureRecord,
  type ChatSourceFixture,
  type SystemFixtureFile,
  type SystemFixtureRecord,
} from "./fixtures/system-chat-fixtures.js";

export function createMockAiPorts(behavior: MockBehavior = "success"): AiPorts {
  return createConfigurableMockAiPorts({ behavior }).ports;
}

export interface PortContractCase {
  readonly name: string;
  readonly taskType: TaskProfile["taskType"];
  readonly portKey: keyof AiPorts;
  readonly invoke: (ports: AiPorts, profile: TaskProfile) => Promise<unknown>;
  readonly outcomeStatus: (value: unknown) => "pass" | "uncertain" | "technical_error";
}

export const portContractCases: readonly PortContractCase[] = [
  {
    name: "ChatCompletionPort",
    taskType: "chat",
    portKey: "chat",
    invoke: (ports, profile) => ports.chat.complete({ prompt: "Sentetik soru" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "StructuredExtractionPort",
    taskType: "structured_extraction",
    portKey: "extraction",
    invoke: (ports, profile) => ports.extraction.extract({ text: "studentNumber=202313709999", schemaId: "student-number-v1" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "VisionReviewPort",
    taskType: "vision_review",
    portKey: "vision",
    invoke: (ports, profile) => ports.vision.review({ document: { id: "mock-document", version: 1 }, page: 1, instruction: "Sentetik inceleme" }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "EmbeddingPort",
    taskType: "embedding",
    portKey: "embedding",
    invoke: (ports, profile) => ports.embedding.embed({ texts: ["Sentetik metin"] }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "RerankingPort",
    taskType: "reranking",
    portKey: "reranking",
    invoke: (ports, profile) => ports.reranking.rerank({ query: "Sentetik sorgu", candidates: [{ id: "candidate-1", text: "Sentetik aday" }] }, profile),
    outcomeStatus: (value) => (value as { status: "pass" | "uncertain" | "technical_error" }).status,
  },
  {
    name: "OcrPort",
    taskType: "ocr",
    portKey: "ocr",
    invoke: (ports, profile) => ports.ocr.recognize({ document: { id: "mock-document", type: "pdf", version: 1 } }, profile),
    outcomeStatus: (value) => {
      const status = (value as TextExtractionResult).status;
      return status === "success" ? "pass" : status;
    },
  },
];

export function makeTaskProfile(taskType: TaskProfile["taskType"], dataClass: TaskProfile["dataClass"] = "personal"): TaskProfile {
  return {
    id: `test-${taskType}`,
    version: "1",
    providerId: "mock",
    modelId: "mock-model",
    endpointProfileId: "mock-endpoint",
    taskType,
    dataClass,
    requiredCapability: taskType,
    timeoutMs: 5000,
    maxInputTokens: 1000,
    maxOutputTokens: 500,
    allowExternalProcessing: false,
  };
}

const fieldKeys = new Map<string, keyof RuleValues>([
  ["student.email", "studentEmail"],
  ["student.phone", "studentPhone"],
]);

export function extractFieldsFromPlainText(text: string): Partial<RuleValues> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const splitAt = line.indexOf("=");
    if (splitAt < 1) continue;
    const field = fieldKeys.get(line.slice(0, splitAt).trim());
    if (field !== undefined) fields[field] = line.slice(splitAt + 1).trim();
  }
  return fields as Partial<RuleValues>;
}

export function runPlainTextFixture(text: string, context: RuleContext = fixtureContext): { fields: Partial<RuleValues>; finding: Finding } {
  const fields = extractFieldsFromPlainText(text);
  const input: RuleInput = { values: fields };
  return { fields, finding: evaluateRule("EK1-04", input, context) };
}
