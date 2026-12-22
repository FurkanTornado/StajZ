import type { AiExecution } from "@stajz/contracts";
import { boolean, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { departments, users } from "./schema.js";
import { academicTerms, knowledgeChunks, knowledgeVersions } from "./schema-shared.js";

// Tablo kısıtlarının ve append-only tetikleyicilerinin tek kaynağı migrations/0005_chat.sql dosyasıdır.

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
  reason: varchar("reason", { length: 40, enum: ["wrong", "missing_source", "unanswered"] }).notNull(),
  note: text("note"),
  queuedForReview: boolean("queued_for_review").notNull().default(false),
  createdAt: createdAt(),
});
