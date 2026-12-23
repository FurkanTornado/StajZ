import { createHash, randomUUID } from "node:crypto";
import { DocumentReadError, detectDocumentType, mimeTypeFor, readDocument, safeFileName, type DocumentStoragePort, type MalwareScannerPort } from "@stajz/adapter-documents";
import type { AnalysisJobStatus, AiExecution, DocumentType } from "@stajz/contracts";

export class DocumentFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export type DocumentActor = { userId: string; roles: readonly string[]; assignedDepartmentIds: readonly string[] };
export type DocumentRecord = { id: string; applicationId: string; applicationDocumentType: string; currentVersionId: string | null };
export type DocumentVersionRecord = { id: string; documentId: string; applicationId: string; studentId: string; departmentId: string; applicationDocumentType: string; documentType: DocumentType; versionNumber: number; storageObjectId: string; bucket: string; storageKey: string; sha256: string; mimeType: string; byteSize: number; fileNameSafe: string; scanStatus: string; isCurrent: boolean; createdAt: string; status: string; submittedAt?: string | null; ruleSetVersionId: string; policyVersionId: string };
export type DocumentTypePolicy = { applicationDocumentType: string; required: boolean; acceptedFormats: DocumentType[] };
export type UploadDocumentInput = { applicationDocumentType: string; documentId?: string; filename: string; declaredMimeType?: string; bytes: Uint8Array };

export interface DocumentTransaction {
  readonly client: { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, any>[] }> };
  application(id: string, lock?: boolean): Promise<{ id: string; studentId: string; departmentId: string; status: string; submittedAt?: string | null; ruleSetVersionId: string; policyVersionId: string } | null>;
  policies(ruleSetVersionId: string): Promise<DocumentTypePolicy[]>;
  createVersion(input: { applicationId: string; applicationDocumentType: string; requestedDocumentId?: string; userId: string; type: DocumentType; filename: string; mimeType: string; bytes: Uint8Array; sha256: string; storage: DocumentStoragePort }): Promise<{ documentId: string; versionId: string; versionNumber: number; analysisRunId: string }>;
  documentsForApplication(applicationId: string): Promise<unknown[]>;
  document(documentId: string): Promise<DocumentRecord | null>;
  version(versionId: string): Promise<DocumentVersionRecord | null>;
  versionHistory(documentId: string): Promise<any | null>;
  findings(versionId: string, filter?: { status?: string; sourceType?: string }): Promise<unknown>;
  analysisRun(runId: string): Promise<any | null>;
  startAnalysis(versionId: string, forceRerun: boolean, reason?: string): Promise<any>;
  markAnalysisQueued(runId: string, jobId: string): Promise<void>;
  markAnalysisFailed(runId: string, message: string): Promise<void>;
  registerRollbackCleanup(cleanup: () => Promise<void>): void;
}
export interface DocumentRepository {
  transaction<T>(work: (tx: DocumentTransaction) => Promise<T>): Promise<T>;
  version(versionId: string): Promise<DocumentVersionRecord | null>;
  readiness(applicationId: string): Promise<any>;
  readinessMany(applicationIds: readonly string[]): Promise<Map<string, any>>;
  markAnalysisQueued(runId: string, jobId: string): Promise<void>;
  markAnalysisFailed(runId: string, message: string): Promise<void>;
  failAnalysis(runId: string, message: string, retry?: boolean): Promise<void>;
  analysisByJobId(jobId: string): Promise<any | null>;
  findingsForApplication(applicationId: string): Promise<unknown | null>;
}
export type AnalysisEnqueuePort = { enqueue(runId: string): Promise<string> };

const MOCK_EXECUTION: AiExecution = { mode: "mock", isMock: true, providerId: "mock", modelId: "mock-document-analysis", modelVersion: "mock-g09-v1", taskProfileId: "mock-document-analysis", taskProfileVersion: "1" };
function canRead(actor: DocumentActor, app: { studentId: string; departmentId: string; status?: string; submittedAt?: string | null }): boolean {
  if (actor.roles.includes("admin")) throw new DocumentFailure(403, "FORBIDDEN", "Bu işlem yöneticilere açık değildir.");
  return (actor.roles.includes("student") && actor.userId === app.studentId) || (actor.roles.includes("commission") && app.submittedAt != null && actor.assignedDepartmentIds.includes(app.departmentId));
}

export class DocumentsService {
  constructor(private readonly repository: DocumentRepository, private readonly storage: DocumentStoragePort, private readonly scanner?: MalwareScannerPort) {}
  async assertCanUpload(actor: DocumentActor, applicationId: string) {
    if (actor.roles.includes("admin")) throw new DocumentFailure(403, "FORBIDDEN", "Belge yükleme yalnızca öğrencilere açıktır.");
    const app = await this.repository.transaction(tx => tx.application(applicationId));
    if (!app) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    if (actor.roles.includes("commission")) {
      if (!actor.assignedDepartmentIds.includes(app.departmentId)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
      throw new DocumentFailure(403, "FORBIDDEN", "Belge yükleme yalnızca öğrencilere açıktır.");
    }
    if (!actor.roles.includes("student") || app.studentId !== actor.userId) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    if (app.status !== "TASLAK" && app.status !== "DUZELTME_ISTENDI") throw new DocumentFailure(409, "INVALID_APPLICATION_STATE", "Bu başvuru durumunda belge yüklenemez.");
  }
  async upload(tx: DocumentTransaction, actor: DocumentActor, applicationId: string, input: UploadDocumentInput) {
    if (!actor.roles.includes("student")) {
      const scoped = await tx.application(applicationId, true);
      if (!scoped) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
      if (actor.roles.includes("commission") && !actor.assignedDepartmentIds.includes(scoped.departmentId)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
      if (!actor.roles.includes("admin") && !actor.roles.includes("commission")) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
      throw new DocumentFailure(403, "FORBIDDEN", "Belge yükleme yalnızca öğrencilere açıktır.");
    }
    const application = await tx.application(applicationId, true);
    if (!application || application.studentId !== actor.userId) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    if (application.status !== "TASLAK" && application.status !== "DUZELTME_ISTENDI") throw new DocumentFailure(409, "INVALID_APPLICATION_STATE", "Bu başvuru durumunda belge yüklenemez.");
    const policy = (await tx.policies(application.ruleSetVersionId)).find((item) => item.applicationDocumentType === input.applicationDocumentType);
    if (!policy) throw new DocumentFailure(422, "DOCUMENT_TYPE_NOT_ALLOWED", "Bu belge türü kural profilinde tanımlı değil.");
    if (input.documentId) {
      const existing = await tx.document(input.documentId);
      if (!existing || existing.applicationId !== applicationId || existing.applicationDocumentType !== input.applicationDocumentType) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    }
    let type: DocumentType;
    try { type = detectDocumentType(input.bytes, input.filename); }
    catch (error) {
      const reason = error instanceof Error ? error.message : "unsupported_format";
      throw new DocumentFailure(reason === "legacy_format" || reason === "macro_detected" ? 415 : 422, reason.toUpperCase(), "Dosya türü, uzantısı ve içeriği eşleşmiyor veya desteklenmiyor.");
    }
    if (!policy.acceptedFormats.includes(type)) throw new DocumentFailure(415, "UNSUPPORTED_FILE", "Bu belge türü için dosya biçimi kabul edilmiyor.");
    try { await readDocument(input.bytes, { id: input.documentId ?? randomUUID(), type, version: 1 }, { filename: input.filename, ...(input.declaredMimeType ? { declaredMimeType: input.declaredMimeType } : {}) }); }
    catch (error) {
      if (error instanceof DocumentReadError) throw new DocumentFailure(error.reason.includes("size") || error.reason === "file_size_limit" ? 413 : 422, error.reason.toUpperCase(), error.error.message);
      throw new DocumentFailure(422, "UNSUPPORTED_FILE", "Dosya güvenli biçimde okunamadı.");
    }
    if (!this.scanner) throw new DocumentFailure(503, "MALWARE_SCANNER_UNAVAILABLE", "Zararlı dosya taraması şu anda kullanılamıyor.");
    let scan: "clean" | "infected";
    try { scan = await this.scanner.scan(input.bytes, safeFileName(input.filename)); }
    catch { throw new DocumentFailure(503, "MALWARE_SCANNER_UNAVAILABLE", "Zararlı dosya taraması şu anda kullanılamıyor."); }
    if (scan !== "clean") throw new DocumentFailure(422, "MALWARE_DETECTED", "Dosya güvenlik taramasından geçemedi.");
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const created = await tx.createVersion({ applicationId, applicationDocumentType: input.applicationDocumentType, ...(input.documentId ? { requestedDocumentId: input.documentId } : {}), userId: actor.userId, type, filename: safeFileName(input.filename), mimeType: mimeTypeFor(type), bytes: input.bytes, sha256, storage: this.storage });
    return { ...created, sha256, mimeType: mimeTypeFor(type), byteSize: input.bytes.byteLength, fileNameSafe: safeFileName(input.filename), scanStatus: "clean" as const, isCurrent: true as const, analysisStatus: "queued" as AnalysisJobStatus, analysisRunId: created.analysisRunId, reused: false, aiExecution: MOCK_EXECUTION };
  }
  async listApplicationDocuments(actor: DocumentActor, applicationId: string) {
    const app = await this.repository.transaction((tx) => tx.application(applicationId));
    if (!app || !canRead(actor, app)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    const documentTypes = await this.repository.transaction((tx) => tx.policies(app.ruleSetVersionId));
    const items = await this.repository.transaction((tx) => tx.documentsForApplication(applicationId));
    return { items, documentTypes };
  }
  async history(actor: DocumentActor, documentId: string) {
    const document = await this.repository.transaction((tx) => tx.document(documentId));
    if (!document) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    const app = await this.repository.transaction((tx) => tx.application(document.applicationId));
    if (!app || !canRead(actor, app)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    const history = await this.repository.transaction((tx) => tx.versionHistory(documentId));
    if (history === null) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    return history;
  }
  async readableVersion(actor: DocumentActor, versionId: string) {
    const version = await this.repository.version(versionId);
    if (!version || !canRead(actor, version)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    return version;
  }
  async findings(actor: DocumentActor, versionId: string, filter: { status?: string; sourceType?: string } = {}) {
    const version = await this.readableVersion(actor, versionId);
    return this.repository.transaction((tx) => tx.findings(versionId, filter));
  }
  async startAnalysis(tx: DocumentTransaction, actor: DocumentActor, versionId: string, forceRerun: boolean, reason?: string) {
    const version = await tx.version(versionId);
    if (!version) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    const application = await tx.application(version.applicationId, true);
    if (!application || !canRead(actor, application)) throw new DocumentFailure(404, "NOT_FOUND", "Kayıt bulunamadı.");
    if (["ONAYLANDI", "REDDEDILDI", "IPTAL_EDILDI"].includes(application.status)) {
      throw new DocumentFailure(409, "APPLICATION_FINALIZED", "Karara bağlanmış başvuruda analiz başlatılamaz.");
    }
    if (actor.roles.includes("student") && application.status !== "TASLAK" && application.status !== "DUZELTME_ISTENDI") {
      throw new DocumentFailure(409, "APPLICATION_NOT_EDITABLE", "Bu başvuru durumunda öğrenci analizi başlatamaz.");
    }
    if (forceRerun && reason !== "retry_after_error" && reason !== "model_profile_change") throw new DocumentFailure(422, "INVALID_INPUT", "Yeniden analiz nedeni geçersiz.");
    return await tx.startAnalysis(versionId, forceRerun, reason);
  }
}
