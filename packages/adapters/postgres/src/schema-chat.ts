import type { AiExecution, ChatSseToolStatusEvent } from "@stajz/contracts";
import { boolean, char, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { departments, users } from "./schema.js";
import { faqCorrections } from "./schema-knowledge.js";
import { academicTerms, knowledgeChunks, knowledgeVersions } from "./schema-shared.js";

// Tablo kısıtlarının ve append-only tetikleyicilerinin tek kaynağı migrations/0005_chat.sql ve 0007_chat_p02.sql dosyalarıdır.

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const chatThreads = pgTable("chat_threads", {
  id: uuid("id").primaryKey(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  termId: uuid("term_id").notNull().references(() => academicTerms.id),
  title: varchar("title", { length: 200 }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const chatMessages = pgTable("chat_messages", {
  id: uuid("id").primaryKey(),
  threadId: uuid("thread_id").notNull().references(() => chatThreads.id),
  role: varchar("role", { length: 20, enum: ["user", "assistant"] }).notNull(),
  content: text("content").notNull(),
  uncertaintyFlag: boolean("uncertainty_flag").notNull().default(false),
  uncertaintyReason: varchar("uncertainty_reason", { length: 80 }),
  toolNamesUsed: text("tool_names_used").array().notNull(),
  aiExecution: jsonb("ai_execution").$type<AiExecution | null>(),
  createdAt: createdAt(),
});

export const citations = pgTable("citations", {
  id: uuid("id").primaryKey(),
  messageId: uuid("message_id").notNull().references(() => chatMessages.id),
  knowledgeVersionId: uuid("knowledge_version_id").notNull().references(() => knowledgeVersions.id),
  knowledgeChunkId: uuid("knowledge_chunk_id").references(() => knowledgeChunks.id),
  sourceTitle: varchar("source_title", { length: 300 }).notNull(),
  sourceVersion: integer("source_version").notNull(),
  pageOrSectionRef: varchar("page_or_section_ref", { length: 200 }).notNull(),
  createdAt: createdAt(),
});

export const chatFeedback = pgTable("chat_feedback", {
  id: uuid("id").primaryKey(),
  messageId: uuid("message_id").notNull().references(() => chatMessages.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  reason: varchar("reason", { length: 40, enum: ["wrong", "missing_source", "unanswered"] }).notNull(),
  note: text("note"),
  queuedForReview: boolean("queued_for_review").notNull().default(false),
  queueStatus: varchar("queue_status", { length: 24, enum: ["open", "resolved"] }).notNull().default("open"),
  containsPersonalTool: boolean("contains_personal_tool").notNull().default(false),
  piiWarning: boolean("pii_warning").notNull().default(true),
  resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id),
  resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  resolvedFaqCorrectionId: uuid("resolved_faq_correction_id").references(() => faqCorrections.id),
  createdAt: createdAt(),
});

export const toolCallAudits = pgTable("tool_call_audits", {
  id: uuid("id").primaryKey(),
  threadId: uuid("thread_id").notNull().references(() => chatThreads.id),
  messageId: uuid("message_id"),
  toolName: varchar("tool_name", { length: 120 }).notNull(),
  sessionUserId: uuid("session_user_id").notNull().references(() => users.id),
  decision: varchar("decision", { length: 20, enum: ["allowed", "denied"] }).notNull(),
  policyReason: varchar("policy_reason", { length: 120 }).notNull(),
  createdAt: createdAt(),
});

export const chatTurns = pgTable("chat_turns", {
  id: uuid("id").primaryKey(),
  threadId: uuid("thread_id").notNull().references(() => chatThreads.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
  requestHash: char("request_hash", { length: 64 }).notNull(),
  status: varchar("status", { length: 24, enum: ["in_progress", "completed", "failed"] }).notNull(),
  lockToken: uuid("lock_token"),
  lockExpiresAt: timestamp("lock_expires_at", { withTimezone: true, mode: "date" }),
  userMessageId: uuid("user_message_id").references(() => chatMessages.id),
  assistantMessageId: uuid("assistant_message_id").references(() => chatMessages.id),
  toolStatusEvents: jsonb("tool_status_events").$type<ChatSseToolStatusEvent[]>().notNull(),
  errorPayload: jsonb("error_payload").$type<Record<string, unknown> | null>(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
});
