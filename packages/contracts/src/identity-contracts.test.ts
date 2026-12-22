import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { ApiErrorResponseSchema, CsrfTokenResponseSchema, ScenarioAccountListSchema, SessionErrorSchema, SessionResponseSchema, SessionUserSchema } from "./index.js";

describe("identity API schemas", () => {
  it("validates the HTTP error envelope separately from the internal error type", () => {
    expect(Value.Check(ApiErrorResponseSchema, {
      error: {
        code: "SESSION_INVALID",
        message: "Oturum doğrulanamadı.",
        requestId: "request-opaque-1",
        retryable: false,
      },
    })).toBe(true);
    expect(Value.Check(ApiErrorResponseSchema, {
      error: { code: "session_invalid", message: "Oturum doğrulanamadı.", requestId: "r1", retryable: false },
    })).toBe(false);
    expect(Value.Check(SessionErrorSchema, { code: "csrf_failed", message: "İstek doğrulanmadı.", retryable: false })).toBe(true);
    expect(Value.Check(CsrfTokenResponseSchema, { csrfToken: "a".repeat(43) })).toBe(true);
  });

  it("validates a server-derived session and a synthetic scenario account list", () => {
    const session = {
      user: {
        id: "synthetic-user-a",
        displayName: "Sentetik Öğrenci A",
        roles: ["student", "commission"],
        assignedDepartmentIds: ["synthetic-department-b"],
        departmentId: "synthetic-department-a",
        isSynthetic: true,
        capabilities: ["student.home"],
      },
      csrfToken: "a".repeat(43),
    };
    expect(Value.Check(SessionResponseSchema, session)).toBe(true);
    expect(SessionUserSchema.properties.assignedDepartmentIds.description)
      .toContain("Komisyon olarak görev verilen bölümlerin kimlikleri");
    expect(Value.Check(ScenarioAccountListSchema, {
      items: [{ accountHandle: "student-a", displayLabel: "Bölüm A", role: "student", departmentCode: "SYN-A", isSynthetic: true }],
    })).toBe(true);
    expect(Value.Check(ScenarioAccountListSchema, {
      items: [{ accountHandle: "student-a", displayLabel: "Bölüm A", role: "student", departmentCode: "SYN-A", isSynthetic: false }],
    })).toBe(false);
  });
});
