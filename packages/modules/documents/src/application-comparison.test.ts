import { describe, expect, it } from "vitest";
import { compareApplicationToDocument, safeDocumentComparisonValues } from "./application-comparison.js";

describe("başvuru ve EK-1 değer karşılaştırması", () => {
  it("Türkçe harfleri, boşlukları, noktalama işaretlerini ve şirket türü yazımlarını eşdeğer sayar", () => {
    const result = compareApplicationToDocument({
      application: {
        companyName: "İSTANBUL Yazılım, Ltd. Şti.",
        internshipStart: "2027-07-05",
        internshipEnd: "2027-08-02",
        studentName: "IŞIK  İPEK",
        studentNumber: "2023-13709 999",
      },
      document: {
        companyName: "İstanbul Yazılım Limited Şirketi",
        internshipStart: "05.07.2027",
        internshipEnd: "02/08/2027",
        studentName: "ışık ipek",
        studentNumber: "202313709999",
      },
      documentVersionId: "version-1",
    });
    expect(result).toEqual({ differences: [], suggestions: [] });

    expect(compareApplicationToDocument({
      application: { companyName: "Anka A.Ş." },
      document: { companyName: "ANKA Anonim Şirketi" },
      documentVersionId: "version-2",
    }).differences).toEqual([]);
  });

  it("gerçek firma, tarih, ad ve numara farklarını güncel belge sürümüyle döndürür", () => {
    const result = compareApplicationToDocument({
      application: {
        companyName: "Başvuru Ltd. Şti.",
        internshipStart: "2027-07-01",
        internshipEnd: "2027-08-01",
        studentName: "Deneme Öğrenci",
        studentNumber: "202313709045",
      },
      document: {
        companyName: "Belgedeki Firma Limited Şirketi",
        internshipStart: "05.07.2027",
        internshipEnd: "02.08.2027",
        studentName: "Başka Öğrenci",
        studentNumber: "202313709046",
      },
      documentVersionId: "version-current",
    });
    expect(result.differences.map(item => item.field)).toEqual([
      "companyName", "internshipStart", "internshipEnd", "studentName", "studentNumber",
    ]);
    expect(result.differences.every(item => item.documentVersionId === "version-current")).toBe(true);
    expect(result.suggestions).toEqual([
      { field: "companyName", value: "Belgedeki Firma Limited Şirketi" },
      { field: "internshipStart", value: "2027-07-05" },
      { field: "internshipEnd", value: "2027-08-02" },
    ]);
  });

  it("boş başvuru alanları öneri verir, boş veya okunamayan belge alanı fark üretmez", () => {
    const result = compareApplicationToDocument({
      application: { companyName: " ", internshipStart: null, internshipEnd: "2027-08-02", studentName: "Deneme" },
      document: { companyName: "Belgedeki Firma", internshipStart: "05.07.2027", internshipEnd: "31.02.2027", studentName: "" },
      documentVersionId: "version-current",
    });
    expect(result.differences).toEqual([]);
    expect(result.suggestions).toEqual([
      { field: "companyName", value: "Belgedeki Firma" },
      { field: "internshipStart", value: "2027-07-05" },
    ]);
  });

  it("boş, belirsiz ve çelişkili okunan kişisel alanları saklama değerlerinden çıkarır", () => {
    const values = safeDocumentComparisonValues({
      companyName: "Örnek Firma",
      internshipStart: "05.07.2027",
      internshipEnd: "—",
      studentName: "Belirsiz Ad",
      studentNumber: "202313709045",
    }, new Set(["studentName"]), [{ field: "studentNumber", readings: [], reason: "conflict" }]);
    expect(values).toEqual({ companyName: "Örnek Firma", internshipStart: "05.07.2027" });
  });
});
