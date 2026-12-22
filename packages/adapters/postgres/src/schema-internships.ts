import { date, integer, jsonb, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { departments, identityRole, users } from "./schema.js";
import { academicTerms, policyVersions, ruleSetVersions } from "./schema-shared.js";

export const studentProfiles = pgTable("student_profiles", {
  userId: uuid("user_id").primaryKey().references(() => users.id),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  studentNumber: varchar("student_number", { length: 80 }).notNull(),
  contactEmail: varchar("contact_email", { length: 254 }).notNull(),
  phone: varchar("phone", { length: 40 }),
  version: integer("version").notNull().default(1),
});
export const companies = pgTable("companies", {
  id: uuid("id").primaryKey(), name: varchar("name", { length: 200 }).notNull(),
  sector: varchar("sector", { length: 200 }), city: varchar("city", { length: 100 }),
  taxRefMasked: varchar("tax_ref_masked", { length: 80 }),
});
export const internshipApplications = pgTable("internship_applications", {
  id: uuid("id").primaryKey(), studentId: uuid("student_id").notNull().references(() => studentProfiles.userId),
  departmentId: uuid("department_id").notNull().references(() => departments.id),
  termId: uuid("term_id").notNull().references(() => academicTerms.id),
  companyId: uuid("company_id").references(() => companies.id), companyDraft: jsonb("company_draft"),
  policyVersionId: uuid("policy_version_id").notNull().references(() => policyVersions.id),
  ruleSetVersionId: uuid("rule_set_version_id").notNull().references(() => ruleSetVersions.id),
  internshipType: varchar("internship_type", { length: 200 }).notNull(),
  status: varchar("status", { length: 32 }).notNull(), version: integer("version").notNull().default(1),
  plannedStartDate: date("planned_start_date", { mode: "string" }), plannedEndDate: date("planned_end_date", { mode: "string" }),
  aiWarningAcknowledgedAt: timestamp("ai_warning_acknowledged_at", { withTimezone: true }),
  submittedAt: timestamp("submitted_at", { withTimezone: true }), cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const applicationStatusEvents = pgTable("application_status_events", {
  id: uuid("id").primaryKey(), applicationId: uuid("application_id").notNull().references(() => internshipApplications.id),
  transitionId: varchar("transition_id", { length: 3 }).notNull(),
  fromStatus: varchar("from_status", { length: 32 }), toStatus: varchar("to_status", { length: 32 }).notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id), actorRole: identityRole("actor_role").notNull(),
  reason: varchar("reason", { length: 1000 }), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
