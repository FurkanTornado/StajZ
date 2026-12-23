import type { ChatToolDefinition, ChatToolResultItem } from "@stajz/ai-core";
import type { ChatSseToolStatusEvent } from "@stajz/contracts";
import type { AuthenticatedSession } from "@stajz/identity";

export const ALLOWED_PERSONAL_TOOL_NAMES = [
  "getMyApplicationStatus",
  "getMyDocumentChecklist",
  "getMyDeadlineSummary",
] as const;

export type PersonalToolName = (typeof ALLOWED_PERSONAL_TOOL_NAMES)[number];

export type ToolCallAuditDecision = "allowed" | "denied";

export type ToolCallPolicyReason =
  | "allowed"
  | "role_not_allowed"
  | "scope_denied"
  | "tool_not_allowed"
  | "forbidden_identity_argument"
  | "invalid_arguments"
  | "tool_call_limit_exceeded"
  | "tools_not_permitted_for_turn";

export type ToolCallAuditEntry = {
  readonly id: string;
  readonly threadId: string;
  readonly messageId: string | null;
  readonly toolName: string;
  readonly sessionUserId: string;
  readonly decision: ToolCallAuditDecision;
  readonly policyReason: ToolCallPolicyReason;
  readonly createdAt: Date;
};

export interface ToolCallAuditPort {
  recordToolCallAudit(entry: ToolCallAuditEntry): Promise<void>;
}

export type StudentApplicationStatusItem = {
  readonly applicationId: string;
  readonly status: string;
  readonly internshipType: string;
  readonly companyName: string | null;
  readonly plannedStartDate: string | null;
  readonly plannedEndDate: string | null;
  readonly submittedAt: string | null;
  readonly updatedAt: string;
  readonly latestPublicReason: string | null;
};

export type StudentApplicationStatusResult = {
  readonly found: boolean;
  readonly applications: readonly StudentApplicationStatusItem[];
  readonly missingProfileFields: readonly ("phone" | "contactEmail")[];
};

export type DocumentChecklistItem = {
  readonly documentType: string;
  readonly required: boolean;
  readonly uploaded: boolean;
  readonly currentVersionNumber: number | null;
  readonly analysisStatus: string | null;
  readonly blockingIssuesCount: number;
  readonly aiWarningsCount: number;
  readonly uncertainCount: number;
  readonly technicalErrorCount: number;
};

export type DocumentChecklistResult =
  | {
      readonly status: "available";
      readonly applicationId: string;
      readonly items: readonly DocumentChecklistItem[];
    }
  | { readonly status: "no_application" }
  | {
      readonly status: "unavailable";
      readonly reason: string;
    };

export type DeadlineSummaryEventItem = {
  readonly eventType: string;
  readonly label: string;
  readonly eventDate: string;
  readonly sourceRef: string | null;
};

export type DeadlineSummaryResult = {
  readonly hasPublishedDeadline: boolean;
  readonly events: readonly DeadlineSummaryEventItem[];
  readonly unpublishedNotice: string;
};

export interface DocumentChecklistPort {
  getMyDocumentChecklist(input: {
    readonly studentUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly applicationId?: string;
  }): Promise<DocumentChecklistResult>;
}

/**
 * Fallback for environments without a checklist data source.
 * Never fabricates or returns an empty checklist.
 */
export class UnavailableDocumentChecklistPort implements DocumentChecklistPort {
  async getMyDocumentChecklist(): Promise<DocumentChecklistResult> {
    return {
      status: "unavailable",
      reason: "Belge kontrol listesi şu an kullanılamıyor.",
    };
  }
}

export interface PersonalToolsDataPort {
  getMyApplicationStatus(input: {
    readonly studentUserId: string;
    readonly departmentId: string;
    readonly termId: string;
    readonly applicationId?: string;
  }): Promise<StudentApplicationStatusResult>;
  getMyDeadlineSummary(input: {
    readonly departmentId: string;
    readonly termId: string;
  }): Promise<DeadlineSummaryResult>;
  readonly documentChecklist: DocumentChecklistPort;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN_IDENTITY_KEYS = new Set([
  "userid",
  "user_id",
  "studentid",
  "student_id",
  "owneruserid",
  "owner_user_id",
  "studentnumber",
  "student_number",
  "departmentid",
  "department_id",
]);

export const PERSONAL_TOOL_DEFINITIONS: readonly ChatToolDefinition[] = [
  {
    name: "getMyApplicationStatus",
    description: "Oturumdaki öğrencinin kendi staj başvuru durumunu salt okunur getirir. userId veya studentId kabul edilmez.",
    parametersSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        applicationId: {
          type: "string",
          pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        },
      },
    },
  },
  {
    name: "getMyDocumentChecklist",
    description: "Oturumdaki öğrencinin kendi belge kontrol listesini salt okunur getirir. userId veya studentId kabul edilmez.",
    parametersSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        applicationId: {
          type: "string",
          pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        },
      },
    },
  },
  {
    name: "getMyDeadlineSummary",
    description: "Oturumdaki öğrencinin bölüm ve dönemine ait yayımlanmış staj son tarih özetini salt okunur getirir.",
    parametersSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
];

export function isAllowedPersonalToolName(name: string): name is PersonalToolName {
  return (ALLOWED_PERSONAL_TOOL_NAMES as readonly string[]).includes(name);
}

type ArgumentValidationResult =
  | { readonly ok: true; readonly applicationId?: string }
  | { readonly ok: false; readonly reason: "forbidden_identity_argument" | "invalid_arguments" };

export function validatePersonalToolArguments(
  toolName: PersonalToolName,
  rawArgs: unknown,
): ArgumentValidationResult {
  const normalized = rawArgs === undefined ? {} : rawArgs;
  if (normalized === null || typeof normalized !== "object" || Array.isArray(normalized)) {
    return { ok: false, reason: "invalid_arguments" };
  }

  const entries = Object.entries(normalized as Record<string, unknown>);
  for (const [key] of entries) {
    if (FORBIDDEN_IDENTITY_KEYS.has(key.toLowerCase())) {
      return { ok: false, reason: "forbidden_identity_argument" };
    }
  }

  if (toolName === "getMyDeadlineSummary") {
    if (entries.length > 0) {
      return { ok: false, reason: "invalid_arguments" };
    }
    return { ok: true };
  }

  // getMyApplicationStatus / getMyDocumentChecklist: only optional applicationId UUID is allowed.
  for (const [key] of entries) {
    if (key !== "applicationId") {
      return { ok: false, reason: "invalid_arguments" };
    }
  }

  const appId = (normalized as Record<string, unknown>).applicationId;
  if (appId === undefined) {
    return { ok: true };
  }
  if (typeof appId !== "string" || !UUID_REGEX.test(appId)) {
    return { ok: false, reason: "invalid_arguments" };
  }
  return { ok: true, applicationId: appId };
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  TASLAK: "Taslak",
  GONDERILDI: "Gönderildi",
  ON_INCELEMEDE: "Ön incelemede",
  KOMISYON_INCELEMESINDE: "Komisyon incelemesinde",
  DUZELTME_ISTENDI: "Düzeltme istendi",
  ONAYLANDI: "Onaylandı",
  REDDEDILDI: "Reddedildi",
  IPTAL_EDILDI: "İptal edildi",
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

function formatApplicationStatusSummary(result: StudentApplicationStatusResult): string {
  const missingLabels = result.missingProfileFields.map((field) =>
    field === "phone" ? "öğrenci telefonu" : "iletişim e-postası",
  );
  const missingText =
    missingLabels.length > 0 ? ` Profilinizde eksik alan bulunuyor: ${missingLabels.join(", ")}.` : "";

  if (!result.found || result.applications.length === 0) {
    return `Oturumunuza ait kayıtlı bir staj başvurusu bulunamadı.${missingText}`;
  }

  const latest = result.applications[0]!;
  const parts: string[] = [
    `Güncel başvurunuzun durumu: ${statusLabel(latest.status)} (${latest.internshipType === "zorunlu_yaz" ? "Zorunlu yaz stajı" : latest.internshipType}).`,
  ];
  if (latest.companyName !== null && latest.companyName.trim().length > 0) {
    parts.push(`Firma: ${latest.companyName}.`);
  }
  if (latest.latestPublicReason !== null && latest.latestPublicReason.trim().length > 0) {
    parts.push(`Açıklama: ${latest.latestPublicReason}.`);
  }
  if (missingText.length > 0) {
    parts.push(missingText.trim());
  }
  return parts.join(" ");
}

function formatDocumentChecklist(items: readonly DocumentChecklistItem[]): string {
  const missing = items.filter(item => item.required && !item.uploaded);
  const pending = items.filter(item => item.uploaded && (item.analysisStatus === "queued" || item.analysisStatus === "running" || item.analysisStatus === null));
  const blocking = items.filter(item => item.blockingIssuesCount > 0);
  const warnings = items.filter(item => item.aiWarningsCount > 0 || item.uncertainCount > 0);
  const errors = items.filter(item => item.technicalErrorCount > 0 || item.analysisStatus === "failed" || item.analysisStatus === "cancelled");
  const names = (list: readonly DocumentChecklistItem[]) => list.map(item => item.documentType).join(", ");
  const parts = [
    missing.length || pending.length || blocking.length || errors.length
      ? "Belge kontrolünüz henüz tamamlanmadı."
      : "Zorunlu belgelerinizde eksik veya gönderimi engelleyen bulgu görünmüyor.",
    missing.length ? `Eksik zorunlu belgeler: ${names(missing)}.` : "",
    pending.length ? `Analizi süren veya bekleyen belgeler: ${names(pending)}.` : "",
    blocking.length ? `Düzeltilmesi gereken belgeler: ${names(blocking)}.` : "",
    warnings.length ? `Uyarı veya belirsiz bulgu bulunan belgeler: ${names(warnings)}; bunlar tek başına gönderimi engellemez.` : "",
    errors.length ? `Teknik hata nedeniyle tekrar kontrol edilmesi gereken belgeler: ${names(errors)}.` : "",
    ...items.filter(item => !item.required && !item.uploaded).map(item => `${item.documentType} isteğe bağlı.`),
    "Başvurunun onayına komisyon karar verir.",
  ];
  return parts.filter(Boolean).join(" ");
}

function formatDeadlineSummary(result: DeadlineSummaryResult): string {
  if (!result.hasPublishedDeadline || result.events.length === 0) {
    return result.unpublishedNotice;
  }
  const formatted = result.events
    .map((event) =>
      event.sourceRef !== null
        ? `${event.label}: ${event.eventDate} (${event.sourceRef})`
        : `${event.label}: ${event.eventDate}`,
    )
    .join("; ");
  return `Bölümünüz için yayımlanmış takvim tarihleri: ${formatted}.`;
}

export type ExecutePersonalToolInput = {
  readonly session: AuthenticatedSession;
  readonly threadId: string;
  readonly messageId: string | null;
  readonly threadScope: {
    readonly departmentId: string;
    readonly termId: string;
  };
  readonly candidate: {
    readonly name: string;
    readonly arguments: unknown;
  };
  readonly toolsPermittedForTurn: boolean;
  readonly callsUsedInTurn: number;
  readonly maxCallsPerTurn: number;
  readonly now: Date;
  readonly generateAuditId: () => string;
};

export type ExecutePersonalToolOutcome =
  | {
      readonly allowed: true;
      readonly toolResult: ChatToolResultItem;
      readonly sseStatus: ChatSseToolStatusEvent;
    }
  | {
      readonly allowed: false;
      readonly policyReason: Exclude<ToolCallPolicyReason, "allowed">;
      readonly sseStatus: ChatSseToolStatusEvent;
    };

function sanitizeToolNameForAudit(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "unknown_tool";
}

export class PersonalToolExecutor {
  constructor(
    private readonly dataPort: PersonalToolsDataPort | undefined,
    private readonly auditPort: ToolCallAuditPort | undefined,
  ) {}

  private async recordAudit(input: {
    readonly id: string;
    readonly threadId: string;
    readonly messageId: string | null;
    readonly toolName: string;
    readonly sessionUserId: string;
    readonly decision: ToolCallAuditDecision;
    readonly policyReason: ToolCallPolicyReason;
    readonly now: Date;
  }): Promise<void> {
    if (this.auditPort === undefined) return;
    await this.auditPort.recordToolCallAudit({
      id: input.id,
      threadId: input.threadId,
      messageId: input.messageId,
      toolName: sanitizeToolNameForAudit(input.toolName),
      sessionUserId: input.sessionUserId,
      decision: input.decision,
      policyReason: input.policyReason,
      createdAt: input.now,
    });
  }

  async executeCandidate(input: ExecutePersonalToolInput): Promise<ExecutePersonalToolOutcome> {
    const safeToolName = sanitizeToolNameForAudit(input.candidate.name);

    const deny = async (
      policyReason: Exclude<ToolCallPolicyReason, "allowed">,
    ): Promise<ExecutePersonalToolOutcome> => {
      await this.recordAudit({
        id: input.generateAuditId(),
        threadId: input.threadId,
        messageId: input.messageId,
        toolName: safeToolName,
        sessionUserId: input.session.actor.userId,
        decision: "denied",
        policyReason,
        now: input.now,
      });
      return {
        allowed: false,
        policyReason,
        sseStatus: {
          toolName: safeToolName,
          status: "denied",
          reasonCode: policyReason,
        },
      };
    };

    if (!input.session.actor.roles.includes("student")) {
      return await deny("role_not_allowed");
    }

    if (!input.toolsPermittedForTurn) {
      return await deny("tools_not_permitted_for_turn");
    }

    if (
      input.session.user.departmentId === undefined ||
      input.session.user.departmentId !== input.threadScope.departmentId
    ) {
      return await deny("scope_denied");
    }

    if (input.callsUsedInTurn >= input.maxCallsPerTurn) {
      return await deny("tool_call_limit_exceeded");
    }

    if (!isAllowedPersonalToolName(input.candidate.name)) {
      return await deny("tool_not_allowed");
    }

    const argValidation = validatePersonalToolArguments(input.candidate.name, input.candidate.arguments);
    if (!argValidation.ok) {
      return await deny(argValidation.reason);
    }

    await this.recordAudit({
      id: input.generateAuditId(),
      threadId: input.threadId,
      messageId: input.messageId,
      toolName: input.candidate.name,
      sessionUserId: input.session.actor.userId,
      decision: "allowed",
      policyReason: "allowed",
      now: input.now,
    });

    if (this.dataPort === undefined) {
      return {
        allowed: true,
        toolResult: {
          toolName: input.candidate.name,
          status: "unavailable",
          summary: "Kişisel araç servisi şu an kullanılamıyor.",
        },
        sseStatus: {
          toolName: input.candidate.name,
          status: "unavailable",
          reasonCode: "unavailable",
        },
      };
    }

    if (input.candidate.name === "getMyApplicationStatus") {
      const result = await this.dataPort.getMyApplicationStatus({
        studentUserId: input.session.actor.userId,
        departmentId: input.threadScope.departmentId,
        termId: input.threadScope.termId,
        ...(argValidation.applicationId === undefined ? {} : { applicationId: argValidation.applicationId }),
      });
      return {
        allowed: true,
        toolResult: {
          toolName: "getMyApplicationStatus",
          status: "ok",
          summary: formatApplicationStatusSummary(result),
          data: {
            found: result.found,
            applicationCount: result.applications.length,
            statuses: result.applications.map((a) => a.status),
            missingProfileFields: result.missingProfileFields,
          },
        },
        sseStatus: {
          toolName: "getMyApplicationStatus",
          status: "ok",
          reasonCode: "ok",
        },
      };
    }

    if (input.candidate.name === "getMyDocumentChecklist") {
      const checklist = await this.dataPort.documentChecklist.getMyDocumentChecklist({
        studentUserId: input.session.actor.userId,
        departmentId: input.threadScope.departmentId,
        termId: input.threadScope.termId,
        ...(argValidation.applicationId === undefined ? {} : { applicationId: argValidation.applicationId }),
      });
      if (checklist.status === "unavailable") {
        return {
          allowed: true,
          toolResult: {
            toolName: "getMyDocumentChecklist",
            status: "unavailable",
            summary: checklist.reason,
          },
          sseStatus: {
            toolName: "getMyDocumentChecklist",
            status: "unavailable",
            reasonCode: "unavailable",
          },
        };
      }
      const summary = checklist.status === "no_application"
        ? "Oturumunuza ait bu dönem ve bölümde kayıtlı bir staj başvurusu bulunamadı."
        : formatDocumentChecklist(checklist.items);
      return {
        allowed: true,
        toolResult: {
          toolName: "getMyDocumentChecklist",
          status: "ok",
          summary,
          data: {
            ...(checklist.status === "available" ? { applicationId: checklist.applicationId, itemCount: checklist.items.length } : {}),
          },
        },
        sseStatus: {
          toolName: "getMyDocumentChecklist",
          status: "ok",
          reasonCode: "ok",
        },
      };
    }

    const deadline = await this.dataPort.getMyDeadlineSummary({
      departmentId: input.threadScope.departmentId,
      termId: input.threadScope.termId,
    });
    return {
      allowed: true,
      toolResult: {
        toolName: "getMyDeadlineSummary",
        status: "ok",
        summary: formatDeadlineSummary(deadline),
        data: {
          hasPublishedDeadline: deadline.hasPublishedDeadline,
          eventCount: deadline.events.length,
        },
      },
      sseStatus: {
        toolName: "getMyDeadlineSummary",
        status: "ok",
        reasonCode: "ok",
      },
    };
  }
}
