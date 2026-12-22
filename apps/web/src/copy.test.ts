import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("user-facing screen copy", () => {
  it("uses plain language for demo setup and the role home screen", async () => {
    const source = await readFile(new URL("./App.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("Şifre ve token istemciye yazılmaz");
    expect(source).not.toContain("sunucu politikaları üzerinden bağlanır");
    expect(source).not.toContain("sunucuda doğrulanır");
    expect(source).not.toContain("sentetik seed çalıştırılmalı");
    expect(source).toContain("Demo hesapları henüz hazır değil. Daha sonra tekrar deneyin.");
    expect(source).toContain("Diğer işlemler yakında burada yer alacak.");
  });
});
