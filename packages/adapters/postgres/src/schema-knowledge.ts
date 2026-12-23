import { boolean, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { departments, users } from "./schema.js";
import { knowledgeVersions } from "./schema-shared.js";

// Tablo kısıtlarının tek kaynağı migrations/0004_knowledge.sql dosyasıdır.

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const faqCorrections = pgTable("faq_corrections", {
  id: uuid("id").primaryKey(),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  questionNormalized: text("question_normalized").notNull(),
  correctedAnswer: text("corrected_answer").notNull(),
  sourceKnowledgeVersionId: uuid("source_knowledge_version_id").references(() => knowledgeVersions.id),
  piiScrubbed: boolean("pii_scrubbed").notNull().default(false),
  status: varchar("status", { length: 20, enum: ["draft", "published", "archived"] }).notNull().default("draft"),
  approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const systemSettings = pgTable("system_settings", {
  id: uuid("id").primaryKey(),
  settingKey: varchar("setting_key", { length: 100 }).notNull(),
  departmentId: uuid("department_id").references(() => departments.id),
  valueJson: jsonb("value_json").notNull(),
  version: integer("version").notNull().default(1),
  updatedByUserId: uuid("updated_by_user_id").notNull().references(() => users.id),
  updatedAt: updatedAt(),
});
