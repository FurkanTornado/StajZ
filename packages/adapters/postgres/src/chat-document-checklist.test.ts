import type { Pool } from "pg";
import { expect, it } from "vitest";
import { PostgresDocumentChecklistPort } from "./chat-document-checklist.js";

it("veri okunamadığında boş liste yerine kullanılamıyor döndürür", async () => {
  const pool = { async query() { throw new Error("Sentetik bağlantı hatası"); } } as unknown as Pool;
  const port = new PostgresDocumentChecklistPort(pool);
  expect(await port.getMyDocumentChecklist({
    studentUserId: "student", departmentId: "department", termId: "term",
  })).toEqual({ status: "unavailable", reason: "Belge kontrol listesi şu an kullanılamıyor." });
});
