import { describe, expect, it } from "vitest";
import { isFinding } from "@stajz/contracts";
import { runPlainTextFixture } from "./index.js";

describe("plain text fixture flow", () => {
  it("extracts fields without OCR/model and evaluates a K rule", () => {
    const output = runPlainTextFixture("student.email=ogrenci@example.test\nstudent.phone=0500 000 00 00");
    expect(output.fields).toEqual({ studentEmail: "ogrenci@example.test", studentPhone: "0500 000 00 00" });
    expect(isFinding(output.finding)).toBe(true);
    expect(output.finding.ruleId).toBe("EK1-04");
    expect(output.finding.status).toBe("pass");
  });
});
