import { Type, type Static } from "@sinclair/typebox";

export const ApplicationStatusSchema = Type.Union([
  Type.Literal("TASLAK"), Type.Literal("GONDERILDI"), Type.Literal("ON_INCELEMEDE"),
  Type.Literal("KOMISYON_INCELEMESINDE"), Type.Literal("DUZELTME_ISTENDI"),
  Type.Literal("ONAYLANDI"), Type.Literal("REDDEDILDI"), Type.Literal("IPTAL_EDILDI"),
]);
export type ApplicationStatus = Static<typeof ApplicationStatusSchema>;

const shortText = Type.String({ minLength: 1, maxLength: 200 });
const dateText = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const version = Type.Integer({ minimum: 1 });
export const CompanyDraftSchema = Type.Object({
  name: Type.Optional(Type.String({ maxLength: 200 })),
  sector: Type.Optional(Type.String({ maxLength: 200 })),
  city: Type.Optional(Type.String({ maxLength: 100 })),
}, { additionalProperties: false });
export type CompanyDraft = Static<typeof CompanyDraftSchema>;
const fields = {
  companyDraft: Type.Optional(CompanyDraftSchema),
  plannedStartDate: Type.Optional(Type.Union([dateText, Type.Null()])),
  plannedEndDate: Type.Optional(Type.Union([dateText, Type.Null()])),
};
export const CreateApplicationSchema = Type.Object({
  termId: Type.String({ pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }),
  internshipType: shortText, ...fields,
}, { additionalProperties: false });
export type CreateApplication = Static<typeof CreateApplicationSchema>;
export const UpdateApplicationSchema = Type.Object({ ...fields, expectedVersion: version }, { additionalProperties: false });
export type UpdateApplication = Static<typeof UpdateApplicationSchema>;
export const SubmitApplicationSchema = Type.Object({
  expectedVersion: version, acknowledgeAiWarnings: Type.Optional(Type.Boolean()),
  studentNote: Type.Optional(Type.String({ maxLength: 1000 })),
}, { additionalProperties: false });
export const CancelApplicationSchema = Type.Object({
  expectedVersion: version, reason: Type.Optional(Type.String({ maxLength: 1000 })),
}, { additionalProperties: false });
export const UpdateProfileSchema = Type.Object({
  phone: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Null()])),
  contactEmail: Type.Optional(Type.String({ minLength: 3, maxLength: 254, pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" })),
  expectedVersion: version,
}, { additionalProperties: false });
export type UpdateProfile = Static<typeof UpdateProfileSchema>;

export type StudentProfile = {
  userId: string; studentNumber: string; departmentId: string; fullName: string;
  contactEmail: string; phone: string | null; activeTermId: string; version: number; deadlineSummary?: DeadlineSummary; internshipTypes?: string[];
};
export type DeadlineSummary = { dueDate: string | null; isPublished: boolean; sourceRef?: string };
export type Application = {
  id: string; studentId: string; departmentId: string; termId: string; internshipType: string;
  policyVersionId: string; ruleSetVersionId: string; status: ApplicationStatus; version: number;
  company: CompanyDraft | null; plannedStartDate: string | null; plannedEndDate: string | null;
  createdAt: string; updatedAt: string; submittedAt: string | null; cancelledAt: string | null;
  aiWarningAcknowledgedAt: string | null;
};
export type StatusEvent = {
  id: string; transitionId: string; fromStatus: ApplicationStatus | null; toStatus: ApplicationStatus;
  actorRole: "student" | "commission" | "admin" | "system"; reason: string | null; createdAt: string;
};
export type Page<T> = { items: T[]; nextCursor: string | null; hasMore: boolean };
