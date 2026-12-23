import type { AnalysisJobStatus } from "@stajz/contracts";
import type {
  AnalysisJobDetailResponse,
  DocumentCheckClient,
  DocumentPreviewContentResponse,
  DocumentVersionFindingsResponse,
  DocumentVersionItem,
} from "./types.js";

export interface VersionSnapshot {
  readonly versionId: string;
  readonly preview: DocumentPreviewContentResponse | null;
  readonly findings: DocumentVersionFindingsResponse | null;
  readonly binaryBytes: Uint8Array | null;
  readonly job: AnalysisJobDetailResponse | null;
}

export function isTerminalAnalysisStatus(status: AnalysisJobStatus | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function isActiveAnalysisStatus(status: AnalysisJobStatus | undefined): boolean {
  return status === "queued" || status === "running";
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
): Promise<VersionSnapshot> {
  let job: AnalysisJobDetailResponse | null = null;
  if (version.activeJobId !== undefined && version.activeJobId.length > 0) {
    job = await client.getAnalysisJob(version.activeJobId, signal);
  }

  const effectiveStatus = job?.status ?? version.analysisStatus;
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
