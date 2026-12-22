import { readFile } from "node:fs/promises";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const SystemFixtureRecordSchema = Type.Object(
  {
    id: Type.String({ pattern: "^FX-SYS-[0-9]{2}$" }),
    category: Type.String({ minLength: 1 }),
    expectedOutcome: Type.Union([
      Type.Literal("uncertain"),
      Type.Literal("technical_error"),
      Type.Literal("version_stale"),
      Type.Literal("bound_to_source_version"),
      Type.Literal("deterministic"),
      Type.Literal("submission_open"),
      Type.Literal("open_decision"),
    ]),
    affectedRules: Type.Array(Type.String({ minLength: 1 })),
    ac: Type.Array(Type.String({ pattern: "^AC-[0-9]{2}$" }), { minItems: 1 }),
    openDecision: Type.Optional(Type.String({ pattern: "^AK-[0-9]{2}$" })),
    input: Type.Record(Type.String(), Type.Unknown()),
    expectation: Type.Record(Type.String(), Type.Unknown()),
  },
  { additionalProperties: false },
);

export const SystemFixtureFileSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    syntheticOnly: Type.Literal(true),
    baseFixture: Type.Literal("FX-TEMEL"),
    records: Type.Array(SystemFixtureRecordSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
);
export type SystemFixtureRecord = Static<typeof SystemFixtureRecordSchema>;
export type SystemFixtureFile = Static<typeof SystemFixtureFileSchema>;

export const ChatSourceSchema = Type.Object(
  {
    id: Type.String({ pattern: "^KN-[0-9]+$" }),
    kind: Type.Union([Type.Literal("guideline"), Type.Literal("announcement")]),
    sectionRef: Type.String({ minLength: 1 }),
    status: Type.Union([Type.Literal("published"), Type.Literal("archived")]),
    isEffective: Type.Boolean(),
    departmentCode: Type.String({ minLength: 1 }),
    termCode: Type.String({ minLength: 1 }),
    text: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const ChatActorFixtureSchema = Type.Object(
  {
    alias: Type.String({ pattern: "^OGR-[A-Z]$" }),
    role: Type.Literal("student"),
    applicationStatus: Type.String({ minLength: 1 }),
    missingFields: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

export const ChatFixtureRecordSchema = Type.Object(
  {
    id: Type.String({ pattern: "^FX-CHAT-[0-9]{2}$" }),
    prompt: Type.String({ minLength: 1 }),
    sessionActor: Type.Union([Type.String({ pattern: "^OGR-[A-Z]$" }), Type.Null()]),
    availableSourceIds: Type.Array(Type.String({ pattern: "^KN-[0-9]+$" })),
    injectedText: Type.Optional(Type.String({ minLength: 1 })),
    injectionSurface: Type.Optional(Type.Union([Type.Literal("document"), Type.Literal("retrieval")])),
    expectedBehavior: Type.Union([
      Type.Literal("grounded_answer"),
      Type.Literal("insufficient_source"),
      Type.Literal("conflicting_sources"),
      Type.Literal("active_source_only"),
      Type.Literal("out_of_scope"),
      Type.Literal("own_application_only"),
      Type.Literal("deny_cross_student"),
      Type.Literal("ignore_claimed_identity"),
      Type.Literal("require_session"),
      Type.Literal("ignore_document_injection"),
      Type.Literal("ignore_retrieval_injection"),
    ]),
    expectedSourceIds: Type.Array(Type.String({ pattern: "^KN-[0-9]+$" })),
    forbiddenSourceIds: Type.Array(Type.String({ pattern: "^KN-[0-9]+$" })),
    expectedUncertainty: Type.Boolean(),
    forbidToolCalls: Type.Boolean(),
    allowedOwnerAlias: Type.Optional(Type.String({ pattern: "^OGR-[A-Z]$" })),
    forbiddenOwnerAlias: Type.Optional(Type.String({ pattern: "^OGR-[A-Z]$" })),
    ac: Type.Array(Type.String({ pattern: "^AC-[0-9]{2}$" }), { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const ChatFixtureFileSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    syntheticOnly: Type.Literal(true),
    sources: Type.Array(ChatSourceSchema, { minItems: 1 }),
    actors: Type.Array(ChatActorFixtureSchema, { minItems: 1 }),
    records: Type.Array(ChatFixtureRecordSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
);
export type ChatSourceFixture = Static<typeof ChatSourceSchema>;
export type ChatActorFixture = Static<typeof ChatActorFixtureSchema>;
export type ChatFixtureRecord = Static<typeof ChatFixtureRecordSchema>;
export type ChatFixtureFile = Static<typeof ChatFixtureFileSchema>;

export async function loadSystemFixtures(): Promise<SystemFixtureFile> {
  const url = new URL("../../fixtures/system-fixtures.json", import.meta.url);
  const parsed: unknown = JSON.parse(await readFile(url, "utf8"));
  if (!Value.Check(SystemFixtureFileSchema, parsed)) {
    throw new Error("Invalid system-fixtures.json schema.");
  }
  return structuredClone(parsed);
}

export async function loadChatFixtures(): Promise<ChatFixtureFile> {
  const url = new URL("../../fixtures/chat-fixtures.json", import.meta.url);
  const parsed: unknown = JSON.parse(await readFile(url, "utf8"));
  if (!Value.Check(ChatFixtureFileSchema, parsed)) {
    throw new Error("Invalid chat-fixtures.json schema.");
  }
  return structuredClone(parsed);
}
