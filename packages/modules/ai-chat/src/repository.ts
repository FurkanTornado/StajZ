import type {
  AiExecution,
  ChatCitation,
  ChatFeedbackQueueItem,
  ChatFeedbackQueueStatus,
  ChatFeedbackReason,
  ChatMessageRole,
  ChatSseToolStatusEvent,
  ChatUncertaintyReason,
} from "@stajz/contracts";

export type ChatThreadRecord = {
  readonly threadId: string;
  readonly ownerUserId: string;
  readonly institutionId: string;
  readonly departmentId: string;
  readonly termId: string;
  readonly title: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ChatMessageRecord = {
  readonly messageId: string;
  readonly threadId: string;
  readonly role: ChatMessageRole;
  readonly content: string;
  readonly citations: readonly ChatCitation[];
  readonly uncertaintyFlag: boolean;
  readonly uncertaintyReason: ChatUncertaintyReason | null;
  readonly toolNamesUsed: readonly string[];
  readonly aiExecution: AiExecution | null;
  readonly createdAt: Date;
};

export type ChatFeedbackRecord = {
  readonly feedbackId: string;
  readonly messageId: string;
  readonly userId: string;
  readonly departmentId: string;
  readonly reason: ChatFeedbackReason;
  readonly note: string | null;
  readonly queuedForReview: boolean;
  readonly queueStatus: ChatFeedbackQueueStatus;
  readonly containsPersonalTool: boolean;
  readonly createdAt: Date;
};

export type ChatScopeResolution = {
  readonly institutionId: string;
  readonly departmentId: string;
  readonly termId: string;
};

export type PaginatedResult<T> = {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
};

export type AppendChatMessageInput = {
  readonly messageId: string;
  readonly threadId: string;
  readonly role: ChatMessageRole;
  readonly content: string;
  readonly citations: readonly ChatCitation[];
  readonly uncertaintyFlag: boolean;
  readonly uncertaintyReason: ChatUncertaintyReason | null;
  readonly toolNamesUsed: readonly string[];
  readonly aiExecution: AiExecution | null;
  readonly createdAt: Date;
};

export type MessageOwnershipInfo = {
  readonly messageId: string;
  readonly threadId: string;
  readonly ownerUserId: string;
  readonly departmentId: string;
  readonly role: ChatMessageRole;
  readonly toolNamesUsed: readonly string[];
};

export type BeginChatTurnInput = {
  readonly turnId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly userMessageId: string;
  readonly userContent: string;
  readonly lockToken: string;
  readonly lockExpiresAt: Date;
  readonly now: Date;
};

export type BeginChatTurnResult =
  | {
      readonly kind: "started";
      readonly turnId: string;
      readonly lockToken: string;
      readonly userMessageId: string;
      readonly userCreatedAt: Date;
      readonly resumed: boolean;
    }
  | {
      readonly kind: "replay";
      readonly assistantMessage: ChatMessageRecord;
      readonly toolStatusEvents: readonly ChatSseToolStatusEvent[];
    }
  | { readonly kind: "key_reused" }
  | { readonly kind: "in_progress" };

export type CompleteChatTurnInput = {
  readonly turnId: string;
  readonly lockToken: string;
  readonly assistantMessage: AppendChatMessageInput;
  readonly toolStatusEvents: readonly ChatSseToolStatusEvent[];
  readonly now: Date;
};

export type FailChatTurnInput = {
  readonly turnId: string;
  readonly lockToken: string;
  readonly errorPayload: Record<string, unknown> | null;
  readonly now: Date;
};

export type ResolveFeedbackQueueInput = {
  readonly feedbackId: string;
  readonly allowedDepartmentIds: readonly string[];
  readonly actorUserId: string;
  readonly questionNormalized: string;
  readonly correctedAnswer: string;
  readonly sourceKnowledgeVersionId: string | null;
  readonly publish: boolean;
  readonly requestId: string;
  readonly now: Date;
};

export type ResolveFeedbackQueueResult =
  | {
      readonly kind: "resolved";
      readonly feedbackId: string;
      readonly faqCorrectionId: string;
      readonly status: "draft" | "published";
      readonly version: number;
      readonly resolvedAt: Date;
      readonly retrievalIndexUpdated: boolean;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "already_resolved" }
  | { readonly kind: "invalid_source_version" };

export interface ChatRepositoryPort {
  resolveScopeForDepartment(departmentId: string): Promise<ChatScopeResolution | null>;
  listThreads(input: {
    readonly ownerUserId: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatThreadRecord>>;
  createThread(input: {
    readonly threadId: string;
    readonly ownerUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly title: string | null;
    readonly now: Date;
  }): Promise<ChatThreadRecord>;
  findThreadById(threadId: string): Promise<ChatThreadRecord | null>;
  listMessages(input: {
    readonly threadId: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatMessageRecord>>;
  appendMessage(input: AppendChatMessageInput): Promise<ChatMessageRecord>;
  findMessageOwnership(messageId: string): Promise<MessageOwnershipInfo | null>;
  createFeedback(input: {
    readonly feedbackId: string;
    readonly messageId: string;
    readonly userId: string;
    readonly departmentId: string;
    readonly containsPersonalTool: boolean;
    readonly reason: ChatFeedbackReason;
    readonly note: string | null;
    readonly createdAt: Date;
  }): Promise<ChatFeedbackRecord>;
  beginTurn(input: BeginChatTurnInput): Promise<BeginChatTurnResult>;
  renewTurnLock(input: {
    readonly turnId: string;
    readonly lockToken: string;
    readonly lockExpiresAt: Date;
    readonly now: Date;
  }): Promise<boolean>;
  completeTurn(input: CompleteChatTurnInput): Promise<boolean>;
  failTurn(input: FailChatTurnInput): Promise<void>;
  listFeedbackQueue(input: {
    readonly departmentIds: readonly string[];
    readonly status?: ChatFeedbackQueueStatus;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<PaginatedResult<ChatFeedbackQueueItem>>;
  resolveFeedbackQueueItem(input: ResolveFeedbackQueueInput): Promise<ResolveFeedbackQueueResult>;
}
