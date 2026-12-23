import { sql } from "drizzle-orm";
import { boolean, char, check, index, integer, jsonb, pgEnum, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

export const identityRole = pgEnum("identity_role", ["student", "commission", "admin"]);

export const institutions = pgTable("institutions", {
  id: uuid("id").primaryKey(),
  code: varchar("code", { length: 80 }).notNull().unique(),
  name: varchar("name", { length: 200 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const departments = pgTable("departments", {
  id: uuid("id").primaryKey(),
  institutionId: uuid("institution_id").notNull().references(() => institutions.id, { onDelete: "restrict" }),
  code: varchar("code", { length: 80 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (table) => [uniqueIndex("departments_institution_code_uq").on(table.institutionId, table.code)]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  accountHandle: varchar("account_handle", { length: 100 }).notNull().unique(),
  displayName: varchar("display_name", { length: 200 }).notNull(),
  isSynthetic: boolean("is_synthetic").notNull().default(false),
  active: boolean("active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const roleAssignments = pgTable("role_assignments", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: identityRole("role").notNull(),
  departmentId: uuid("department_id").references(() => departments.id, { onDelete: "restrict" }),
}, (table) => [
  uniqueIndex("role_assignments_global_uq").on(table.userId, table.role).where(sql`${table.departmentId} IS NULL`),
  uniqueIndex("role_assignments_department_uq").on(table.userId, table.role, table.departmentId).where(sql`${table.departmentId} IS NOT NULL`),
  check("role_assignments_department_scope_ck", sql`(${table.role} = 'admin' AND ${table.departmentId} IS NULL) OR (${table.role} IN ('student', 'commission') AND ${table.departmentId} IS NOT NULL)`),
]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
  csrfTokenHash: char("csrf_token_hash", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (table) => [index("sessions_user_expiry_idx").on(table.userId, table.expiresAt)]);

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey(),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "restrict" }),
  actorRole: varchar("actor_role", { length: 20 }).$type<"student" | "commission" | "admin" | "system">().notNull(),
  action: varchar("action", { length: 100 }).notNull(),
  targetType: varchar("target_type", { length: 100 }).notNull(),
  targetId: varchar("target_id", { length: 200 }).notNull(),
  departmentId: uuid("department_id").references(() => departments.id, { onDelete: "restrict" }),
  requestId: varchar("request_id", { length: 128 }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (table) => [index("audit_events_created_at_idx").on(table.createdAt)]);
