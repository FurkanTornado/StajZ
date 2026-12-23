import type { AnalysisJobStatus } from "@stajz/contracts";
import type {
  AnalysisJobDetailResponse,
  ApplicationDocumentItem,
  DocumentCheckClient,
  DocumentPreviewContentResponse,
  DocumentVersionFindingsResponse,
  DocumentVersionItem,
  DocumentVersionMetadata,
  DocumentVersionsResponse,
} from "./types.js";

export interface VersionSnapshot {
  readonly versionId: string;
  readonly preview: DocumentPreviewContentResponse | null;
  readonly findings: DocumentVersionFindingsResponse | null;
  readonly binaryBytes: Uint8Array | null;
  readonly job: AnalysisJobDetailResponse | null;
}

export function normalizeAnalysisStatus(status: string | undefined): AnalysisJobStatus | undefined {
  if (
    status === "queued" ||
    status === "running" ||
    status === "completed" ||
    status === "failed" ||
    status === "cancelled"
  ) {
    return status;
  }
  return undefined;
}

export function isTerminalAnalysisStatus(status: AnalysisJobStatus | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function isActiveAnalysisStatus(status: AnalysisJobStatus | undefined): boolean {
  return status === "queued" || status === "running";
}

export function buildVersionMetadataMap(
  applicationDocument: ApplicationDocumentItem | null,
): ReadonlyMap<string, DocumentVersionMetadata> {
  const map = new Map<string, DocumentVersionMetadata>();
  if (applicationDocument === null) return map;
  for (const version of applicationDocument.versions) {
    const status = normalizeAnalysisStatus(version.analysisStatus);
    map.set(version.versionId, {
      fileNameSafe: version.fileNameSafe,
      ...(version.activeJobId !== undefined ? { activeJobId: version.activeJobId } : {}),
      ...(status !== undefined ? { analysisStatus: status } : {}),
    });
  }
  return map;
}

export function resolveVersionAnalysisStatus(
  version: DocumentVersionItem,
  metadata?: DocumentVersionMetadata,
): AnalysisJobStatus | undefined {
  const metaStatus = metadata?.analysisStatus;
  if (isActiveAnalysisStatus(metaStatus)) {
    return metaStatus;
  }
  return normalizeAnalysisStatus(version.analysisStatus) ?? metaStatus;
}

/**
 * Sürüm değişimlerinde eski isteğin geç dönen yanıtının yeni sürümü ezmesini engeller.
 * Aynı zamanda önceki sürümün ağ isteklerini iptal eder.
 */
export class VersionLoadGuard {
  private sequence = 0;
  private activeVersionId: string | null = null;
  private controller: AbortController | null = null;

  begin(versionId: string): { readonly token: number; readonly signal: AbortSignal } {
    this.cancel();
    this.sequence += 1;
    this.activeVersionId = versionId;
    const controller = new AbortController();
    this.controller = controller;
    return { token: this.sequence, signal: controller.signal };
  }

  isCurrent(token: number, versionId: string): boolean {
    return this.sequence === token && this.activeVersionId === versionId;
  }

  cancel(): void {
    this.sequence += 1;
    this.activeVersionId = null;
    if (this.controller !== null) {
      this.controller.abort();
      this.controller = null;
    }
  }
}

export function needsBinaryDownload(
  mimeType: string,
  previewKind?: DocumentPreviewContentResponse["contentKind"],
): boolean {
  if (previewKind === "pdf" || previewKind === "image") return true;
  const lower = mimeType.toLowerCase();
  return lower === "application/pdf" || lower === "image/png" || lower === "image/jpeg";
}

export async function loadVersionSnapshot(
  client: DocumentCheckClient,
  version: DocumentVersionItem,
  signal: AbortSignal,
  metadata?: DocumentVersionMetadata,
): Promise<VersionSnapshot> {
  let job: AnalysisJobDetailResponse | null = null;
  if (metadata?.activeJobId !== undefined && metadata.activeJobId.length > 0) {
    job = await client.getAnalysisJob(metadata.activeJobId, signal);
  }

  const effectiveStatus = job?.status ?? resolveVersionAnalysisStatus(version, metadata);
  if (isActiveAnalysisStatus(effectiveStatus)) {
    // Analiz sürerken önizleme mümkünse alınır; hazır değilse akış bozulmaz.
    let preview: DocumentPreviewContentResponse | null = null;
    let binaryBytes: Uint8Array | null = null;
    try {
      preview = await client.getPreviewContent(version.versionId, undefined, signal);
      if (needsBinaryDownload(version.mimeType, preview.contentKind)) {
        binaryBytes = await client.downloadVersionBytes(version.versionId, signal);
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
    return {
      versionId: version.versionId,
      preview,
      findings: null,
      binaryBytes,
      job,
    };
  }

  const previewPromise = client.getPreviewContent(version.versionId, undefined, signal);
  const findingsPromise = client.getVersionFindings(version.versionId, undefined, signal);
  const [preview, findings] = await Promise.all([previewPromise, findingsPromise]);

  let binaryBytes: Uint8Array | null = null;
  if (needsBinaryDownload(version.mimeType, preview.contentKind)) {
    binaryBytes = await client.downloadVersionBytes(version.versionId, signal);
  }

  return {
    versionId: version.versionId,
    preview,
    findings,
    binaryBytes,
    job,
  };
}

export interface JobPollerOptions {
  readonly jobId: string;
  readonly intervalMs: number;
  readonly poll: (jobId: string, signal: AbortSignal) => Promise<AnalysisJobDetailResponse>;
  readonly onUpdate: (job: AnalysisJobDetailResponse) => void;
  readonly onError: (error: unknown) => void;
}

/**
 * Analiz queued/running iken ölçülü aralıkla durum sorar.
 * Terminal duruma gelince, hata verince veya stop() çağrılınca (sayfa kapanınca/sürüm değişince) durur.
 */
export function startJobPoller(options: JobPollerOptions): { stop(): void } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const controller = new AbortController();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    controller.abort();
  };

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, options.intervalMs);
  };

  const tick = async () => {
    if (stopped) return;
    try {
      const job = await options.poll(options.jobId, controller.signal);
      if (stopped || controller.signal.aborted) return;
      options.onUpdate(job);
      if (isTerminalAnalysisStatus(job.status)) {
        stop();
      } else {
        scheduleNext();
      }
    } catch (error) {
      if (stopped || controller.signal.aborted) return;
      stop();
      options.onError(error);
    }
  };

  scheduleNext();

  return { stop };
}

export interface VersionStatusPollSnapshot {
  readonly versions: DocumentVersionsResponse;
  readonly status: AnalysisJobStatus | undefined;
  readonly metadataByVersionId?: ReadonlyMap<string, DocumentVersionMetadata>;
}

export interface VersionStatusPollerOptions {
  readonly versionId: string;
  readonly intervalMs: number;
  readonly poll: (signal: AbortSignal) => Promise<VersionStatusPollSnapshot>;
  readonly onUpdate: (snapshot: VersionStatusPollSnapshot) => void;
  readonly onError: (error: unknown) => void;
}

/**
 * activeJobId olmadığında sürüm listesini ölçülü aralıkla yenileyerek süren analizi izler.
 * Analiz terminal duruma geçince, sürüm bulunamayınca, hata verince veya stop() çağrılınca durur.
 */
export function startVersionStatusPoller(options: VersionStatusPollerOptions): { stop(): void } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const controller = new AbortController();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    controller.abort();
  };

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, options.intervalMs);
  };

  const tick = async () => {
    if (stopped) return;
    try {
      const snapshot = await options.poll(controller.signal);
      if (stopped || controller.signal.aborted) return;
      const versionExists = snapshot.versions.items.some((item) => item.versionId === options.versionId);
      options.onUpdate(snapshot);
      if (!versionExists || !isActiveAnalysisStatus(snapshot.status)) {
        stop();
      } else {
        scheduleNext();
      }
    } catch (error) {
      if (stopped || controller.signal.aborted) return;
      stop();
      options.onError(error);
    }
  };

  scheduleNext();

  return { stop };
}
