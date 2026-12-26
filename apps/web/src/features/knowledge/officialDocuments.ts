export type OfficialDocument = {
  title: string;
  group: "Önce oku" | "Başvuru" | "Ücretli staj" | "Staj sonrası";
  kind: string;
  url: string;
  format?: "PDF" | "Word" | "Excel";
  formCode?: string;
  featured?: boolean;
};

export const internshipPageUrl = "https://ceng.balikesir.edu.tr/staj";

export const officialDocuments: OfficialDocument[] = [
  { title: "Staj Yönergesi", group: "Önce oku", kind: "PDF", format: "PDF", url: "https://baunwebapi.balikesir.edu.tr/uploads/1737451478850.pdf", featured: true },
  { title: "Staj El Kitabı", group: "Önce oku", kind: "PDF", format: "PDF", url: "https://baunwebapi.balikesir.edu.tr/uploads/1777569601865.pdf", featured: true },
  { title: "Yaz Stajı Zorunlu Staj Kabul Formu", group: "Başvuru", kind: "EK-1", formCode: "KDYS.FR.0296", url: "https://kalite.balikesir.edu.tr/formlar" },
  { title: "Dönem İçi Zorunlu Staj Kabul Formu", group: "Başvuru", kind: "EK-1A", formCode: "KDYS.FR.0297", url: "https://kalite.balikesir.edu.tr/formlar" },
  { title: "Staj Zorunluluk Belgesi", group: "Başvuru", kind: "PDF", format: "PDF", url: "https://baunwebapi.balikesir.edu.tr/uploads/1737451599930.pdf" },
  { title: "İşsizlik Fonu Katkısı Bilgi Formu", group: "Ücretli staj", kind: "EK-2", formCode: "KDYS.FR.0298", url: "https://kalite.balikesir.edu.tr/formlar" },
  { title: "İşsizlik fonu katkısı başvuru evrakı", group: "Ücretli staj", kind: "Excel", format: "Excel", url: "https://baunwebapi.balikesir.edu.tr/uploads/1767788265426.xlsx" },
  { title: "Staj Sicil Fişi", group: "Staj sonrası", kind: "Word", format: "Word", url: "https://baunwebapi.balikesir.edu.tr/uploads/1737451671710.docx" },
  { title: "Staj Defteri Kapağı", group: "Staj sonrası", kind: "Word", format: "Word", url: "https://baunwebapi.balikesir.edu.tr/uploads/1737451725959.docx" },
  { title: "Staj Defteri Sayfaları", group: "Staj sonrası", kind: "Word", format: "Word", url: "https://baunwebapi.balikesir.edu.tr/uploads/1737451849741.docx" },
];
