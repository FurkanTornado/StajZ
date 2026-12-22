import { describe, expect, it } from "vitest";
import { authorizeField, authorizeRecord, requireRole } from "./policy.js";
import type { ActorContext } from "./types.js";

const studentA: ActorContext = { userId: "synthetic-student-a", roles: ["student"], assignedDepartmentIds: ["synthetic-department-a"] };
const studentB: ActorContext = { userId: "synthetic-student-b", roles: ["student"], assignedDepartmentIds: ["synthetic-department-b"] };
const commissionA: ActorContext = { userId: "synthetic-commission-a", roles: ["commission"], assignedDepartmentIds: ["synthetic-department-a"] };
const commissionB: ActorContext = { userId: "synthetic-commission-b", roles: ["commission"], assignedDepartmentIds: ["synthetic-department-b"] };
const admin: ActorContext = { userId: "synthetic-admin", roles: ["admin"], assignedDepartmentIds: [] };

describe("server-side identity policy", () => {
  it("allows an owner and hides another student's individual record", () => {
    const record = { ownerUserId: studentA.userId, departmentId: "synthetic-department-a" };
    expect(authorizeRecord(studentA, record)).toEqual({ allowed: true });
    expect(authorizeRecord(studentB, record)).toMatchObject({ allowed: false, statusCode: 404, error: { code: "not_found" } });
  });

  it("allows only a commission member assigned to the record department", () => {
    const record = { ownerUserId: studentA.userId, departmentId: "synthetic-department-a" };
    expect(authorizeRecord(commissionA, record)).toEqual({ allowed: true });
    expect(authorizeRecord(commissionB, record)).toMatchObject({ allowed: false, statusCode: 404, error: { code: "not_found" } });
  });

  it("keeps administrator access to student records closed", () => {
    expect(authorizeRecord(admin, { ownerUserId: studentA.userId, departmentId: "synthetic-department-a" })).toMatchObject({
      allowed: false,
      statusCode: 403,
      error: { code: "forbidden" },
    });
  });

  it("returns 403 for a closed route or field", () => {
    expect(requireRole(studentA, ["commission"])).toMatchObject({ allowed: false, statusCode: 403 });
    expect(authorizeField(studentA, "internalNote", { departmentId: "synthetic-department-a" })).toMatchObject({ allowed: false, statusCode: 403 });
    expect(authorizeField(commissionA, "internalNote", { departmentId: "synthetic-department-a" })).toEqual({ allowed: true });
  });
});
