import { readDocument } from "@stajz/adapter-documents";
import { evaluateRule, type RuleContext, type RuleValues } from "@stajz/rules";
import { describe, expect, it } from "vitest";
import {
  buildSyntheticDocx,
  buildSyntheticPdf,
} from "../../../adapters/documents/src/test-helpers.js";
import {
  createMockAiTaskProfiles,
  createMockOcrPort,
  createMockStructuredExtractionPort,
  createMockVisionReviewPort,
  extractFieldsFromPreview,
  splitStudentEmailAndPhone,
  verifyDocument,
} from "./index.js";

const referenceContext: RuleContext = {
  profile: {
    id: "synthetic-ek1-reference",
    version: "fixture-v1",
    studentNumberCode: "13709",
    studentNumberFirstYear: 2015,
    requiredInternshipWorkdays: 20,
    submissionLeadTimeDays: 20,
    dependentRuleInputStatus: "uncertain",
  },
  calendar: {
    internshipWindows: [
      { year: 2026, start: "2026-07-15", end: "2026-09-13" },
    ],
  },
  holidays: ["2026-07-15", "2026-08-30"],
  evaluationDate: "2026-07-09",
};

const K_RULES = [
  "EK1-01", "EK1-02", "EK1-03", "EK1-04", "EK1-05", "EK1-06",
  "EK1-07", "EK1-08", "EK1-11", "EK1-12", "EK1-13", "EK1-14",
  "EK1-15", "EK1-16", "EK1-17", "EK1-18", "EK1-21", "EK1-26",
] as const;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function defaultAi() {
  const profiles = createMockAiTaskProfiles("1");
  return {
    ocr: createMockOcrPort(),
    extraction: createMockStructuredExtractionPort(),
    vision: createMockVisionReviewPort(),
    profiles,
  };
}

interface SyntheticFormData {
  readonly docCode: string;
  readonly docTitle: string;
  readonly formDocNumber: string;
  readonly formFirstPublished: string;
  readonly formRevisionDate: string;
  readonly formRevisionNo: string;
  readonly formPageRef: string;
  readonly pageRefComputed: boolean;
  readonly nationalIdAndNationality: string;
  readonly previousInternships: string;
  readonly studentName: string;
  readonly birthDate: string;
  readonly studentNumber: string;
  readonly studentContact: string;
  readonly companyName: string;
  readonly abroadInternship: string;
  readonly activityArea: string;
  readonly internshipStart: string;
  readonly companyPhone: string;
  readonly internshipEnd: string;
  readonly faxNo: string;
  readonly declaredInternshipDays: string;
  readonly companyEmail: string;
  readonly employeeCount: string;
  readonly saturdayWork: string;
  readonly engineerInfo: string;
  readonly paidInternship: string;
  readonly authorityName: string;
  readonly authorityTitle: string;
  readonly authorityEmail: string;
  readonly authorityPhone: string;
  readonly studentApprovalDate: string;
  readonly commissionName: string;
  readonly commissionSurname: string;
  readonly commissionDate: string;
}

const VALID_DOCX_DATA: SyntheticFormData = {
  docCode: "EK-1",
  docTitle: "ZORUNLU STAJ KABUL  FORMU (Yaz stajı)",
  formDocNumber: "KDYS.FR.0296",
  formFirstPublished: "19.03.2025",
  formRevisionDate: "08.07.2026",
  formRevisionNo: "01",
  formPageRef: "1/3",
  pageRefComputed: true,
  nationalIdAndNationality: "10000000146",
  previousInternships: "Yok",
  studentName: "Deneme Öğrenci",
  birthDate: "01.01.2004",
  studentNumber: "202313709045",
  studentContact: "deneme.ogrenci@example.com / 0500 000 00 00",
  companyName: "Örnek Kurgu Yazılım",
  abroadInternship: "H",
  activityArea: "Yazılım geliştirme",
  internshipStart: "03.08.2026",
  companyPhone: "0266 000 00 00",
  internshipEnd: "28.08.2026",
  faxNo: "0266 111 22 33",
  declaredInternshipDays: "Yaz stajı, 20 gün",
  companyEmail: "bilgi@ornekkurgu.example.com",
  employeeCount: "50",
  saturdayWork: "H",
  engineerInfo: "2 (Bilgisayar Mühendisi)",
  paidInternship: "E",
  authorityName: "Örnek Yetkili",
  authorityTitle: "Yazılım Müdürü",
  authorityEmail: "yetkili@ornekkurgu.example.com",
  authorityPhone: "0500 000 00 01",
  studentApprovalDate: "01.07.2026",
  commissionName: "Komisyon Üyesi",
  commissionSurname: "Soyad Deneme",
  commissionDate: "12.07.2026",
};

// WinAnsi-safe ASCII values for synthetic Helvetica PDFs
const VALID_PDF_DATA: SyntheticFormData = {
  ...VALID_DOCX_DATA,
  pageRefComputed: false,
  formPageRef: "1/1",
  docTitle: "ZORUNLU STAJ KABUL FORMU (Yaz staji)",
  studentName: "Deneme Ogrenci",
  companyName: "Ornek Kurgu Yazilim",
  activityArea: "Yazilim gelistirme",
  declaredInternshipDays: "Yaz staji, 20 gün",
  engineerInfo: "2 (Bilgisayar Muhendisi)",
  authorityName: "Ornek Yetkili",
  authorityTitle: "Yazilim Muduru",
  commissionName: "Komisyon Uyesi",
  commissionSurname: "Soyad Deneme",
};

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);

function buildRealLayoutDocx(overrides: Partial<SyntheticFormData> = {}): Uint8Array {
  const d = { ...VALID_DOCX_DATA, ...overrides };
  const pageCellXml = d.pageRefComputed
    ? `<w:tc><w:p>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>${escapeXml(d.formPageRef.split("/")[0] ?? "1")}</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
        <w:r><w:t>/</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>${escapeXml(d.formPageRef.split("/")[1] ?? "3")}</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
      </w:p></w:tc>`
    : `<w:tc><w:p><w:r><w:t>${escapeXml(d.formPageRef)}</w:t></w:r></w:p></w:tc>`;

  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p/>
  <w:tbl>
    <w:tr>
      <w:tc><w:p/></w:tc>
      <w:tc><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>T.C. </w:t><w:br/><w:t>BALIKESİR ÜNİVERSİTESİ</w:t><w:br/><w:t>MÜHENDİSLİK FAKÜLTESİ</w:t><w:br/><w:t xml:space="preserve">${escapeXml(d.docTitle)}</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Doküman No</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>${escapeXml(d.formDocNumber)}</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>İlk Yayın Tarihi</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>${escapeXml(d.formFirstPublished)}</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>Revizyon Tarihi</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>${escapeXml(d.formRevisionDate)}</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>Revizyon No</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>${escapeXml(d.formRevisionNo)}</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc>
      <w:tc><w:p><w:r><w:t>Sayfa No</w:t></w:r></w:p></w:tc>
      ${pageCellXml}
    </w:tr>
  </w:tbl>
  <w:p/>
</w:hdr>`;

  const emptyHdr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:hdr>`;
  const tc = (text: string) => {
    const pXml = text
      .split("\n")
      .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
      .join("");
    return `<w:tc>${pXml}</w:tc>`;
  };
  const tr = (cells: readonly string[]) => `<w:tr>${cells.map(tc).join("")}</w:tr>`;

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:tab/><w:tab/><w:tab/><w:tab/><w:t>${escapeXml(d.docCode)}</w:t></w:r></w:p>
    <w:p><w:r><w:t>İLGİLİ MAKAMA</w:t></w:r></w:p>
    <w:p><w:r><w:t>ÖĞRENCİNİN</w:t></w:r></w:p>
    <w:tbl>
      ${tr(["T.C. Kimlik No/ Uyruğu", d.nationalIdAndNationality, "Daha Önce kabul edilen Staj Gün Sayıları Ve Türleri", d.previousInternships])}
      ${tr(["Adı Soyadı ", d.studentName, "", ""])}
      ${tr(["Doğum Tarihi\n(Gün-Ay-Yıl)", d.birthDate, "", ""])}
      ${tr(["Öğrenci Numarası", d.studentNumber, "E-Posta Adresi /Telefon No", d.studentContact])}
    </w:tbl>
    <w:p><w:r><w:t>STAJ YAPILAN YERİN</w:t></w:r></w:p>
    <w:tbl>
      ${tr(["Adı", d.companyName, "Yurtdışı Stajımı? (E/H)\n(E İse Öğrenci Kendi İmkanlarıyla SGK Yaptırır)", d.abroadInternship])}
      ${tr(["Faaliyet Alanı", d.activityArea, "Staj Başlama Tarihi ", d.internshipStart])}
      ${tr(["Telefon No", d.companyPhone, "Staj Bitiş Tarihi", d.internshipEnd])}
      ${tr(["Faks No", d.faxNo, "Yapacağı Staj Türü ve Gün Sayısı \n", d.declaredInternshipDays])}
      ${tr(["E-Posta Adresi", d.companyEmail, "", ""])}
      ${tr(["Çalışan Sayısı", d.employeeCount, "Cumartesi günü Çalışılıyor mu? (E / H)", d.saturdayWork])}
      ${tr(["Mühendis Sayısı (Alan belirtilmesi)", d.engineerInfo, "Ücret Alıyor mu? (E / H) -  (**)", d.paidInternship])}
    </w:tbl>
    <w:p><w:r><w:t>İŞVEREN VEYA YETKİLİNİN</w:t></w:r></w:p>
    <w:tbl>
      ${tr(["Adı Soyadı", d.authorityName, "", ""])}
      ${tr(["Görev  Unvanı", d.authorityTitle, " İmza / Kaşe"])}
      ${tr(["E-Posta adresi", d.authorityEmail, ""])}
      ${tr(["Telefon No", d.authorityPhone, ""])}
    </w:tbl>
    <w:tbl>
      ${tr(["\t\tÖĞRENCİNİN ONAYI", "BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI"])}
      ${tr([
        `Taahhüt metni.\n\nTarih: ${d.studentApprovalDate}                                İmza:`,
        `Adı: ${d.commissionName}\n\tSoyadı: ${d.commissionSurname}\n\nTarih: ${d.commissionDate}                                 İmza:`,
      ])}
    </w:tbl>
    <w:p><w:r><w:t>NOT: 1- Staj başlangıç tarihinden yirmi (20) gün önce teslim eder.</w:t></w:r></w:p>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId9"/>
      <w:headerReference w:type="first" r:id="rId12"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId12" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
</Relationships>`;

  return buildSyntheticDocx({
    rawDocumentXml: docXml,
    documentRelsXml: relsXml,
    extraFiles: {
      "word/header1.xml": utf8(headerXml),
      "word/header2.xml": utf8(emptyHdr),
    },
  });
}

function buildRealLayoutPdf(overrides: Partial<SyntheticFormData> = {}): Uint8Array {
  const d = { ...VALID_PDF_DATA, ...overrides };
  const lines: { text: string; x: number; y: number }[] = [
    // Header box (note: WinAnsi ASCII approximations for PDF Helvetica)
    { text: d.docTitle, x: 100, y: 760 },
    { text: "Doküman No", x: 390, y: 760 },
    { text: d.formDocNumber, x: 495, y: 760 },
    { text: "Ilk Yayin Tarihi", x: 390, y: 745 },
    { text: d.formFirstPublished, x: 495, y: 745 },
    { text: "Revizyon Tarihi", x: 390, y: 730 },
    { text: d.formRevisionDate, x: 495, y: 730 },
    { text: "Revizyon No", x: 390, y: 715 },
    { text: d.formRevisionNo, x: 495, y: 715 },
    { text: "Sayfa No", x: 390, y: 700 },
    { text: d.formPageRef, x: 495, y: 700 },
    { text: d.docCode, x: 500, y: 675 },

    // Student section
    { text: "ÖGRENCININ", x: 40, y: 650 },
    { text: "T.C. Kimlik No/ Uyrugu", x: 40, y: 625 },
    { text: d.nationalIdAndNationality, x: 185, y: 625 },
    { text: "Daha Önce kabul edilen", x: 310, y: 625 },
    { text: d.previousInternships, x: 465, y: 625 },
    { text: "Staj Gün Sayilari Ve Türleri", x: 310, y: 610 },
    { text: "Adi Soyadi", x: 40, y: 590 },
    { text: d.studentName, x: 185, y: 590 },
    { text: "Dogum Tarihi", x: 40, y: 570 },
    { text: d.birthDate, x: 185, y: 570 },
    { text: "Ögrenci Numarasi", x: 40, y: 550 },
    { text: d.studentNumber, x: 185, y: 550 },
    { text: "E-Posta Adresi /Telefon No", x: 310, y: 550 },
    { text: d.studentContact, x: 465, y: 550 },

    // Company section
    { text: "STAJ YAPILAN YERIN", x: 40, y: 520 },
    { text: "Adi", x: 40, y: 495 },
    { text: d.companyName, x: 185, y: 495 },
    { text: "Yurtdisi Stajimi? (E/H)", x: 310, y: 495 },
    { text: d.abroadInternship, x: 465, y: 495 },
    { text: "Faaliyet Alani", x: 40, y: 475 },
    { text: d.activityArea, x: 185, y: 475 },
    { text: "Staj Baslama Tarihi", x: 310, y: 475 },
    { text: d.internshipStart, x: 465, y: 475 },
    { text: "Telefon No", x: 40, y: 455 },
    { text: d.companyPhone, x: 185, y: 455 },
    { text: "Staj Bitis Tarihi", x: 310, y: 455 },
    { text: d.internshipEnd, x: 465, y: 455 },
    { text: "Faks No", x: 40, y: 435 },
    { text: d.faxNo, x: 185, y: 435 },
    { text: "Yapacagi Staj Türü ve", x: 310, y: 435 },
    { text: d.declaredInternshipDays, x: 465, y: 435 },
    { text: "Gün Sayisi", x: 310, y: 420 },
    { text: "E-Posta Adresi", x: 40, y: 400 },
    { text: d.companyEmail, x: 185, y: 400 },
    { text: "Çalisan Sayisi", x: 40, y: 380 },
    { text: d.employeeCount, x: 185, y: 380 },
    { text: "Cumartesi günü Çalisiliyor mu? (E / H)", x: 310, y: 380 },
    { text: d.saturdayWork, x: 495, y: 380 },
    { text: "Mühendis Sayisi", x: 40, y: 360 },
    { text: d.engineerInfo, x: 185, y: 360 },
    { text: "(Alan belirtilmesi)", x: 40, y: 345 },
    { text: "Ücret Aliyor mu? (E / H) - (**)", x: 310, y: 360 },
    { text: d.paidInternship, x: 495, y: 360 },

    // Authority section
    { text: "ISVEREN VEYA YETKILININ", x: 40, y: 315 },
    { text: "Adi Soyadi", x: 40, y: 290 },
    { text: d.authorityName, x: 185, y: 290 },
    { text: "Görev Unvani", x: 40, y: 270 },
    { text: d.authorityTitle, x: 185, y: 270 },
    { text: "Imza / Kase", x: 360, y: 270 },
    { text: "E-Posta adresi", x: 40, y: 250 },
    { text: d.authorityEmail, x: 185, y: 250 },
    { text: "Telefon No", x: 40, y: 230 },
    { text: d.authorityPhone, x: 185, y: 230 },

    // Approval table
    { text: "ÖGRENCININ ONAYI", x: 40, y: 195 },
    { text: "BÖLÜM STAJ KOMISYON YETKILISI ONAYI", x: 310, y: 195 },
    { text: `Tarih: ${d.studentApprovalDate} Imza:`, x: 40, y: 150 },
    { text: `Adi: ${d.commissionName}`, x: 310, y: 165 },
    { text: `Soyadi: ${d.commissionSurname}`, x: 310, y: 150 },
    { text: `Tarih: ${d.commissionDate} Imza:`, x: 310, y: 135 },
  ];
  return buildSyntheticPdf({ pages: [lines.filter((line) => line.text.trim().length > 0)] });
}

// Actually WinAnsi encodes Turkish ı/İ/ğ/Ğ/ş/Ş as `?` in standard Helvetica Type1!
// To preserve exact UTF-8 Turkish labels in PDF extraction tests, construct PdfSafePreview directly
// AND also test real PDF bytes via buildSyntheticPdf for ASCII/WinAnsi labels!
function buildTurkishPdfPreview(overrides: Partial<SyntheticFormData> = {}) {
  const d = { ...VALID_DOCX_DATA, pageRefComputed: false, formPageRef: "1/1", ...overrides };
  const seg = (text: string, x: number, y: number, w = 0.18, h = 0.015) => ({
    text,
    location: { kind: "page_region" as const, page: 1, x, y, width: w, height: h },
  });
  const segments = [
    seg(d.docTitle, 0.16, 0.05, 0.45),
    seg("Doküman No", 0.65, 0.05, 0.14),
    seg(d.formDocNumber, 0.8, 0.05, 0.16),
    seg("İlk Yayın Tarihi", 0.65, 0.07, 0.14),
    seg(d.formFirstPublished, 0.8, 0.07, 0.16),
    seg("Revizyon Tarihi", 0.65, 0.09, 0.14),
    seg(d.formRevisionDate, 0.8, 0.09, 0.16),
    seg("Revizyon No", 0.65, 0.11, 0.14),
    seg(d.formRevisionNo, 0.8, 0.11, 0.16),
    seg("Sayfa No", 0.65, 0.13, 0.14),
    seg(d.formPageRef, 0.8, 0.13, 0.16),
    seg(d.docCode, 0.82, 0.16, 0.1),

    seg("ÖĞRENCİNİN", 0.06, 0.2, 0.2),
    seg("T.C. Kimlik No/", 0.06, 0.23, 0.18),
    seg(d.nationalIdAndNationality, 0.28, 0.23, 0.2),
    seg("Daha Önce kabul edilen", 0.52, 0.23, 0.22),
    seg(d.previousInternships, 0.78, 0.23, 0.16),
    seg("Uyruğu", 0.06, 0.248, 0.18),
    seg("Staj Gün Sayıları Ve Türleri", 0.52, 0.248, 0.22),
    seg("Adı Soyadı", 0.06, 0.275, 0.18),
    seg(d.studentName, 0.28, 0.275, 0.2),
    seg("Doğum Tarihi", 0.06, 0.30, 0.18),
    seg(d.birthDate, 0.28, 0.30, 0.2),
    seg("Öğrenci Numarası", 0.06, 0.325, 0.18),
    seg(d.studentNumber, 0.28, 0.325, 0.2),
    seg("E-Posta Adresi /", 0.52, 0.325, 0.18),
    seg(d.studentContact, 0.73, 0.325, 0.24),
    seg("Telefon No", 0.52, 0.343, 0.18),

    seg("STAJ YAPILAN YERİN", 0.06, 0.38, 0.28),
    seg("Adı", 0.06, 0.41, 0.15),
    seg(d.companyName, 0.28, 0.41, 0.2),
    seg("Yurtdışı Stajımı? (E/H)", 0.52, 0.41, 0.22),
    seg(d.abroadInternship, 0.8, 0.41, 0.12),
    seg("(E İse Öğrenci Kendi İmkanlarıyla SGK Yaptırır)", 0.52, 0.428, 0.35),
    seg("Faaliyet Alanı", 0.06, 0.45, 0.18),
    seg(d.activityArea, 0.28, 0.45, 0.2),
    seg("Staj Başlama Tarihi", 0.52, 0.45, 0.22),
    seg(d.internshipStart, 0.8, 0.45, 0.14),
    seg("Telefon No", 0.06, 0.475, 0.18),
    seg(d.companyPhone, 0.28, 0.475, 0.2),
    seg("Staj Bitiş Tarihi", 0.52, 0.475, 0.22),
    seg(d.internshipEnd, 0.8, 0.475, 0.14),
    seg("Faks No", 0.06, 0.50, 0.18),
    seg(d.faxNo, 0.28, 0.50, 0.2),
    seg("Yapacağı Staj Türü ve", 0.52, 0.50, 0.22),
    // Vertically centered value between the two label lines
    seg(d.declaredInternshipDays, 0.78, 0.509, 0.18),
    seg("Gün Sayısı", 0.52, 0.518, 0.18),
    seg("E-Posta Adresi", 0.06, 0.545, 0.18),
    seg(d.companyEmail, 0.28, 0.545, 0.2),
    seg("Çalışan Sayısı", 0.06, 0.57, 0.18),
    seg(d.employeeCount, 0.28, 0.57, 0.2),
    seg("Cumartesi günü Çalışılıyor mu? (E / H)", 0.52, 0.57, 0.26),
    seg(d.saturdayWork, 0.82, 0.57, 0.1),
    seg("Mühendis Sayısı", 0.06, 0.595, 0.18),
    seg(d.engineerInfo, 0.28, 0.595, 0.2),
    seg("(Alan belirtilmesi)", 0.06, 0.613, 0.18),
    seg("Ücret Alıyor mu? (E / H) -  (**)", 0.52, 0.595, 0.26),
    seg(d.paidInternship, 0.82, 0.595, 0.1),

    seg("İŞVEREN VEYA YETKİLİNİN", 0.06, 0.65, 0.3),
    seg("Adı Soyadı", 0.06, 0.68, 0.18),
    seg(d.authorityName, 0.28, 0.68, 0.2),
    seg("Görev  Unvanı", 0.06, 0.705, 0.18),
    seg(d.authorityTitle, 0.28, 0.705, 0.2),
    seg("İmza / Kaşe", 0.6, 0.705, 0.18),
    seg("E-Posta adresi", 0.06, 0.73, 0.18),
    seg(d.authorityEmail, 0.28, 0.73, 0.2),
    seg("Telefon No", 0.06, 0.755, 0.18),
    seg(d.authorityPhone, 0.28, 0.755, 0.2),

    seg("ÖĞRENCİNİN ONAYI", 0.06, 0.8, 0.24),
    seg("BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI", 0.52, 0.8, 0.36),
    seg(`Tarih: ${d.studentApprovalDate}    İmza:`, 0.06, 0.85, 0.36),
    seg(`Adı: ${d.commissionName}`, 0.52, 0.835, 0.28),
    seg(`Soyadı: ${d.commissionSurname}`, 0.52, 0.85, 0.28),
    seg(`Tarih: ${d.commissionDate}    İmza:`, 0.52, 0.865, 0.32),
  ].filter((s) => s.text.trim().length > 0);

  return {
    kind: "pdf" as const,
    pageCount: 1,
    hasEmbeddedText: true,
    pages: [{ page: 1, segments }],
  };
}

describe("EK-1 real form extraction (DOCX and PDF layouts)", () => {
  it("reads all written form fields from a real-layout DOCX, marks computed page ref uncertain, and ignores commission/extra labels", async () => {
    const bytes = buildRealLayoutDocx();
    const res = await verifyDocument({
      bytes,
      document: { id: "real-docx-synth", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-01",
      ai: defaultAi(),
    });

    expect(res.outcome).toBe("completed");
    expect(res.conflicts).toEqual([]);
    for (const ruleId of K_RULES) {
      expect(res.findings.find((f) => f.ruleId === ruleId)?.status, ruleId).toBe("pass");
    }
    expect(res.findings.find((f) => f.ruleId === "EK1-00")?.status).toBe("pass");
    expect(res.findings.find((f) => f.ruleId === "EK1-09")?.status).toBe("pass");
    expect(res.findings.find((f) => f.ruleId === "EK1-10")?.status).toBe("pass");
    // Word PAGE/NUMPAGES cached value 1/3 must not be treated as certain.
    expect(res.findings.find((f) => f.ruleId === "EK1-25")?.status).toBe("uncertain");

    const read = await readDocument(bytes, { id: "real-docx-synth", type: "docx", version: 1 });
    const ext = extractFieldsFromPreview(read.preview, { id: "real-docx-synth", type: "docx", version: 1 });
    expect(ext.values.studentName).toBe("Deneme Öğrenci");
    expect(ext.values.companyName).toBe("Örnek Kurgu Yazılım");
    expect(ext.values.authorityName).toBe("Örnek Yetkili");
    expect(ext.values.studentEmail).toBe("deneme.ogrenci@example.com");
    expect(ext.values.studentPhone).toBe("0500 000 00 00");
    expect(ext.values.companyEmail).toBe("bilgi@ornekkurgu.example.com");
    expect(ext.values.companyPhone).toBe("0266 000 00 00");
    expect(ext.values.authorityEmail).toBe("yetkili@ornekkurgu.example.com");
    expect(ext.values.authorityPhone).toBe("0500 000 00 01");
    expect(ext.values.studentApprovalDate).toBe("01.07.2026");
    expect(ext.fieldLocations.documentTitle).toEqual({ kind: "document" });
    expect(ext.fieldLocations.formDocNumber).toEqual({ kind: "document" });
    expect(ext.fieldLocations.formPageRef).toEqual({ kind: "document" });
    expect(ext.uncertainFields.has("formPageRef")).toBe(true);
    expect(ext.values.documentCodeLabel).toBe("EK-1");
    expect(ext.values.documentTitle).toBe("ZORUNLU STAJ KABUL FORMU (Yaz stajı)");

    // Literal (non-computed) Sayfa No = 1/1 lets EK1-25 pass.
    const literalBytes = buildRealLayoutDocx({ pageRefComputed: false, formPageRef: "1/1" });
    const literalRes = await verifyDocument({
      bytes: literalBytes,
      document: { id: "real-docx-lit", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    expect(literalRes.findings.find((f) => f.ruleId === "EK1-25")?.status).toBe("pass");
  });

  it("extracts all written fields from two-column Turkish PDF layout with split labels and vertically-centered values", () => {
    const preview = buildTurkishPdfPreview();
    const ext = extractFieldsFromPreview(preview, { id: "pdf-tr", type: "pdf", version: 1 });
    expect(ext.conflicts).toEqual([]);
    expect(ext.uncertainFields.size).toBe(0);
    expect(ext.values).toMatchObject({
      documentCodeLabel: "EK-1",
      documentTitle: "ZORUNLU STAJ KABUL FORMU (Yaz stajı)",
      formDocNumber: "KDYS.FR.0296",
      formFirstPublished: "19.03.2025",
      formRevisionDate: "08.07.2026",
      formRevisionNo: "01",
      formPageRef: "1/1",
      nationalId: "10000000146",
      studentName: "Deneme Öğrenci",
      studentNumber: "202313709045",
      studentEmail: "deneme.ogrenci@example.com",
      studentPhone: "0500 000 00 00",
      companyName: "Örnek Kurgu Yazılım",
      abroadInternship: "H",
      activityArea: "Yazılım geliştirme",
      internshipStart: "03.08.2026",
      companyPhone: "0266 000 00 00",
      internshipEnd: "28.08.2026",
      declaredInternshipDays: "Yaz stajı, 20 gün",
      companyEmail: "bilgi@ornekkurgu.example.com",
      employeeCount: "50",
      saturdayWork: "H",
      engineerInfo: "2 (Bilgisayar Mühendisi)",
      paidInternship: "E",
      authorityName: "Örnek Yetkili",
      authorityTitle: "Yazılım Müdürü",
      authorityEmail: "yetkili@ornekkurgu.example.com",
      authorityPhone: "0500 000 00 01",
      studentApprovalDate: "01.07.2026",
    });
  });

  it("reads Onay Tarihi from the student approval row and ignores the commission date", () => {
    const preview = buildTurkishPdfPreview({
      studentApprovalDate: "20.12.2026",
      commissionDate: "31.12.2026",
    });
    const studentApprovalSegment = preview.pages[0]!.segments.find((segment) =>
      segment.text.startsWith("Tarih: 20.12.2026"),
    );
    expect(studentApprovalSegment).toBeDefined();
    const labeledPreview = {
      ...preview,
      pages: preview.pages.map((page) => ({
        ...page,
        segments: page.segments.map((segment) =>
          segment === studentApprovalSegment
            ? { ...segment, text: "Onay Tarihi | 20.12.2026" }
            : segment,
        ),
      })),
    };

    const ext = extractFieldsFromPreview(labeledPreview, { id: "pdf-onay-date", type: "pdf", version: 1 });
    expect(ext.values.studentApprovalDate).toBe("20.12.2026");
    expect(ext.values.studentApprovalDate).not.toContain("31.12.2026");
  });

  it("extracts merged label+value segments in narrow PDF columns without mixing adjacent columns", () => {
    const seg = (text: string, x: number, y: number, w = 0.35, h = 0.015) => ({
      text,
      location: { kind: "page_region" as const, page: 1, x, y, width: w, height: h },
    });
    const preview = {
      kind: "pdf" as const,
      pageCount: 1,
      hasEmbeddedText: true,
      pages: [
        {
          page: 1,
          segments: [
            seg("Doküman No KDYS.FR.0296", 0.6, 0.05),
            seg("İlk Yayın Tarihi 19.03.2025", 0.6, 0.07),
            seg("Revizyon Tarihi 08.07.2026", 0.6, 0.09),
            seg("Revizyon No 01", 0.6, 0.11),
            seg("Sayfa No 1/1", 0.6, 0.13),
            seg("ÖĞRENCİNİN", 0.05, 0.2),
            seg("Adı Soyadı Deneme Öğrenci", 0.05, 0.23),
            seg("Öğrenci Numarası 202313709045", 0.05, 0.26),
            seg("STAJ YAPILAN YERİN", 0.05, 0.31),
            seg("Adı Örnek Firma", 0.05, 0.34),
            seg("Çalışan Sayısı 50", 0.05, 0.37),
            seg("Staj Bitiş Tarihi 28.08.2026", 0.5, 0.37),
            seg("Yapacağı Staj Türü ve", 0.5, 0.40),
            seg("Gün Sayısı Yaz stajı, 20 gün", 0.5, 0.418),
            seg("Ücret Alıyor mu? (E / H) - (**) E", 0.5, 0.445),
            seg("İŞVEREN VEYA YETKİLİNİN", 0.05, 0.5),
            seg("Adı Soyadı Örnek Yetkili", 0.05, 0.53),
          ],
        },
      ],
    };
    const ext = extractFieldsFromPreview(preview, { id: "pdf-narrow", type: "pdf", version: 1 });
    expect(ext.conflicts).toEqual([]);
    expect(ext.values).toMatchObject({
      formDocNumber: "KDYS.FR.0296",
      formFirstPublished: "19.03.2025",
      formRevisionDate: "08.07.2026",
      formRevisionNo: "01",
      formPageRef: "1/1",
      studentName: "Deneme Öğrenci",
      studentNumber: "202313709045",
      companyName: "Örnek Firma",
      employeeCount: "50",
      internshipEnd: "28.08.2026",
      declaredInternshipDays: "Yaz stajı, 20 gün",
      paidInternship: "E",
      authorityName: "Örnek Yetkili",
    });
  });

  it("does not guess bare ambiguous labels when no section heading is present", async () => {
    const bytes = buildSyntheticDocx({
      tables: [
        {
          rows: [
            ["Adı Soyadı", "Deneme Kişi"],
            ["Adı", "Örnek Firma"],
            ["E-Posta Adresi", "kisi@example.test"],
            ["Telefon No", "0500 000 00 00"],
          ],
        },
      ],
    });
    const res = await verifyDocument({
      bytes,
      document: { id: "docx-nosection", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    for (const ruleId of ["EK1-02", "EK1-04", "EK1-05", "EK1-07", "EK1-08", "EK1-15", "EK1-17", "EK1-18"]) {
      expect(res.findings.find((f) => f.ruleId === ruleId)?.status, ruleId).toBe("uncertain");
    }
  });

  it("splits student email/phone across slash, space, and newline without fabricating or silently fixing bad values", () => {
    expect(splitStudentEmailAndPhone("ogrenci@example.com / 0500 000 00 00")).toEqual({
      email: "ogrenci@example.com",
      phone: "0500 000 00 00",
    });
    expect(splitStudentEmailAndPhone("ogrenci@example.com 0500 000 00 00")).toEqual({
      email: "ogrenci@example.com",
      phone: "0500 000 00 00",
    });
    expect(splitStudentEmailAndPhone("ogrenci@example.com\n0500 000 00 00")).toEqual({
      email: "ogrenci@example.com",
      phone: "0500 000 00 00",
    });
    expect(splitStudentEmailAndPhone("0500 000 00 00 / ogrenci@example.com")).toEqual({
      email: "ogrenci@example.com",
      phone: "0500 000 00 00",
    });
    // Missing half must stay empty (never fabricated).
    expect(splitStudentEmailAndPhone("ogrenci@example.com")).toEqual({
      email: "ogrenci@example.com",
      phone: "",
    });
    expect(splitStudentEmailAndPhone("0500 000 00 00")).toEqual({
      email: "",
      phone: "0500 000 00 00",
    });
    // Malformed values preserved verbatim so rules flag them.
    expect(splitStudentEmailAndPhone("bozuk-eposta / 0500 000 00 00")).toEqual({
      email: "bozuk-eposta",
      phone: "0500 000 00 00",
    });
    expect(splitStudentEmailAndPhone("ogrenci ogrenci@example.com")).toEqual({
      email: "ogrenci ogrenci@example.com",
      phone: "",
    });
    expect(splitStudentEmailAndPhone("ogrenci@example.com / 12345")).toEqual({
      email: "ogrenci@example.com",
      phone: "12345",
    });
  });

  it("preserves EK1-03 national ID and nationality behavior in composite cell", async () => {
    // Valid foreign 99-prefixed ID (odd=9+0+0+0+1=10, even=9+0+0+0=9 -> 10th=(70-9)%10=1, sum=20 -> 11th=0)
    const validForeignId = "99000000110";

    const passWithNat = await verifyDocument({
      bytes: buildRealLayoutDocx({ nationalIdAndNationality: `${validForeignId} / Almanya` }),
      document: { id: "id-99-ok", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    expect(passWithNat.findings.find((f) => f.ruleId === "EK1-03")?.status).toBe("pass");

    const missingNat = await verifyDocument({
      bytes: buildRealLayoutDocx({ nationalIdAndNationality: validForeignId }),
      document: { id: "id-99-nonat", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    expect(missingNat.findings.find((f) => f.ruleId === "EK1-03")?.status).toBe("issue");

    const trailingSlash = await verifyDocument({
      bytes: buildRealLayoutDocx({ nationalIdAndNationality: `${validForeignId} /` }),
      document: { id: "id-99-slash", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    expect(trailingSlash.findings.find((f) => f.ruleId === "EK1-03")?.status).toBe("issue");

    const tcSuffix = await verifyDocument({
      bytes: buildRealLayoutDocx({ nationalIdAndNationality: "10000000146 / T.C." }),
      document: { id: "id-tc-suffix", type: "docx", version: 1 },
      ruleContext: referenceContext,
      uploadedAt: "2026-07-09",
      ai: defaultAi(),
    });
    expect(tcSuffix.findings.find((f) => f.ruleId === "EK1-03")?.status).toBe("pass");
  });

  it("keeps adjacent fields intact when any field is empty or invalid (DOCX and PDF matrix)", async () => {
    const cases: readonly {
      readonly key: keyof SyntheticFormData;
      readonly invalid: string;
      readonly ruleId: string;
      readonly expectedField: string;
      readonly expectedNeighborRule: string;
    }[] = [
      { key: "nationalIdAndNationality", invalid: "12345", ruleId: "EK1-03", expectedField: "nationalId", expectedNeighborRule: "EK1-02" },
      { key: "studentName", invalid: "A 123", ruleId: "EK1-02", expectedField: "studentName", expectedNeighborRule: "EK1-01" },
      { key: "studentNumber", invalid: "2023", ruleId: "EK1-01", expectedField: "studentNumber", expectedNeighborRule: "EK1-04" },
      { key: "studentContact", invalid: "bozuk / 0266 000 00 00", ruleId: "EK1-04", expectedField: "studentEmail", expectedNeighborRule: "EK1-05" },
      { key: "companyName", invalid: "-", ruleId: "EK1-05", expectedField: "companyName", expectedNeighborRule: "EK1-11" },
      { key: "abroadInternship", invalid: "X", ruleId: "EK1-11", expectedField: "abroadInternship", expectedNeighborRule: "EK1-06" },
      { key: "activityArea", invalid: "-", ruleId: "EK1-06", expectedField: "activityArea", expectedNeighborRule: "EK1-12" },
      { key: "internshipStart", invalid: "32.13.2026", ruleId: "EK1-12", expectedField: "internshipStart", expectedNeighborRule: "EK1-07" },
      { key: "companyPhone", invalid: "12345", ruleId: "EK1-07", expectedField: "companyPhone", expectedNeighborRule: "EK1-12" },
      { key: "internshipEnd", invalid: "01.08.2026", ruleId: "EK1-12", expectedField: "internshipEnd", expectedNeighborRule: "EK1-08" },
      { key: "declaredInternshipDays", invalid: "10 gün", ruleId: "EK1-26", expectedField: "declaredInternshipDays", expectedNeighborRule: "EK1-08" },
      { key: "companyEmail", invalid: "not-an-email", ruleId: "EK1-08", expectedField: "companyEmail", expectedNeighborRule: "EK1-09" },
      { key: "employeeCount", invalid: "0", ruleId: "EK1-09", expectedField: "employeeCount", expectedNeighborRule: "EK1-13" },
      { key: "saturdayWork", invalid: "Belki", ruleId: "EK1-13", expectedField: "saturdayWork", expectedNeighborRule: "EK1-10" },
      { key: "engineerInfo", invalid: "5", ruleId: "EK1-10", expectedField: "engineerInfo", expectedNeighborRule: "EK1-14" },
      { key: "paidInternship", invalid: "X", ruleId: "EK1-14", expectedField: "paidInternship", expectedNeighborRule: "EK1-15" },
      { key: "authorityName", invalid: "Yetkili 123", ruleId: "EK1-15", expectedField: "authorityName", expectedNeighborRule: "EK1-16" },
      { key: "authorityTitle", invalid: "-", ruleId: "EK1-16", expectedField: "authorityTitle", expectedNeighborRule: "EK1-17" },
      { key: "authorityEmail", invalid: "bad@", ruleId: "EK1-17", expectedField: "authorityEmail", expectedNeighborRule: "EK1-18" },
      { key: "authorityPhone", invalid: "1234567", ruleId: "EK1-18", expectedField: "authorityPhone", expectedNeighborRule: "EK1-21" },
      { key: "studentApprovalDate", invalid: "31.02.2026", ruleId: "EK1-21", expectedField: "studentApprovalDate", expectedNeighborRule: "EK1-18" },
    ];

    for (const c of cases) {
      // Empty case (DOCX)
      const emptyDocx = buildRealLayoutDocx({ [c.key]: "" });
      const emptyRes = await verifyDocument({
        bytes: emptyDocx,
        document: { id: `empty-${c.key}`, type: "docx", version: 1 },
        ruleContext: referenceContext,
        uploadedAt: "2026-07-01",
        ai: defaultAi(),
      });
      expect(emptyRes.conflicts, `empty docx ${c.key} conflicts`).toEqual([]);
      expect(emptyRes.findings.find((f) => f.ruleId === c.ruleId)?.status, `empty docx ${c.key} -> ${c.ruleId}`).toBe("issue");
      expect(emptyRes.findings.find((f) => f.ruleId === c.expectedNeighborRule)?.status, `empty docx ${c.key} neighbor ${c.expectedNeighborRule}`).toBe("pass");

      // Invalid case (DOCX)
      const invalidDocx = buildRealLayoutDocx({ [c.key]: c.invalid });
      const invalidRes = await verifyDocument({
        bytes: invalidDocx,
        document: { id: `invalid-${c.key}`, type: "docx", version: 1 },
        ruleContext: referenceContext,
        uploadedAt: "2026-07-01",
        ai: defaultAi(),
      });
      expect(invalidRes.conflicts, `invalid docx ${c.key} conflicts`).toEqual([]);
      expect(invalidRes.findings.find((f) => f.ruleId === c.ruleId)?.status, `invalid docx ${c.key} -> ${c.ruleId}`).toBe("issue");
      expect(invalidRes.findings.find((f) => f.ruleId === c.expectedNeighborRule)?.status, `invalid docx ${c.key} neighbor ${c.expectedNeighborRule}`).toBe("pass");

      // Empty & invalid cases (PDF preview)
      const emptyPdfExt = extractFieldsFromPreview(buildTurkishPdfPreview({ [c.key]: "" }), { id: `pdf-empty-${c.key}`, type: "pdf", version: 1 });
      expect(emptyPdfExt.conflicts, `empty pdf ${c.key} conflicts`).toEqual([]);
      expect((emptyPdfExt.values as Record<string, string | undefined>)[c.expectedField], `empty pdf ${c.key}`).toBe("");

      const invalidPdfExt = extractFieldsFromPreview(buildTurkishPdfPreview({ [c.key]: c.invalid }), { id: `pdf-inv-${c.key}`, type: "pdf", version: 1 });
      expect(invalidPdfExt.conflicts, `invalid pdf ${c.key} conflicts`).toEqual([]);
      expect((invalidPdfExt.values as Record<string, string | undefined>)[c.expectedField], `invalid pdf ${c.key}`).toBe(
        c.key === "studentContact" ? "bozuk" : c.invalid,
      );
    }
  });

  it("prevents untrusted Etiket: değer inside a value cell from overwriting another field", async () => {
    const injectedDocx = buildRealLayoutDocx({
      companyName: "Örnek Firma\nÖğrenci Numarası: 202213709001",
      activityArea: "student.number=202213709002",
      authorityTitle: "Öğrenci E-posta: evil@attacker.test",
    });

    for (const [label, ai] of [["ai-off", { disabled: true }], ["ai-on", defaultAi()]] as const) {
      const res = await verifyDocument({
        bytes: injectedDocx,
        document: { id: `inj-${label}`, type: "docx", version: 1 },
        ruleContext: referenceContext,
        uploadedAt: "2026-07-09",
        ai,
      });
      expect(res.conflicts, label).toEqual([]);
      expect(res.findings.find((f) => f.ruleId === "EK1-01")?.observed, label).toBe("202313709045");
      expect(res.findings.find((f) => f.ruleId === "EK1-01")?.status, label).toBe("pass");
      expect(res.findings.find((f) => f.ruleId === "EK1-04")?.observed, label).toContain("deneme.ogrenci@example.com");
      expect(res.findings.find((f) => f.ruleId === "EK1-04")?.status, label).toBe("pass");
    }
  });

  it("reads WinAnsi-safe real-layout PDF bytes end-to-end through readDocument", async () => {
    const bytes = buildRealLayoutPdf();
    const read = await readDocument(bytes, { id: "real-pdf-bytes", type: "pdf", version: 1 });
    expect(read.needsOcr).toBe(false);
    const ext = extractFieldsFromPreview(read.preview, { id: "real-pdf-bytes", type: "pdf", version: 1 });
    // Standard Helvetica Type1 WinAnsi supports ü/ö/ç (header labels here) but not ş/ğ/ı/İ.
    expect(ext.conflicts).toEqual([]);
    expect(ext.values.formDocNumber).toBe("KDYS.FR.0296");
    expect(ext.values.formRevisionDate).toBe("08.07.2026");
    expect(ext.values.formRevisionNo).toBe("01");
    expect(ext.values.formPageRef).toBe("1/1");
  });

  function evaluateExtractedKRules(
    preview: ReturnType<typeof buildTurkishPdfPreview>,
    docId: string,
  ) {
    const doc = { id: docId, type: "pdf" as const, version: 1 };
    const ext = extractFieldsFromPreview(preview, doc);
    const values: RuleValues = ext.uncertainFields.size > 0
      ? {
          ...ext.values,
          uploadedAt: "2026-07-01",
          uncertainFields: [...ext.uncertainFields] as NonNullable<RuleValues["uncertainFields"]>,
        }
      : {
          ...ext.values,
          uploadedAt: "2026-07-01",
        };
    const findings = new Map(
      K_RULES.map((ruleId) => [ruleId, evaluateRule(ruleId, { document: doc, values }, referenceContext).status]),
    );
    return { ext, findings };
  }

  function buildWordExportLikePdfPreview(options: {
    readonly studentPhoneLine?: string | null;
    readonly companyNameLines?: readonly { text: string; y: number }[];
    readonly companyActivityArea?: string;
    readonly emailLines?: readonly { text: string; x?: number; y: number; w?: number; h?: number }[];
    readonly declaredLabelLines?: readonly { text: string; x?: number; y: number; w?: number; h?: number }[];
    readonly declaredValue?: string;
    readonly declaredValueY?: number;
  } = {}) {
    const seg = (text: string, x: number, y: number, w = 0.18, h = 0.012) => ({
      text,
      location: { kind: "page_region" as const, page: 1, x, y, width: w, height: h },
    });

    const emailSegments = options.emailLines !== undefined
      ? options.emailLines.map((l) => seg(l.text, l.x ?? 0.475, l.y, l.w ?? 0.25, l.h ?? 0.0143))
      : [
          seg("E-Posta Adresi /Telefon deneme.ogrenci@example.com", 0.475, 0.3392, 0.4564, 0.0143),
          seg("No", 0.475, 0.3532, 0.0206, 0.0120),
          ...(options.studentPhoneLine === null
            ? []
            : [seg(options.studentPhoneLine ?? "/ 0500 000 00 00", 0.677, 0.3558, 0.1366, 0.0143)]),
        ];

    const companyNameSegments = options.companyNameLines !== undefined
      ? options.companyNameLines.map((l) => seg(l.text, 0.231, l.y, 0.22, 0.0143))
      : [seg("Örnek Kurgu Yazılım", 0.231, 0.3868, 0.1769, 0.0143)];

    const declaredLabelSegments = options.declaredLabelLines !== undefined
      ? options.declaredLabelLines.map((l) => seg(l.text, l.x ?? 0.511, l.y, l.w ?? 0.18, l.h ?? 0.012))
      : [
          seg("Yapacağı Staj Türü ve Gün", 0.511, 0.4555, 0.1839, 0.0120),
          seg("Sayısı", 0.511, 0.4692, 0.0411, 0.0120),
        ];

    return {
      kind: "pdf" as const,
      pageCount: 1,
      hasEmbeddedText: true,
      pages: [
        {
          page: 1,
          segments: [
            seg("ZORUNLU STAJ KABUL FORMU (Yaz stajı)", 0.234, 0.1026, 0.378, 0.0131),
            seg("Doküman No", 0.671, 0.0430, 0.077, 0.0094),
            seg("KDYS.FR.0296", 0.792, 0.0430, 0.089, 0.0094),
            seg("İlk Yayın Tarihi", 0.671, 0.0624, 0.094, 0.0094),
            seg("19.03.2025", 0.792, 0.0624, 0.060, 0.0094),
            seg("Revizyon Tarihi", 0.671, 0.0798, 0.093, 0.0094),
            seg("08.07.2026", 0.792, 0.0792, 0.060, 0.0094),
            seg("Revizyon No", 0.671, 0.0975, 0.073, 0.0094),
            seg("01", 0.792, 0.0975, 0.013, 0.0094),
            seg("Sayfa No", 0.671, 0.1177, 0.052, 0.0094),
            seg("1/1", 0.792, 0.1177, 0.017, 0.0094),
            seg("EK-1", 0.875, 0.1562, 0.042, 0.0131),

            seg("ÖĞRENCİNİN", 0.445, 0.2625, 0.111, 0.0120),
            seg("T.C. Kimlik No/ Uyruğu", 0.069, 0.2768, 0.167, 0.0120),
            seg("10000000146", 0.273, 0.2765, 0.111, 0.0143),
            seg("Yok", 0.677, 0.2765, 0.035, 0.0143),
            seg("Daha Önce kabul edilen", 0.486, 0.2873, 0.162, 0.0120),
            seg("Adı Soyadı", 0.069, 0.2942, 0.076, 0.0120),
            seg("Deneme Öğrenci", 0.273, 0.2939, 0.137, 0.0143),
            seg("Staj Gün Sayıları Ve", 0.497, 0.3010, 0.140, 0.0120),
            seg("Doğum Tarihi", 0.069, 0.3116, 0.096, 0.0120),
            seg("01.01.2004", 0.273, 0.3113, 0.091, 0.0143),
            seg("Türleri", 0.543, 0.3147, 0.047, 0.0120),
            seg("(Gün-Ay-Yıl)", 0.069, 0.3253, 0.093, 0.0120),
            seg("Öğrenci Numarası", 0.069, 0.3395, 0.124, 0.0120),
            seg("202313709045", 0.273, 0.3392, 0.121, 0.0143),
            ...emailSegments,

            seg("STAJ YAPILAN YERİN", 0.410, 0.3729, 0.180, 0.0120),
            seg("Yurtdışı Stajımı? (E/H)", 0.511, 0.3874, 0.125, 0.0094),
            ...companyNameSegments,
            seg("H", 0.757, 0.3868, 0.015, 0.0143),
            seg("Adı", 0.069, 0.3968, 0.025, 0.0120),
            seg("(E İse Öğrenci Kendi İmkanlarıyla SGK", 0.511, 0.3985, 0.217, 0.0094),
            seg("Yaptırır)", 0.511, 0.4093, 0.047, 0.0094),
            seg("Faaliyet Alanı", 0.069, 0.4222, 0.096, 0.0120),
            seg(options.companyActivityArea ?? "Yazılım geliştirme", 0.231, 0.4202, 0.151, 0.0143),
            seg("Staj Başlama Tarihi", 0.511, 0.4222, 0.134, 0.0120),
            seg("03.08.2026", 0.757, 0.4202, 0.091, 0.0143),
            seg("Telefon No", 0.069, 0.4396, 0.077, 0.0120),
            seg("0266 000 00 00", 0.231, 0.4379, 0.126, 0.0143),
            seg("Staj Bitiş Tarihi", 0.511, 0.4396, 0.107, 0.0120),
            seg("28.08.2026", 0.757, 0.4379, 0.091, 0.0143),
            seg("Faks No", 0.069, 0.4570, 0.057, 0.0120),
            ...declaredLabelSegments,
            seg(options.declaredValue ?? "Yaz stajı, 20 gün", 0.757, options.declaredValueY ?? 0.4552, 0.137, 0.0143),
            seg("E-Posta Adresi", 0.069, 0.4778, 0.101, 0.0120),
            seg("bilgi@ornekkurgu.example.com", 0.231, 0.4726, 0.262, 0.0143),
            seg("Cumartesi günü Çalışılıyor mu? (E /", 0.511, 0.4971, 0.220, 0.0108),
            seg("Çalışan Sayısı", 0.069, 0.5026, 0.096, 0.0120),
            seg("50", 0.231, 0.4969, 0.020, 0.0143),
            seg("H", 0.757, 0.4969, 0.015, 0.0143),
            seg("H)", 0.511, 0.5094, 0.016, 0.0108),
            seg("Mühendis Sayısı", 0.069, 0.5222, 0.113, 0.0120),
            seg("2 (Bilgisayar Mühendisi)", 0.231, 0.5220, 0.203, 0.0143),
            seg("E", 0.757, 0.5220, 0.012, 0.0143),
            seg("Ücret Alıyor mu? (E / H) - (**)", 0.511, 0.5291, 0.216, 0.0120),
            seg("(Alan belirtilmesi)", 0.069, 0.5359, 0.125, 0.0120),

            seg("İŞVEREN VEYA YETKİLİNİN", 0.384, 0.5502, 0.234, 0.0120),
            seg("Adı Soyadı", 0.062, 0.5658, 0.076, 0.0120),
            seg("Örnek Yetkili", 0.203, 0.5644, 0.111, 0.0143),
            seg("Görev Unvanı", 0.062, 0.5835, 0.100, 0.0120),
            seg("Yazılım Müdürü", 0.203, 0.5818, 0.135, 0.0143),
            seg("E-Posta adresi", 0.062, 0.6009, 0.097, 0.0120),
            seg("yetkili@ornekkurgu.example.com", 0.203, 0.5992, 0.276, 0.0143),
            seg("İmza / Kaşe", 0.648, 0.6009, 0.080, 0.0120),
            seg("Telefon No", 0.062, 0.6183, 0.077, 0.0120),
            seg("0500 000 00 01", 0.203, 0.6166, 0.126, 0.0143),

            seg("ÖĞRENCİNİN ONAYI", 0.066, 0.6556, 0.171, 0.0120),
            seg("BÖLÜM STAJ KOMİSYON YETKİLİSİ ONAYI", 0.500, 0.6556, 0.360, 0.0120),
            seg("Tarih: 01.07.2026", 0.066, 0.7967, 0.121, 0.0120),
            seg("İmza:", 0.321, 0.7967, 0.038, 0.0120),
          ],
        },
      ],
    };
  }

  it("reads Word-export PDF layout with merged label+email line, second-line phone, and vertically-offset company name", () => {
    const { ext, findings } = evaluateExtractedKRules(buildWordExportLikePdfPreview(), "pdf-word-export");
    expect(ext.conflicts).toEqual([]);
    expect(ext.uncertainFields.size).toBe(0);
    expect(ext.values.studentEmail).toBe("deneme.ogrenci@example.com");
    expect(ext.values.studentPhone).toBe("0500 000 00 00");
    expect(ext.values.companyName).toBe("Örnek Kurgu Yazılım");
    expect(ext.values.abroadInternship).toBe("H");
    expect(ext.values.activityArea).toBe("Yazılım geliştirme");
    for (const ruleId of K_RULES) {
      expect(findings.get(ruleId), ruleId).toBe("pass");
    }
  });

  it("reports only the missing rule as issue when student phone or company name alone is blank in Word-export PDF layout", () => {
    const noPhone = evaluateExtractedKRules(
      buildWordExportLikePdfPreview({ studentPhoneLine: null }),
      "pdf-no-phone",
    );
    expect(noPhone.ext.conflicts).toEqual([]);
    expect(noPhone.ext.uncertainFields.size).toBe(0);
    expect(noPhone.ext.values.studentEmail).toBe("deneme.ogrenci@example.com");
    expect(noPhone.ext.values.studentPhone).toBe("");
    for (const ruleId of K_RULES) {
      expect(noPhone.findings.get(ruleId), `no-phone ${ruleId}`).toBe(ruleId === "EK1-04" ? "issue" : "pass");
    }

    const noCompany = evaluateExtractedKRules(
      buildWordExportLikePdfPreview({ companyNameLines: [] }),
      "pdf-no-company",
    );
    expect(noCompany.ext.conflicts).toEqual([]);
    expect(noCompany.ext.uncertainFields.size).toBe(0);
    expect(noCompany.ext.values.companyName).toBe("");
    expect(noCompany.ext.values.abroadInternship).toBe("H");
    expect(noCompany.ext.values.activityArea).toBe("Yazılım geliştirme");
    for (const ruleId of K_RULES) {
      expect(noCompany.findings.get(ruleId), `no-company ${ruleId}`).toBe(ruleId === "EK1-05" ? "issue" : "pass");
    }
  });

  it("handles two-line company name, two-line student email/phone, 1/2/3-line labels, and marks ambiguous fragments uncertain", () => {
    // 1. Clean 2-line wrapped company name inside the cell + 2-line email/phone without slash + 3-line non-ignored label
    const wrapped = evaluateExtractedKRules(
      buildWordExportLikePdfPreview({
        companyNameLines: [
          { text: "Örnek Uzun Kurgu Yazılım", y: 0.3868 },
          { text: "Teknolojileri A.Ş.", y: 0.4020 },
        ],
        emailLines: [
          { text: "E-Posta Adresi /", x: 0.475, y: 0.3392, w: 0.14, h: 0.012 },
          { text: "Telefon No", x: 0.475, y: 0.3532, w: 0.09, h: 0.012 },
          { text: "deneme.ogrenci@example.com", x: 0.677, y: 0.3392, w: 0.25, h: 0.0143 },
          { text: "0500 000 00 00", x: 0.677, y: 0.3558, w: 0.14, h: 0.0143 },
        ],
        declaredLabelLines: [
          { text: "Yapacağı Staj", x: 0.511, y: 0.455, w: 0.11, h: 0.010 },
          { text: "Türü ve", x: 0.511, y: 0.466, w: 0.06, h: 0.010 },
          { text: "Gün Sayısı", x: 0.511, y: 0.477, w: 0.09, h: 0.010 },
        ],
        declaredValueY: 0.464,
      }),
      "pdf-wrapped-clean",
    );
    expect(wrapped.ext.conflicts).toEqual([]);
    expect(wrapped.ext.uncertainFields.size).toBe(0);
    expect(wrapped.ext.values.companyName).toBe("Örnek Uzun Kurgu Yazılım Teknolojileri A.Ş.");
    expect(wrapped.ext.values.activityArea).toBe("Yazılım geliştirme");
    expect(wrapped.ext.values.studentEmail).toBe("deneme.ogrenci@example.com");
    expect(wrapped.ext.values.studentPhone).toBe("0500 000 00 00");
    expect(wrapped.ext.values.declaredInternshipDays).toBe("Yaz stajı, 20 gün");
    for (const ruleId of K_RULES) {
      expect(wrapped.findings.get(ruleId), `wrapped ${ruleId}`).toBe("pass");
    }

    // 2. Ambiguous second line of company name sitting between Adı and Faaliyet Alanı -> uncertain (not half value!)
    const ambiguousCompany = evaluateExtractedKRules(
      buildWordExportLikePdfPreview({
        companyNameLines: [
          { text: "Örnek Uzun Kurgu Yazılım", y: 0.3868 },
          { text: "Teknolojileri A.Ş.", y: 0.4090 },
        ],
      }),
      "pdf-ambiguous-company",
    );
    expect(ambiguousCompany.ext.uncertainFields.has("companyName")).toBe(true);
    expect(ambiguousCompany.ext.values.companyName).toBeUndefined();
    expect(ambiguousCompany.findings.get("EK1-05")).toBe("uncertain");
    expect(ambiguousCompany.findings.get("EK1-06")).toBe("uncertain");

    // 3. Unresolvable phone fragment directly under merged label x0 -> uncertain (not false issue!)
    const ambiguousPhone = evaluateExtractedKRules(
      buildWordExportLikePdfPreview({
        emailLines: [
          { text: "E-Posta Adresi /Telefon deneme.ogrenci@example.com", x: 0.475, y: 0.3392, w: 0.4564, h: 0.0143 },
          { text: "No", x: 0.475, y: 0.3532, w: 0.0206, h: 0.0120 },
          { text: "/ 0500 000 00 00", x: 0.475, y: 0.3655, w: 0.1366, h: 0.0143 },
        ],
      }),
      "pdf-ambiguous-phone",
    );
    expect(ambiguousPhone.ext.uncertainFields.has("studentEmail")).toBe(true);
    expect(ambiguousPhone.ext.uncertainFields.has("studentPhone")).toBe(true);
    expect(ambiguousPhone.findings.get("EK1-04")).toBe("uncertain");
  });

  it("keeps the missing calendar end uncertain and names the internship year", () => {
    const finding = evaluateRule(
      "EK1-26",
      {
        document: { id: "calendar-2027", type: "pdf", version: 1 },
        values: {
          internshipStart: "03.08.2027",
          internshipEnd: "28.08.2027",
          saturdayWork: "H",
          declaredInternshipDays: "20 gün",
        },
      },
      {
        ...referenceContext,
        calendar: { internshipWindows: [{ year: 2027, start: "2027-07-03" }] },
      },
    );

    expect(finding.status).toBe("uncertain");
    expect(finding.explanation).toBe("2027 yaz stajı için son tarih henüz yayımlanmadı; komisyon kontrol edecek.");
    expect(finding.explanation).not.toContain("2027-09");
  });
});
