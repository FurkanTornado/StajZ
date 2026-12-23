import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

// Mirrors AiExecutionSchema in ./index.ts without introducing a runtime circular import.
const ChatAiExecutionSchema = Type.Object(
  {
    mode: Type.Union([Type.Literal("mock"), Type.Literal("local"), Type.Literal("hosted"), Type.Literal("disabled")]),
    isMock: Type.Boolean(),
    providerId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    modelId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    modelVersion: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    taskProfileId: Type.String({ minLength: 1 }),
    taskProfileVersion: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const ChatMessageRoleSchema = Type.Union([
  Type.Literal("user"),
  Type.Literal("assistant"),
]);
export type ChatMessageRole = Static<typeof ChatMessageRoleSchema>;

export const ChatUncertaintyReasonSchema = Type.Union([
  Type.Literal("no_source"),
  Type.Literal("conflicting_sources"),
  Type.Literal("out_of_scope"),
  Type.Literal("personal_tools_unavailable"),
  Type.Literal("unverified_model_output"),
  Type.Literal("model_uncertain"),
]);
export type ChatUncertaintyReason = Static<typeof ChatUncertaintyReasonSchema>;

export const ChatFeedbackReasonSchema = Type.Union([
  Type.Literal("wrong"),
  Type.Literal("missing_source"),
  Type.Literal("unanswered"),
]);
export type ChatFeedbackReason = Static<typeof ChatFeedbackReasonSchema>;

export const ChatCitationSchema = Type.Object(
  {
    knowledgeVersionId: Type.String({ minLength: 1 }),
    knowledgeChunkId: Type.Optional(Type.String({ minLength: 1 })),
    title: Type.String({ minLength: 1 }),
    version: Type.Integer({ minimum: 1 }),
    pageOrSectionRef: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type ChatCitation = Static<typeof ChatCitationSchema>;

export const ChatThreadSummarySchema = Type.Object(
  {
    threadId: Type.String({ minLength: 1 }),
    title: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    departmentId: Type.String({ minLength: 1 }),
    termId: Type.String({ minLength: 1 }),
    updatedAt: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type ChatThreadSummary = Static<typeof ChatThreadSummarySchema>;

export const ChatThreadListResponseSchema = Type.Object(
  {
    items: Type.Array(ChatThreadSummarySchema),
    nextCursor: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    hasMore: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ChatThreadListResponse = Static<typeof ChatThreadListResponseSchema>;

export const CreateChatThreadBodySchema = Type.Object(
  {
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type CreateChatThreadBody = Static<typeof CreateChatThreadBodySchema>;

export const CreateChatThreadResponseSchema = Type.Object(
  {
    threadId: Type.String({ minLength: 1 }),
    title: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    departmentId: Type.String({ minLength: 1 }),
    termId: Type.String({ minLength: 1 }),
    createdAt: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type CreateChatThreadResponse = Static<typeof CreateChatThreadResponseSchema>;

export const ChatMessageItemSchema = Type.Object(
  {
    messageId: Type.String({ minLength: 1 }),
    role: ChatMessageRoleSchema,
    content: Type.String({ minLength: 1 }),
    citations: Type.Array(ChatCitationSchema),
    uncertaintyFlag: Type.Boolean(),
    uncertaintyReason: Type.Union([ChatUncertaintyReasonSchema, Type.Null()]),
    toolNamesUsed: Type.Array(Type.String({ minLength: 1 })),
    aiExecution: Type.Union([ChatAiExecutionSchema, Type.Null()]),
    createdAt: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type ChatMessageItem = Static<typeof ChatMessageItemSchema>;

export const ChatMessageListResponseSchema = Type.Object(
  {
    items: Type.Array(ChatMessageItemSchema),
    nextCursor: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    hasMore: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ChatMessageListResponse = Static<typeof ChatMessageListResponseSchema>;

export const SendChatMessageBodySchema = Type.Object(
  {
    content: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type SendChatMessageBody = Static<typeof SendChatMessageBodySchema>;

export const CreateChatFeedbackBodySchema = Type.Object(
  {
    reason: ChatFeedbackReasonSchema,
    note: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);
export type CreateChatFeedbackBody = Static<typeof CreateChatFeedbackBodySchema>;

export const CreateChatFeedbackResponseSchema = Type.Object(
  {
    feedbackId: Type.String({ minLength: 1 }),
    queuedForReview: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type CreateChatFeedbackResponse = Static<typeof CreateChatFeedbackResponseSchema>;

export const ChatSseMetaEventSchema = Type.Object(
  {
    messageId: Type.String({ minLength: 1 }),
    threadId: Type.String({ minLength: 1 }),
    aiExecution: Type.Union([ChatAiExecutionSchema, Type.Null()]),
  },
  { additionalProperties: false },
);
export type ChatSseMetaEvent = Static<typeof ChatSseMetaEventSchema>;

export const ChatSseDeltaEventSchema = Type.Object(
  {
    text: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type ChatSseDeltaEvent = Static<typeof ChatSseDeltaEventSchema>;

export const ChatSseUncertaintyEventSchema = Type.Object(
  {
    reason: ChatUncertaintyReasonSchema,
    message: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type ChatSseUncertaintyEvent = Static<typeof ChatSseUncertaintyEventSchema>;

export const ChatSseDoneEventSchema = Type.Object(
  {
    messageId: Type.String({ minLength: 1 }),
    uncertaintyFlag: Type.Boolean(),
    uncertaintyReason: Type.Union([ChatUncertaintyReasonSchema, Type.Null()]),
    aiExecution: ChatAiExecutionSchema,
  },
  { additionalProperties: false },
);
export type ChatSseDoneEvent = Static<typeof ChatSseDoneEventSchema>;

export const ChatSseErrorEventSchema = Type.Object(
  {
    code: Type.String({ pattern: "^[A-Z][A-Z0-9_]*$" }),
    message: Type.String({ minLength: 1 }),
    retryable: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ChatSseErrorEvent = Static<typeof ChatSseErrorEventSchema>;
