import { describe, expect, it } from "vitest";
import { parseUntrustedAssignment } from "./field-extractor.js";

describe("EK-1 field label regressions", () => {
  it("maps the source engineer-count label to the engineer info field", () => {
    expect(parseUntrustedAssignment("Mühendis sayısı (alan belirtilmesi): 2 Bilgisayar Mühendisi")).toMatchObject({
      field: "engineerInfo",
      value: "2 Bilgisayar Mühendisi",
    });
  });

  it("maps the source internship-type and day-count label", () => {
    expect(parseUntrustedAssignment("Yapacağı Staj Türü ve Gün Sayısı: Yaz stajı, 20 gün")).toMatchObject({
      field: "declaredInternshipDays",
      value: "Yaz stajı, 20 gün",
    });
  });
});
