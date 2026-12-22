import type {
  AiExecution,
  ChatCitation,
  ChatFeedbackReason,
  ChatMessageRole,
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
  readonly reason: ChatFeedbackReason;
  readonly note: string | null;
  readonly queuedForReview: boolean;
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
  readonly role: ChatMessageRole;
};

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
    readonly reason: ChatFeedbackReason;
    readonly note: string | null;
    readonly createdAt: Date;
  }): Promise<ChatFeedbackRecord>;
}
