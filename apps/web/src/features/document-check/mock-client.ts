/**
 * YALNIZ GELİŞTİRME VE TEST İÇİNDİR — production derlemesine girmez.
 * api_sozlesmeleri.md §2.3–2.5 ile bire bir aynı alan adlarıyla sentetik yanıtlar döner.
 */
import { DocumentCheckApiError } from "./client.js";
import { buildSyntheticEk1Pdf, buildSyntheticScanPng } from "./mock-fixtures.js";
import type {
  AiExecution,
  AnalysisJobDetailResponse,
  ApplicationDocumentsResponse,
  CreateAnalysisJobRequest,
  CreateAnalysisJobResponse,
  DocumentCheckClient,
  DocumentFindingItem,
  DocumentPreviewContentResponse,
  DocumentVersionFindingsResponse,
  DocumentVersionsResponse,
} from "./types.js";

export type MockScenarioId =
  | "pdf"
  | "image"
  | "docx"
  | "xlsx"
  | "queued"
  | "failed"
  | "empty"
  | "unauthorized"
  | "not_found"
  | "network_error";

export const MOCK_SCENARIO_OPTIONS: readonly { readonly id: MockScenarioId; readonly label: string }[] = [
  { id: "pdf", label: "PDF (2 sayfa, 90°)" },
  { id: "image", label: "PNG görüntü" },
  { id: "docx", label: "DOCX" },
  { id: "xlsx", label: "XLSX" },
  { id: "queued", label: "Sırada / Sürüyor" },
  { id: "failed", label: "Başarısız + Yeniden dene" },
  { id: "empty", label: "Bulgu yok" },
  { id: "unauthorized", label: "Oturum bitti" },
  { id: "not_found", label: "Bulunamadı" },
  { id: "network_error", label: "Bağlantı hatası" },
];

const MOCK_AI: AiExecution = {
  mode: "mock",
  isMock: true,
  providerId: "mock-local",
  modelId: "mock-vision-v1",
  modelVersion: "1.0.0-mock",
  taskProfileId: "ek1-document-check",
  taskProfileVersion: "v1",
};

const UNTRUSTED_XSS_SAMPLE = "<script>alert('xss')</script><b>HTML etiketi düz metin olmalı</b>";

interface ScenarioDataset {
  readonly versions: DocumentVersionsResponse;
  readonly previews: Record<string, DocumentPreviewContentResponse>;
  readonly findings: Record<string, DocumentVersionFindingsResponse>;
  readonly binaries?: Record<string, Uint8Array>;
  readonly jobs?: Record<string, AnalysisJobDetailResponse[]>;
}

function buildPdfScenario(documentId: string): ScenarioDataset {
  const v1Pdf = buildSyntheticEk1Pdf(1);
  const v2Pdf = buildSyntheticEk1Pdf(2);

  const v1Findings: DocumentFindingItem[] = [
    {
      findingId: "f-pdf-phone-missing",
      ruleId: "EK1-07",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "issue",
      sourceType: "deterministic_rule",
      blocksSubmission: true,
      requiresHumanReview: false,
      expectedValue: "Geçerli firma telefon numarası (alan kodlu)",
      observedValue: "Boş bırakılmış",
      summary: "Firma telefonu boş bırakılmış.",
      recommendedAction: "Firmanın telefon numarasını alan koduyla doldurup yeni sürüm yükle.",
      location: { kind: "page_region", page: 1, x: 0.4958, y: 0.2993, width: 0.4286, height: 0.0594 },
    },
    {
      findingId: "f-pdf-phone-ocr-note",
      ruleId: "EK1-07M",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "uncertain",
      sourceType: "ai",
      blocksSubmission: false,
      requiresHumanReview: true,
      expectedValue: "Kaşe veya iletişim alanında telefon",
      observedValue: "Okunamadı",
      summary: "Kaşe bölgesinde de telefon numarası tespit edilemedi.",
      recommendedAction: "Telefon alanını formda açıkça doldur; gerekirse komisyon kaşeden kontrol eder.",
      location: { kind: "page_region", page: 1, x: 0.4958, y: 0.2993, width: 0.4286, height: 0.0594 },
      aiExecution: MOCK_AI,
    },
    {
      findingId: "f-pdf-days-short",
      ruleId: "EK1-13",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "issue",
      sourceType: "deterministic_rule",
      blocksSubmission: true,
      requiresHumanReview: false,
      expectedValue: "En az 20 iş günü",
      observedValue: "19 iş günü (5 Temmuz 2027 - 30 Temmuz 2027)",
      summary: "Staj süresi 19 iş günü görünüyor; 15 Temmuz resmî tatil sayılmaz.",
      recommendedAction: "Bitiş tarihini en az 20 iş günü olacak şekilde güncelle (ör. 2 Ağustos 2027).",
      location: { kind: "page_region", page: 1, x: 0.4958, y: 0.4121, width: 0.4286, height: 0.0594 },
    },
    {
      findingId: "f-pdf-wet-signature",
      ruleId: "EK1-20",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "uncertain",
      sourceType: "ai",
      blocksSubmission: false,
      requiresHumanReview: true,
      expectedValue: "Islak imza ve firma kaşesi",
      observedValue: "Görsel netliği düşük",
      summary: "İmzanın ıslak imza olduğu net doğrulanamadı.",
      recommendedAction: "Gönderimi durdurmaz. İstersen daha net taranmış sürüm yükleyebilir veya komisyon incelemesine bırakabilirsin.",
      location: { kind: "page_region", page: 1, x: 0.0756, y: 0.5903, width: 0.8487, height: 0.1247 },
      aiExecution: MOCK_AI,
    },
    {
      findingId: "f-pdf-page2-rotated-date",
      ruleId: "EK1-18",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "issue",
      sourceType: "deterministic_rule",
      blocksSubmission: true,
      requiresHumanReview: false,
      expectedValue: "Onay tarihi (GG.AA.YYYY)",
      observedValue: "Tarih eksik",
      summary: "Ek sayfadaki (Sayfa 2, yatay) yetkili imza tarihi boş.",
      recommendedAction: "Ek sayfadaki yetkili imza tarihini doldurup belgeyi yeniden yükle.",
      location: { kind: "page_region", page: 2, x: 0.095, y: 0.2521, width: 0.4038, height: 0.2017 },
    },
    {
      findingId: "f-pdf-student-ok",
      ruleId: "EK1-01",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "pass",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      requiresHumanReview: false,
      expectedValue: "Ad soyad ve öğrenci numarası dolu",
      observedValue: "Deniz Aksoy · 202313709042",
      summary: "Öğrenci kimlik bilgileri kurala uygun.",
      recommendedAction: "Bir işlem gerekmiyor.",
      location: { kind: "page_region", page: 1, x: 0.0756, y: 0.1271, width: 0.4202, height: 0.0594 },
    },
    {
      findingId: "f-pdf-doc-not-applicable",
      ruleId: "EK1-15",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "not_applicable",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      requiresHumanReview: false,
      summary: "Cumartesi çalışması işaretlenmediği için ek çalışma beyanı uygulanmaz.",
      recommendedAction: "Bir işlem gerekmiyor.",
      location: { kind: "document" },
    },
    {
      findingId: "f-pdf-doc-tech-error",
      ruleId: "EK1-22",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "technical_error",
      sourceType: "system",
      blocksSubmission: false,
      requiresHumanReview: true,
      summary: "Belge üstbilgi görsel servisi geçici olarak yanıt vermedi.",
      recommendedAction: "Bu durum sistem kaynaklıdır ve gönderimi durdurmaz. Analizi yeniden deneyebilir veya komisyon incelemesine bırakabilirsin.",
      location: { kind: "document" },
      aiExecution: MOCK_AI,
    },
  ];

  const v2Findings: DocumentFindingItem[] = [
    {
      findingId: "f-pdf-v2-phone-ok",
      ruleId: "EK1-07",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "pass",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      requiresHumanReview: false,
      expectedValue: "Geçerli firma telefon numarası",
      observedValue: "0266 555 01 42",
      summary: "Firma telefonu bu sürümde kurala uyuyor.",
      recommendedAction: "Bir işlem gerekmiyor.",
      location: { kind: "page_region", page: 1, x: 0.4958, y: 0.2993, width: 0.4286, height: 0.0594 },
    },
    {
      findingId: "f-pdf-v2-days-ok",
      ruleId: "EK1-13",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "pass",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      requiresHumanReview: false,
      expectedValue: "En az 20 iş günü",
      observedValue: "20 iş günü (5 Temmuz 2027 - 2 Ağustos 2027)",
      summary: "Staj süresi 20 iş günü olarak doğrulandı.",
      recommendedAction: "Bir işlem gerekmiyor.",
      location: { kind: "page_region", page: 1, x: 0.4958, y: 0.4121, width: 0.4286, height: 0.0594 },
    },
    {
      findingId: "f-pdf-v2-wet-signature",
      ruleId: "EK1-20",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "uncertain",
      sourceType: "ai",
      blocksSubmission: false,
      requiresHumanReview: true,
      expectedValue: "Islak imza ve firma kaşesi",
      observedValue: "Görsel kontrol önerildi",
      summary: "İmzanın ıslak olduğu komisyon incelemesine bırakıldı.",
      recommendedAction: "Gönderimi engellemez; komisyon inceleyecektir.",
      location: { kind: "page_region", page: 1, x: 0.0756, y: 0.5903, width: 0.8487, height: 0.1247 },
      aiExecution: MOCK_AI,
    },
    {
      findingId: "f-pdf-v2-page2-ok",
      ruleId: "EK1-18",
      ruleSetVersionId: "rsv-2027-yaz-v1",
      status: "pass",
      sourceType: "deterministic_rule",
      blocksSubmission: false,
      requiresHumanReview: false,
      expectedValue: "Onay tarihi dolu",
      observedValue: "10 Haziran 2027",
      summary: "Ek sayfadaki yetkili imza tarihi doldurulmuş.",
      recommendedAction: "Bir işlem gerekmiyor.",
      location: { kind: "page_region", page: 2, x: 0.095, y: 0.2521, width: 0.4038, height: 0.2017 },
    },
  ];

  return {
    versions: {
      documentId,
      applicationDocumentType: "EK-1 formu",
      currentVersionId: "ver-pdf-2",
      items: [
        {
          versionId: "ver-pdf-2",
          versionNumber: 2,
          isCurrent: true,
          sha256: "mock-sha256-pdf-v2",
          mimeType: "application/pdf",
          byteSize: v1Pdf.byteLength,
          scanStatus: "clean",
          latestAnalysisRunId: "run-pdf-2",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-02T11:30:00Z",
        },
        {
          versionId: "ver-pdf-1",
          versionNumber: 1,
          isCurrent: false,
          sha256: "mock-sha256-pdf-v1",
          mimeType: "application/pdf",
          byteSize: v2Pdf.byteLength,
          scanStatus: "clean",
          latestAnalysisRunId: "run-pdf-1",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-01T09:15:00Z",
        },
      ],
    },
    previews: {
      "ver-pdf-2": {
        versionId: "ver-pdf-2",
        applicationDocumentType: "EK-1 formu",
        contentKind: "pdf",
        safeContent: {
          kind: "pdf",
          pageCount: 2,
          hasEmbeddedText: true,
          pages: [
            { page: 1, segments: [] },
            { page: 2, segments: [] },
          ],
        },
      },
      "ver-pdf-1": {
        versionId: "ver-pdf-1",
        applicationDocumentType: "EK-1 formu",
        contentKind: "pdf",
        safeContent: {
          kind: "pdf",
          pageCount: 2,
          hasEmbeddedText: true,
          pages: [
            { page: 1, segments: [] },
            { page: 2, segments: [] },
          ],
        },
      },
    },
    findings: {
      "ver-pdf-2": {
        documentVersionId: "ver-pdf-2",
        isCurrentVersion: true,
        analysisRunId: "run-pdf-2",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: v1Findings,
      },
      "ver-pdf-1": {
        documentVersionId: "ver-pdf-1",
        isCurrentVersion: false,
        analysisRunId: "run-pdf-1",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: v2Findings,
      },
    },
    binaries: {
      "ver-pdf-2": v1Pdf,
      "ver-pdf-1": v2Pdf,
    },
  };
}

function buildImageScenario(documentId: string): ScenarioDataset {
  const pngV2 = buildSyntheticScanPng(2);
  const pngV1 = buildSyntheticScanPng(1);

  return {
    versions: {
      documentId,
      applicationDocumentType: "Taranmış EK-1 görüntüsü",
      currentVersionId: "ver-img-2",
      items: [
        {
          versionId: "ver-img-2",
          versionNumber: 2,
          isCurrent: true,
          sha256: "mock-sha256-img-v2",
          mimeType: "image/png",
          byteSize: pngV2.byteLength,
          scanStatus: "clean",
          latestAnalysisRunId: "run-img-2",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-03T10:00:00Z",
        },
        {
          versionId: "ver-img-1",
          versionNumber: 1,
          isCurrent: false,
          sha256: "mock-sha256-img-v1",
          mimeType: "image/png",
          byteSize: pngV1.byteLength,
          scanStatus: "clean",
          latestAnalysisRunId: "run-img-1",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-01T14:20:00Z",
        },
      ],
    },
    previews: {
      "ver-img-2": {
        versionId: "ver-img-2",
        applicationDocumentType: "Taranmış EK-1 görüntüsü",
        contentKind: "image",
        safeContent: {
          kind: "image",
          width: 640,
          height: 440,
          segments: [],
        },
      },
      "ver-img-1": {
        versionId: "ver-img-1",
        applicationDocumentType: "Taranmış EK-1 görüntüsü",
        contentKind: "image",
        safeContent: {
          kind: "image",
          width: 640,
          height: 440,
          segments: [],
        },
      },
    },
    findings: {
      "ver-img-2": {
        documentVersionId: "ver-img-2",
        isCurrentVersion: true,
        analysisRunId: "run-img-2",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: [
          {
            findingId: "f-img-v2-phone-ok",
            ruleId: "EK1-07",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "pass",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            requiresHumanReview: false,
            expectedValue: "Telefon alanı dolu",
            observedValue: "0266 555 01 42",
            summary: "Telefon alanı güncel taramada okundu.",
            recommendedAction: "Bir işlem gerekmiyor.",
            location: { kind: "page_region", page: 1, x: 0.5125, y: 0.2091, width: 0.4375, height: 0.1727 },
          },
          {
            findingId: "f-img-v2-stamp",
            ruleId: "EK1-20",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            requiresHumanReview: true,
            expectedValue: "Islak imza ve kaşe",
            observedValue: "Kaşe net, imza komisyon onayına bırakıldı",
            summary: "İmza ve kaşe alanı komisyon tarafından görsel olarak doğrulanacak.",
            recommendedAction: "Gönderimi engellemez; başvurunu gönderebilirsin.",
            location: { kind: "page_region", page: 1, x: 0.05, y: 0.6636, width: 0.9, height: 0.2545 },
            aiExecution: MOCK_AI,
          },
        ],
      },
      "ver-img-1": {
        documentVersionId: "ver-img-1",
        isCurrentVersion: false,
        analysisRunId: "run-img-1",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: [
          {
            findingId: "f-img-v1-phone-missing",
            ruleId: "EK1-07",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "issue",
            sourceType: "deterministic_rule",
            blocksSubmission: true,
            requiresHumanReview: false,
            expectedValue: "Alan kodlu firma telefonu",
            observedValue: "Boş alan",
            summary: "Eski taramada sağ üstteki telefon alanı boş.",
            recommendedAction: "Alanı doldurup güncel sürümü kullan.",
            location: { kind: "page_region", page: 1, x: 0.5125, y: 0.2091, width: 0.4375, height: 0.1727 },
          },
          {
            findingId: "f-img-v1-stamp",
            ruleId: "EK1-20",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            requiresHumanReview: true,
            summary: "Kaşe okunabilirliği düşük görünüyor.",
            recommendedAction: "Gönderimi durdurmaz; komisyon inceleyecek.",
            location: { kind: "page_region", page: 1, x: 0.05, y: 0.6636, width: 0.9, height: 0.2545 },
            aiExecution: MOCK_AI,
          },
        ],
      },
    },
    binaries: {
      "ver-img-2": pngV2,
      "ver-img-1": pngV1,
    },
  };
}

function buildDocxScenario(documentId: string): ScenarioDataset {
  return {
    versions: {
      documentId,
      applicationDocumentType: "Staj dilekçesi",
      currentVersionId: "ver-docx-1",
      items: [
        {
          versionId: "ver-docx-1",
          versionNumber: 1,
          isCurrent: true,
          sha256: "mock-sha256-docx-v1",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          byteSize: 18420,
          scanStatus: "clean",
          latestAnalysisRunId: "run-docx-1",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-01T10:15:00Z",
        },
        {
          versionId: "ver-docx-2",
          versionNumber: 2,
          isCurrent: false,
          sha256: "mock-sha256-docx-v2",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          byteSize: 18910,
          scanStatus: "clean",
          latestAnalysisRunId: "run-docx-2",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-02T08:40:00Z",
        },
      ],
    },
    previews: {
      "ver-docx-1": {
        versionId: "ver-docx-1",
        applicationDocumentType: "Staj dilekçesi",
        contentKind: "docx",
        safeContent: {
          kind: "docx",
          blocks: [
            {
              kind: "paragraph",
              paragraphIndex: 0,
              text: "Staj Komisyonu Başkanlığına",
              location: { kind: "docx_paragraph", paragraphIndex: 0 },
            },
            {
              kind: "paragraph",
              paragraphIndex: 1,
              text: "Bilgisayar Mühendisliği bölümü üçüncü sınıf öğrencisiyim. Yaz stajımı Mavi Kıyı Yazılım firmasında, 19 iş günü olarak yapmak istiyorum.",
              location: { kind: "docx_paragraph", paragraphIndex: 1 },
            },
            {
              kind: "paragraph",
              paragraphIndex: 2,
              text: `Açıklama notu: ${UNTRUSTED_XSS_SAMPLE}`,
              location: { kind: "docx_paragraph", paragraphIndex: 2 },
            },
            {
              kind: "table",
              tableIndex: 0,
              rows: [
                {
                  rowIndex: 0,
                  cells: [
                    {
                      cellIndex: 0,
                      text: "Öğrenci Ad Soyad",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 0 },
                    },
                    {
                      cellIndex: 1,
                      text: "Deniz Aksoy (202313709042)",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 1 },
                    },
                  ],
                },
                {
                  rowIndex: 1,
                  cells: [
                    {
                      cellIndex: 0,
                      text: "Tarih",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 1, cellIndex: 0 },
                    },
                    {
                      cellIndex: 1,
                      text: "",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 1, cellIndex: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      "ver-docx-2": {
        versionId: "ver-docx-2",
        applicationDocumentType: "Staj dilekçesi",
        contentKind: "docx",
        safeContent: {
          kind: "docx",
          blocks: [
            {
              kind: "paragraph",
              paragraphIndex: 0,
              text: "Staj Komisyonu Başkanlığına",
              location: { kind: "docx_paragraph", paragraphIndex: 0 },
            },
            {
              kind: "paragraph",
              paragraphIndex: 1,
              text: "Bilgisayar Mühendisliği bölümü üçüncü sınıf öğrencisiyim. Yaz stajımı Mavi Kıyı Yazılım firmasında, 20 iş günü olarak yapmak istiyorum.",
              location: { kind: "docx_paragraph", paragraphIndex: 1 },
            },
            {
              kind: "table",
              tableIndex: 0,
              rows: [
                {
                  rowIndex: 0,
                  cells: [
                    {
                      cellIndex: 0,
                      text: "Tarih",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 0 },
                    },
                    {
                      cellIndex: 1,
                      text: "02.06.2027",
                      location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    },
    findings: {
      "ver-docx-1": {
        documentVersionId: "ver-docx-1",
        isCurrentVersion: true,
        analysisRunId: "run-docx-1",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: [
          {
            findingId: "f-docx-date-missing",
            ruleId: "DLK-03",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "issue",
            sourceType: "deterministic_rule",
            blocksSubmission: true,
            requiresHumanReview: false,
            expectedValue: "Dilekçe tarihi (GG.AA.YYYY)",
            observedValue: "Boş hücre",
            summary: "Dilekçedeki tarih hücresi boş bırakılmış.",
            recommendedAction: "Dilekçeyi yazdığın günün tarihini ekleyip yeni sürüm yükle.",
            location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 1, cellIndex: 1 },
          },
          {
            findingId: "f-docx-days-range",
            ruleId: "DLK-04",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            requiresHumanReview: true,
            expectedValue: "20 iş günü",
            observedValue: "19 iş günü",
            summary: "Metindeki iş günü ifadesi zorunlu süreden kısa görünüyor.",
            recommendedAction: "Süreyi kontrol et; komisyon incelemesinde EK-1 ile karşılaştırılır.",
            location: { kind: "docx_paragraph", paragraphIndex: 1, textRange: { start: 100, end: 110 } },
            aiExecution: MOCK_AI,
          },
          {
            findingId: "f-docx-header-ok",
            ruleId: "DLK-01",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "pass",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            requiresHumanReview: false,
            summary: "Muhatap başlığı uygun.",
            recommendedAction: "Bir işlem gerekmiyor.",
            location: { kind: "docx_paragraph", paragraphIndex: 0 },
          },
          {
            findingId: "f-docx-visual-na",
            ruleId: "EK1-19",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "not_applicable",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            requiresHumanReview: false,
            summary: "DOCX belgelerinde görsel imza incelemesi uygulanmaz.",
            recommendedAction: "Bir işlem gerekmiyor.",
            location: { kind: "document" },
          },
          {
            findingId: "f-docx-tech-err",
            ruleId: "DLK-AI-02",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "technical_error",
            sourceType: "system",
            blocksSubmission: false,
            requiresHumanReview: true,
            summary: "Metin tutarlılık servisi geçici hata verdi.",
            recommendedAction: "Sistem kaynaklıdır, gönderimi durdurmaz. Yeniden deneyebilirsin.",
            location: { kind: "document" },
            aiExecution: MOCK_AI,
          },
        ],
      },
      "ver-docx-2": {
        documentVersionId: "ver-docx-2",
        isCurrentVersion: false,
        analysisRunId: "run-docx-2",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: [
          {
            findingId: "f-docx-v2-ok",
            ruleId: "DLK-03",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "pass",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            requiresHumanReview: false,
            expectedValue: "Dilekçe tarihi",
            observedValue: "02.06.2027",
            summary: "Tarih alanı doldurulmuş.",
            recommendedAction: "Bir işlem gerekmiyor.",
            location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 1 },
          },
        ],
      },
    },
  };
}

function buildXlsxScenario(documentId: string): ScenarioDataset {
  return {
    versions: {
      documentId,
      applicationDocumentType: "Çalışma takvimi",
      currentVersionId: "ver-xlsx-1",
      items: [
        {
          versionId: "ver-xlsx-1",
          versionNumber: 1,
          isCurrent: true,
          sha256: "mock-sha256-xlsx-v1",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          byteSize: 14220,
          scanStatus: "clean",
          latestAnalysisRunId: "run-xlsx-1",
          analysisStatus: "completed",
          aiExecution: MOCK_AI,
          createdAt: "2027-06-01T11:00:00Z",
        },
      ],
    },
    previews: {
      "ver-xlsx-1": {
        versionId: "ver-xlsx-1",
        applicationDocumentType: "Çalışma takvimi",
        contentKind: "xlsx",
        safeContent: {
          kind: "xlsx",
          sheets: [
            {
              sheetName: "Takvim",
              rows: [
                {
                  rowIndex: 1,
                  cells: [
                    { address: "A1", column: "A", row: 1, text: "Tarih", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "A1" } },
                    { address: "B1", column: "B", row: 1, text: "Gün", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B1" } },
                    { address: "C1", column: "C", row: 1, text: "Çalışma saati", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C1" } },
                  ],
                },
                {
                  rowIndex: 8,
                  cells: [
                    { address: "A8", column: "A", row: 8, text: "13 Temmuz", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "A8" } },
                    { address: "B8", column: "B", row: 8, text: "Salı", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B8" } },
                    { address: "C8", column: "C", row: 8, text: "8", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C8" } },
                  ],
                },
                {
                  rowIndex: 9,
                  cells: [
                    { address: "A9", column: "A", row: 9, text: "14 Temmuz", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "A9" } },
                    { address: "B9", column: "B", row: 9, text: "Çarşamba", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B9" } },
                    { address: "C9", column: "C", row: 9, text: "8", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C9" } },
                  ],
                },
                {
                  rowIndex: 10,
                  cells: [
                    { address: "A10", column: "A", row: 10, text: "15 Temmuz", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "A10" } },
                    { address: "B10", column: "B", row: 10, text: "Perşembe", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B10" } },
                    { address: "C10", column: "C", row: 10, text: "8", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C10" } },
                  ],
                },
                {
                  rowIndex: 11,
                  cells: [
                    { address: "A11", column: "A", row: 11, text: "Not", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "A11" } },
                    { address: "B11", column: "B", row: 11, text: UNTRUSTED_XSS_SAMPLE, valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B11" } },
                    { address: "C11", column: "C", row: 11, text: "", valueStatus: "formula_missing_value", formulaIgnored: true, location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C11" } },
                  ],
                },
              ],
            },
            {
              sheetName: "Özet",
              rows: [
                {
                  rowIndex: 1,
                  cells: [
                    { address: "A1", column: "A", row: 1, text: "Alan", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Özet", range: "A1" } },
                    { address: "B1", column: "B", row: 1, text: "Değer", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Özet", range: "B1" } },
                  ],
                },
                {
                  rowIndex: 2,
                  cells: [
                    { address: "A2", column: "A", row: 2, text: "Toplam iş günü", valueStatus: "present", formulaIgnored: false, location: { kind: "xlsx_cell", sheetName: "Özet", range: "A2" } },
                    { address: "B2", column: "B", row: 2, text: "19", valueStatus: "formula_cached", formulaIgnored: true, location: { kind: "xlsx_cell", sheetName: "Özet", range: "B2" } },
                  ],
                },
              ],
            },
          ],
        },
      },
    },
    findings: {
      "ver-xlsx-1": {
        documentVersionId: "ver-xlsx-1",
        isCurrentVersion: true,
        analysisRunId: "run-xlsx-1",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        items: [
          {
            findingId: "f-xlsx-holiday",
            ruleId: "TKV-02",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "issue",
            sourceType: "deterministic_rule",
            blocksSubmission: true,
            requiresHumanReview: false,
            expectedValue: "Resmî tatil (0 saat)",
            observedValue: "8",
            summary: "Resmî tatile çalışma saati yazılmış.",
            recommendedAction: "C10 hücresine \"Resmî tatil\" yaz ve yeni sürüm yükle.",
            location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C10" },
          },
          {
            findingId: "f-xlsx-range-check",
            ruleId: "TKV-04",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "uncertain",
            sourceType: "ai",
            blocksSubmission: false,
            requiresHumanReview: true,
            expectedValue: "Günlük çalışma saati tutarlı",
            observedValue: "B8:C9 aralığı",
            summary: "Hafta içi çalışma saati aralığı komisyon kontrolüne işaretlendi.",
            recommendedAction: "Gönderimi engellemez; saatler doğruysa işlem gerekmez.",
            location: { kind: "xlsx_cell", sheetName: "Takvim", range: "B8:C9" },
            aiExecution: MOCK_AI,
          },
          {
            findingId: "f-xlsx-formula-uncertain",
            ruleId: "TKV-05",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "uncertain",
            sourceType: "deterministic_rule",
            blocksSubmission: false,
            requiresHumanReview: true,
            expectedValue: "Kayıtlı hücre değeri",
            observedValue: "Formül değeri kaydedilmemiş",
            summary: "C11 hücresindeki formülün kayıtlı değeri bulunamadı; formüller güvenlik gereği çalıştırılmaz.",
            recommendedAction: "Dosyayı Excel'de kaydedip yeniden yükleyebilirsin; gönderimi durdurmaz.",
            location: { kind: "xlsx_cell", sheetName: "Takvim", range: "C11" },
          },
          {
            findingId: "f-xlsx-sheet2-total",
            ruleId: "TKV-06",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            status: "issue",
            sourceType: "deterministic_rule",
            blocksSubmission: true,
            requiresHumanReview: false,
            expectedValue: "En az 20 iş günü",
            observedValue: "19",
            summary: "Özet sayfasındaki toplam iş günü 20'den az.",
            recommendedAction: "Çalışma takvimini 20 iş gününe tamamlayıp yeni sürüm yükle.",
            location: { kind: "xlsx_cell", sheetName: "Özet", range: "B2" },
          },
        ],
      },
    },
  };
}

function makeJob(
  jobId: string,
  versionId: string,
  status: AnalysisJobDetailResponse["status"],
  runNumber = 1,
  errorSummary?: string,
): AnalysisJobDetailResponse {
  return {
    jobId,
    analysisRunId: `run-${jobId}-${runNumber}`,
    runNumber,
    documentVersionId: versionId,
    isCurrentVersion: true,
    isLatestForVersion: status === "completed" || status === "failed" || status === "cancelled",
    status,
    ruleSetVersionId: "rsv-2027-yaz-v1",
    policyVersionId: "pol-2027-v1",
    analysisProfileVersion: 1,
    triggerKind: runNumber > 1 ? "manual_retry" : "auto_upload",
    requiresHumanReview: status === "failed",
    ...(errorSummary !== undefined ? { errorSummary } : {}),
    aiExecution: MOCK_AI,
    startedAt: "2027-06-01T12:00:00Z",
    ...(status === "completed" || status === "failed" ? { completedAt: "2027-06-01T12:00:08Z" } : {}),
  };
}

export function createMockDocumentCheckClient(
  scenarioParam?: string,
  defaultDocumentId = "doc-mock-1",
): DocumentCheckClient {
  const scenario = (scenarioParam ?? "pdf") as MockScenarioId;
  const pollCounts = new Map<string, number>();
  let retryCounter = 0;

  function resolveDataset(documentId: string): ScenarioDataset {
    if (scenario === "image") return buildImageScenario(documentId);
    if (scenario === "docx") return buildDocxScenario(documentId);
    if (scenario === "xlsx") return buildXlsxScenario(documentId);

    const base = buildPdfScenario(documentId);
    if (scenario === "empty") {
      return {
        ...base,
        findings: {
          ...base.findings,
          "ver-pdf-2": {
            documentVersionId: "ver-pdf-2",
            isCurrentVersion: true,
            analysisRunId: "run-pdf-empty",
            ruleSetVersionId: "rsv-2027-yaz-v1",
            items: [],
          },
        },
      };
    }

    if (scenario === "queued") {
      const first = base.versions.items[0]!;
      return {
        ...base,
        versions: {
          ...base.versions,
          items: [
            { ...first, analysisStatus: "queued" },
            ...base.versions.items.slice(1),
          ],
        },
        jobs: {
          "job-mock-queued": [
            makeJob("job-mock-queued", "ver-pdf-2", "queued"),
            makeJob("job-mock-queued", "ver-pdf-2", "running"),
            makeJob("job-mock-queued", "ver-pdf-2", "completed"),
          ],
        },
      };
    }

    if (scenario === "failed") {
      const first = base.versions.items[0]!;
      return {
        ...base,
        versions: {
          ...base.versions,
          items: [
            { ...first, analysisStatus: "failed" },
            ...base.versions.items.slice(1),
          ],
        },
        jobs: {
          "job-mock-failed": [
            makeJob(
              "job-mock-failed",
              "ver-pdf-2",
              "failed",
              1,
              "Belge analiz servisi geçici zaman aşımına uğradı.",
            ),
          ],
        },
      };
    }

    return base;
  }

  let cachedDocId = defaultDocumentId.length > 0 ? defaultDocumentId : "doc-mock-1";
  let cachedDataset = resolveDataset(cachedDocId);

  function datasetFor(documentId?: string): ScenarioDataset {
    if (documentId !== undefined && documentId !== cachedDocId) {
      cachedDocId = documentId;
      cachedDataset = resolveDataset(documentId);
    }
    return cachedDataset;
  }

  function maybeThrowScenarioError(): void {
    if (scenario === "unauthorized") {
      throw new DocumentCheckApiError(
        "unauthorized",
        "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın.",
        { status: 401, code: "UNAUTHENTICATED", retryable: false },
      );
    }
    if (scenario === "not_found") {
      throw new DocumentCheckApiError(
        "not_found",
        "Belge bulunamadı veya bu belgeye erişim yetkiniz yok.",
        { status: 404, code: "NOT_FOUND", retryable: false },
      );
    }
    if (scenario === "network_error") {
      throw new DocumentCheckApiError(
        "network",
        "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.",
        { status: null, retryable: true },
      );
    }
  }

  return {
    isMockClient: true,

    async getApplicationDocuments(_applicationId: string): Promise<ApplicationDocumentsResponse> {
      maybeThrowScenarioError();
      const versions = datasetFor().versions;
      return {
        items: [
          {
            documentId: versions.documentId,
            applicationDocumentType: versions.applicationDocumentType,
            currentVersionId: versions.currentVersionId,
            versions: versions.items.map((item) => ({
              versionId: item.versionId,
              versionNumber: item.versionNumber,
              fileNameSafe: `belge-v${item.versionNumber}`,
              mimeType: item.mimeType,
              byteSize: item.byteSize,
              scanStatus: item.scanStatus === "infected" ? "infected" : "clean",
              isCurrent: item.isCurrent,
              ...(item.latestAnalysisRunId !== undefined
                ? { latestAnalysisRunId: item.latestAnalysisRunId }
                : {}),
              ...(scenario === "queued" && item.isCurrent
                ? { activeJobId: "job-mock-queued", analysisStatus: "queued" as const }
                : item.analysisStatus === "queued" ||
                    item.analysisStatus === "running" ||
                    item.analysisStatus === "completed" ||
                    item.analysisStatus === "failed" ||
                    item.analysisStatus === "cancelled"
                  ? { analysisStatus: item.analysisStatus }
                  : {}),
              createdAt: item.createdAt,
            })),
          },
        ],
        documentTypes: [],
      };
    },

    async getDocumentVersions(documentId: string): Promise<DocumentVersionsResponse> {
      maybeThrowScenarioError();
      const dataset = datasetFor(documentId);
      if (scenario === "queued") {
        const calls = pollCounts.get("__versions__") ?? 0;
        pollCounts.set("__versions__", calls + 1);
        const status = calls === 0 ? "queued" : calls === 1 ? "running" : "completed";
        const first = dataset.versions.items[0];
        if (first !== undefined) {
          return {
            ...dataset.versions,
            items: [{ ...first, analysisStatus: status }, ...dataset.versions.items.slice(1)],
          };
        }
      }
      return dataset.versions;
    },

    async getPreviewContent(versionId: string): Promise<DocumentPreviewContentResponse> {
      maybeThrowScenarioError();
      const preview = datasetFor().previews[versionId];
      if (preview === undefined) {
        throw new DocumentCheckApiError("not_found", "Önizleme bulunamadı.", { status: 404 });
      }
      return preview;
    },

    async getVersionFindings(versionId: string): Promise<DocumentVersionFindingsResponse> {
      maybeThrowScenarioError();
      const findings = datasetFor().findings[versionId];
      if (findings === undefined) {
        throw new DocumentCheckApiError("not_found", "Bulgular bulunamadı.", { status: 404 });
      }
      return findings;
    },

    async createAnalysisJob(
      versionId: string,
      _body: CreateAnalysisJobRequest,
    ): Promise<CreateAnalysisJobResponse> {
      maybeThrowScenarioError();
      retryCounter += 1;
      const jobId = `job-mock-retry-${retryCounter}`;
      pollCounts.set(jobId, 0);
      return {
        jobId,
        analysisRunId: `run-${jobId}`,
        runNumber: retryCounter + 1,
        documentVersionId: versionId,
        status: "running",
        ruleSetVersionId: "rsv-2027-yaz-v1",
        analysisProfileVersion: 1,
        triggerKind: "manual_retry",
        reused: false,
        aiExecution: MOCK_AI,
      };
    },

    async getAnalysisJob(jobId: string): Promise<AnalysisJobDetailResponse> {
      maybeThrowScenarioError();
      const count = pollCounts.get(jobId) ?? 0;
      pollCounts.set(jobId, count + 1);

      if (jobId.startsWith("job-mock-retry-")) {
        const versionId = datasetFor().versions.currentVersionId ?? "ver-pdf-1";
        return count === 0
          ? makeJob(jobId, versionId, "running", retryCounter + 1)
          : makeJob(jobId, versionId, "completed", retryCounter + 1);
      }

      const sequence = datasetFor().jobs?.[jobId];
      if (sequence !== undefined && sequence.length > 0) {
        return sequence[Math.min(count, sequence.length - 1)]!;
      }

      const versionId = datasetFor().versions.currentVersionId ?? "ver-pdf-1";
      return makeJob(jobId, versionId, "completed");
    },

    async downloadVersionBytes(versionId: string): Promise<Uint8Array> {
      maybeThrowScenarioError();
      const bytes = datasetFor().binaries?.[versionId];
      if (bytes === undefined) {
        return new Uint8Array(0);
      }
      return new Uint8Array(bytes);
    },

    getDownloadUrl(versionId: string): string {
      return `/api/v1/document-versions/${encodeURIComponent(versionId)}/download`;
    },
  };
}
