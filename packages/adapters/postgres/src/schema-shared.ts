import { sql } from "drizzle-orm";
import { boolean, char, date, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { departments, institutions, users } from "./schema.js";

// Tablo kısıtlarının tek kaynağı migrations/0002_shared_base.sql dosyasıdır.

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const academicTerms = pgTable("academic_terms", {
  id: uuid("id").primaryKey(),
  institutionId: uuid("institution_id").notNull().references(() => institutions.id),
  code: varchar("code", { length: 80 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  startsAt: date("starts_at", { mode: "string" }).notNull(),
  endsAt: date("ends_at", { mode: "string" }).notNull(),
  active: boolean("active").notNull().default(false),
});

export const policyProfiles = pgTable("policy_profiles", {
  id: uuid("id").primaryKey(),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  code: varchar("code", { length: 80 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
});

export const policyVersions = pgTable("policy_versions", {
  id: uuid("id").primaryKey(),
  policyProfileId: uuid("policy_profile_id").notNull().references(() => policyProfiles.id),
  version: integer("version").notNull(),
  sourceRef: varchar("source_ref", { length: 500 }).notNull(),
  isInstitutionVerified: boolean("is_institution_verified").notNull().default(false),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
});

export const ruleSetVersions = pgTable("rule_set_versions", {
  id: uuid("id").primaryKey(),
  policyVersionId: uuid("policy_version_id").notNull().references(() => policyVersions.id),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  termId: uuid("term_id").notNull().references(() => academicTerms.id),
  internshipType: varchar("internship_type", { length: 80 }).notNull(),
  version: integer("version").notNull(),
  status: varchar("status", { length: 20, enum: ["draft", "active", "archived"] }).notNull().default("draft"),
  isActive: boolean("is_active").generatedAlwaysAs(sql`status = 'active'`),
  acceptedDocumentTypes: text("accepted_document_types").array().notNull(),
  isInstitutionVerified: boolean("is_institution_verified").notNull().default(false),
  sourceRef: varchar("source_ref", { length: 500 }).notNull(),
  revision: integer("revision").notNull().default(1),
  createdAt: createdAt(),
});

export const calendarRules = pgTable("calendar_rules", {
  id: uuid("id").primaryKey(),
  ruleSetVersionId: uuid("rule_set_version_id").notNull().references(() => ruleSetVersions.id),
  parameterKey: varchar("parameter_key", { length: 80 }).notNull(),
  value: varchar("value", { length: 200 }).notNull(),
  unit: varchar("unit", { length: 40 }).notNull(),
});

export const academicCalendars = pgTable("academic_calendars", {
  id: uuid("id").primaryKey(),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  termId: uuid("term_id").notNull().references(() => academicTerms.id),
  version: integer("version").notNull().default(1),
});

export const academicCalendarEvents = pgTable("academic_calendar_events", {
  id: uuid("id").primaryKey(),
  calendarId: uuid("calendar_id").notNull().references(() => academicCalendars.id),
  eventType: varchar("event_type", { length: 80 }).notNull(),
  label: varchar("label", { length: 200 }).notNull(),
  eventDate: date("event_date", { mode: "string" }),
  isPublished: boolean("is_published").notNull().default(false),
  publishedAt: timestamp("published_at", { withTimezone: true, mode: "date" }),
  sourceRef: varchar("source_ref", { length: 500 }),
});

export const knowledgeDocuments = pgTable("knowledge_documents", {
  id: uuid("id").primaryKey(),
  institutionId: uuid("institution_id").notNull().references(() => institutions.id),
  departmentId: uuid("department_id").references(() => departments.id),
  termId: uuid("term_id").references(() => academicTerms.id),
  docType: varchar("doc_type", { length: 80 }).notNull(),
  title: varchar("title", { length: 300 }).notNull(),
  createdAt: createdAt(),
});

export const knowledgeVersions = pgTable("knowledge_versions", {
  id: uuid("id").primaryKey(),
  knowledgeDocumentId: uuid("knowledge_document_id").notNull().references(() => knowledgeDocuments.id),
  version: integer("version").notNull(),
  status: varchar("status", { length: 20, enum: ["draft", "published", "archived"] }).notNull().default("draft"),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
  sourceRef: varchar("source_ref", { length: 500 }).notNull(),
  isInstitutionVerified: boolean("is_institution_verified").notNull().default(false),
  revision: integer("revision").notNull().default(1),
  createdAt: createdAt(),
});

export const knowledgeChunks = pgTable("knowledge_chunks", {
  id: uuid("id").primaryKey(),
  knowledgeVersionId: uuid("knowledge_version_id").notNull().references(() => knowledgeVersions.id),
  position: integer("position").notNull(),
  pageOrSectionRef: varchar("page_or_section_ref", { length: 200 }).notNull(),
  contentText: text("content_text").notNull(),
});

export const idempotencyRecords = pgTable("idempotency_records", {
  id: uuid("id").primaryKey(),
  scopeUserId: uuid("scope_user_id").notNull().references(() => users.id),
  endpointKey: varchar("endpoint_key", { length: 200 }).notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 200 }).notNull(),
  requestHash: char("request_hash", { length: 64 }).notNull(),
  responseStatus: integer("response_status").notNull(),
  responseBody: jsonb("response_body").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: createdAt(),
});
