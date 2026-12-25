import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { Button, buttonVariants, cn } from "@stajz/ui";
import { classifyDocumentCheckError, IdempotencyKeyManager } from "./client.js";
import { DocumentViewer } from "./DocumentViewer.js";
import {
  filterFindings,
  getLocationKey,
  groupFindingsByLocation,
  isAttentionFinding,
  sortFindingsForDisplay,
  summarizeFindings,
  type FindingFilter,
  type FindingLocationGroup,
} from "./findings-model.js";
import { FindingsPanel } from "./FindingsPanel.js";
import type {
  AnalysisJobDetailResponse,
  ApplicationDocumentItem,
  DocumentCheckClient,
  DocumentCheckErrorKind,
  DocumentFindingItem,
  DocumentPreviewContentResponse,
  DocumentVersionFindingsResponse,
  DocumentVersionItem,
  DocumentVersionMetadata,
  DocumentVersionsResponse,
} from "./types.js";
import {
  buildVersionMetadataMap,
  isActiveAnalysisStatus,
  loadVersionSnapshot,
  resolveVersionAnalysisStatus,
  startJobPoller,
  startVersionStatusPoller,
  VersionLoadGuard,
} from "./version-loader.js";

const DEFAULT_POLL_INTERVAL_MS = 2500;

export interface DocumentCheckWorkspaceProps {
  readonly applicationId?: string;
  readonly readOnly?: boolean;
  readonly onRevisionFinding?: (finding: DocumentFindingItem, versionId: string) => void;
  readonly documentId: string;
  readonly client: DocumentCheckClient;
  readonly csrfToken: string | null;
  readonly pollIntervalMs?: number;
  readonly backHref?: string;
  readonly backLabel?: string;
  readonly uploadNewVersionHref?: string;
  readonly actionHintLabel?: string;
  readonly onNavigate?: (path: string) => void;
  readonly onVersionChange?: (versionId: string) => void;
  readonly onSelectDocument?: (documentId: string) => void;
}

interface DocumentTabCounts {
  readonly blocking: number;
  readonly review: number;
  readonly technical: number;
}

function tabSubtitle(
  doc: ApplicationDocumentItem,
  counts: DocumentTabCounts | undefined,
  findingsLoaded: boolean,
): string {
  const current = doc.versions.find((v) => v.isCurrent) ?? doc.versions[0];
  if (current?.analysisStatus === "queued" || current?.analysisStatus === "running") {
    return "İnceleniyor…";
  }
  if (current?.analysisStatus === "failed") {
    return "Teknik hata";
  }
  if (!findingsLoaded) {
    return doc.applicationDocumentType;
  }
  const parts: string[] = [];
  if ((counts?.blocking ?? 0) > 0) parts.push(`${counts!.blocking} eksik`);
  if ((counts?.review ?? 0) > 0) parts.push(`${counts!.review} uyarı`);
  if ((counts?.technical ?? 0) > 0) parts.push(`${counts!.technical} teknik hata`);
  return parts.length > 0 ? parts.join(", ") : "Eksik yok";
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return reduced;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("tr-TR", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function pickInitialVersionId(data: DocumentVersionsResponse): string | null {
  if (data.currentVersionId !== null) {
    const match = data.items.find((item) => item.versionId === data.currentVersionId);
    if (match !== undefined) return match.versionId;
  }
  const current = data.items.find((item) => item.isCurrent);
  if (current !== undefined) return current.versionId;
  const sorted = [...data.items].sort((a, b) => b.versionNumber - a.versionNumber);
  return sorted[0]?.versionId ?? null;
}

interface ErrorState {
  readonly kind: DocumentCheckErrorKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly code?: string;
}

function headingForErrorKind(kind: DocumentCheckErrorKind): string {
  switch (kind) {
    case "unauthorized":
      return "Oturumunuz sona erdi";
    case "forbidden":
      return "Erişim yetkiniz yok";
    case "not_found":
      return "Belge bulunamadı";
    case "conflict":
      return "İşlem şu an yapılamıyor";
    case "service_unavailable":
      return "Hizmet geçici olarak kullanılamıyor";
    case "invalid_response":
      return "Beklenmeyen sunucu yanıtı";
    case "network":
      return "Bağlantı hatası";
    case "server":
      return "İşlem tamamlanamadı";
  }
}

export function DocumentCheckWorkspace({
  applicationId,
  readOnly = false,
  onRevisionFinding,
  documentId,
  client,
  csrfToken,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  backHref,
  backLabel = "Başvuruya dön",
  uploadNewVersionHref,
  actionHintLabel,
  onNavigate,
  onVersionChange,
  onSelectDocument,
}: DocumentCheckWorkspaceProps) {
  const reducedMotion = usePrefersReducedMotion();

  const [appDocuments, setAppDocuments] = useState<readonly ApplicationDocumentItem[]>([]);
  const [appFindingCounts, setAppFindingCounts] = useState<ReadonlyMap<string, DocumentTabCounts>>(
    () => new Map(),
  );
  const [appFindingsLoaded, setAppFindingsLoaded] = useState(false);
  const [findingFilter, setFindingFilter] = useState<FindingFilter>("attention");

  const [versionsData, setVersionsData] = useState<DocumentVersionsResponse | null>(null);
  const [versionMetaById, setVersionMetaById] = useState<ReadonlyMap<string, DocumentVersionMetadata>>(
    () => new Map(),
  );
  const [versionsLoading, setVersionsLoading] = useState(true);
  const [versionsError, setVersionsError] = useState<ErrorState | null>(null);
  const [versionsReloadTick, setVersionsReloadTick] = useState(0);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [versionReloadTick, setVersionReloadTick] = useState(0);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState<ErrorState | null>(null);
  const [previewData, setPreviewData] = useState<DocumentPreviewContentResponse | null>(null);
  const [findingsData, setFindingsData] = useState<DocumentVersionFindingsResponse | null>(null);
  const [binaryBytes, setBinaryBytes] = useState<Uint8Array | null>(null);
  const [activeJob, setActiveJob] = useState<AnalysisJobDetailResponse | null>(null);
  const [pollingJobId, setPollingJobId] = useState<string | null>(null);
  const [pollingVersionStatus, setPollingVersionStatus] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState<ErrorState | null>(null);

  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [focusMarkerSignal, setFocusMarkerSignal] = useState(0);
  const [focusFindingSignal, setFocusFindingSignal] = useState(0);

  const versionsDataRef = useRef<DocumentVersionsResponse | null>(null);
  const versionMetaByIdRef = useRef<ReadonlyMap<string, DocumentVersionMetadata>>(new Map());
  const versionGuardRef = useRef<VersionLoadGuard | null>(null);
  if (versionGuardRef.current === null) {
    versionGuardRef.current = new VersionLoadGuard();
  }
  const idempotencyRef = useRef<IdempotencyKeyManager | null>(null);
  if (idempotencyRef.current === null) {
    idempotencyRef.current = new IdempotencyKeyManager();
  }

  const navigateOrFollow = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, target: string) => {
      if (
        onNavigate === undefined ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      onNavigate(target);
    },
    [onNavigate],
  );

  const fetchVersionsAndMetadata = useCallback(
    async (signal: AbortSignal): Promise<{
      readonly versions: DocumentVersionsResponse;
      readonly metadataByVersionId: ReadonlyMap<string, DocumentVersionMetadata>;
      readonly applicationDocuments: readonly ApplicationDocumentItem[];
      readonly findingCountsByDocumentId: ReadonlyMap<string, DocumentTabCounts>;
      readonly applicationFindingsLoaded: boolean;
    }> => {
      let metadataByVersionId: ReadonlyMap<string, DocumentVersionMetadata> = new Map();
      let applicationDocuments: readonly ApplicationDocumentItem[] = [];
      const findingCountsByDocumentId = new Map<string, DocumentTabCounts>();
      let applicationFindingsLoaded = false;

      if (applicationId !== undefined && applicationId.length > 0) {
        const appDocs = await client.getApplicationDocuments(applicationId, signal);
        applicationDocuments = appDocs.items;
        const matchedDoc = appDocs.items.find((item) => item.documentId === documentId) ?? null;
        if (matchedDoc === null) {
          throw {
            kind: "not_found" as const,
            message: "Bu belge seçili başvuruya ait değil veya bulunamadı.",
            retryable: false,
          };
        }
        metadataByVersionId = buildVersionMetadataMap(matchedDoc);

        if (!client.isMockClient) {
          try {
            const response = await fetch(
              `/api/v1/applications/${encodeURIComponent(applicationId)}/findings`,
              { credentials: "include", cache: "no-store", signal },
            );
            if (response.ok) {
              applicationFindingsLoaded = true;
              const payload = (await response.json()) as {
                blockingIssues?: ReadonlyArray<{ documentId: string }>;
                aiWarnings?: ReadonlyArray<{ documentId: string }>;
                uncertainItems?: ReadonlyArray<{ documentId: string }>;
                technicalErrors?: ReadonlyArray<{ documentId: string }>;
              };
              const bump = (docId: string, key: keyof DocumentTabCounts) => {
                const prev = findingCountsByDocumentId.get(docId) ?? {
                  blocking: 0,
                  review: 0,
                  technical: 0,
                };
                findingCountsByDocumentId.set(docId, { ...prev, [key]: prev[key] + 1 });
              };
              for (const item of payload.blockingIssues ?? []) bump(item.documentId, "blocking");
              for (const item of payload.aiWarnings ?? []) bump(item.documentId, "review");
              for (const item of payload.uncertainItems ?? []) bump(item.documentId, "review");
              for (const item of payload.technicalErrors ?? []) bump(item.documentId, "technical");
            }
          } catch {
            // Sekme özet sayıları isteğe bağlıdır; belge görünümünü durdurmaz.
          }
        }
      }

      const versions = await client.getDocumentVersions(documentId, signal);
      return { versions, metadataByVersionId, applicationDocuments, findingCountsByDocumentId, applicationFindingsLoaded };
    },
    [applicationId, client, documentId],
  );

  // Başvuru-belge aidiyetini doğrula ve belge sürümlerini yükle.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    versionGuardRef.current?.cancel();
    versionsDataRef.current = null;
    versionMetaByIdRef.current = new Map();
    setVersionsLoading(true);
    setVersionsError(null);
    setVersionsData(null);
    setVersionMetaById(new Map());
    setSelectedVersionId(null);
    setSelectedFindingId(null);
    setPreviewData(null);
    setFindingsData(null);
    setBinaryBytes(null);
    setActiveJob(null);
    setPollingJobId(null);
    setPollingVersionStatus(false);
    setRetryError(null);

    void fetchVersionsAndMetadata(controller.signal)
      .then(({ versions, metadataByVersionId, applicationDocuments, findingCountsByDocumentId, applicationFindingsLoaded }) => {
        if (!active || controller.signal.aborted) return;
        versionsDataRef.current = versions;
        versionMetaByIdRef.current = metadataByVersionId;
        setVersionsData(versions);
        setVersionMetaById(metadataByVersionId);
        setAppDocuments(applicationDocuments);
        setAppFindingCounts(findingCountsByDocumentId);
        setAppFindingsLoaded(applicationFindingsLoaded);
        const initialId = pickInitialVersionId(versions);
        setSelectedVersionId(initialId);
        setVersionsLoading(false);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (
          typeof error === "object" &&
          error !== null &&
          "kind" in error &&
          "message" in error &&
          "retryable" in error
        ) {
          setVersionsError(error as ErrorState);
        } else {
          setVersionsError(classifyDocumentCheckError(error));
        }
        setVersionsLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
      versionGuardRef.current?.cancel();
    };
  }, [fetchVersionsAndMetadata, versionsReloadTick]);

  const sortedVersions = useMemo(
    () =>
      versionsData === null
        ? []
        : [...versionsData.items].sort((a, b) => b.versionNumber - a.versionNumber),
    [versionsData],
  );

  const selectedVersion: DocumentVersionItem | null = useMemo(
    () => sortedVersions.find((item) => item.versionId === selectedVersionId) ?? null,
    [sortedVersions, selectedVersionId],
  );

  const selectedVersionMeta: DocumentVersionMetadata | undefined = useMemo(
    () => (selectedVersionId !== null ? versionMetaById.get(selectedVersionId) : undefined),
    [versionMetaById, selectedVersionId],
  );

  const currentVersion: DocumentVersionItem | null = useMemo(() => {
    if (versionsData === null) return null;
    return (
      sortedVersions.find(
        (item) => item.isCurrent || item.versionId === versionsData.currentVersionId,
      ) ?? null
    );
  }, [versionsData, sortedVersions]);

  const loadVersion = useCallback(
    (
      version: DocumentVersionItem,
      preservedJob: AnalysisJobDetailResponse | null = null,
      metadata?: DocumentVersionMetadata,
    ) => {
      const guard = versionGuardRef.current!;
      const { token, signal } = guard.begin(version.versionId);

      // Yeni sürüme geçince eski işaret, seçim, önizleme ve analiz durumu anında temizlenir.
      setSelectedFindingId(null);
      setPreviewData(null);
      setFindingsData(null);
      setBinaryBytes(null);
      setActiveJob(preservedJob);
      setPollingJobId(null);
      setPollingVersionStatus(false);
      setVersionError(null);
      setRetryError(null);
      setVersionLoading(true);
      onVersionChange?.(version.versionId);

      void loadVersionSnapshot(client, version, signal, metadata)
        .then((snapshot) => {
          if (!guard.isCurrent(token, version.versionId)) return;
          setPreviewData(snapshot.preview);
          setFindingsData(snapshot.findings);
          setBinaryBytes(snapshot.binaryBytes);
          const resolvedJob = snapshot.job ?? preservedJob;
          setActiveJob(resolvedJob);
          setVersionLoading(false);

          const effectiveStatus =
            resolvedJob?.status ?? resolveVersionAnalysisStatus(version, metadata);
          if (isActiveAnalysisStatus(effectiveStatus)) {
            const jobId = resolvedJob?.jobId ?? metadata?.activeJobId ?? null;
            if (jobId !== null && jobId.length > 0) {
              setPollingJobId(jobId);
              setPollingVersionStatus(false);
            } else {
              setPollingJobId(null);
              setPollingVersionStatus(true);
            }
          }

          if (snapshot.findings !== null && snapshot.findings.items.length > 0) {
            const sorted = sortFindingsForDisplay(snapshot.findings.items);
            const firstAttention = sorted.find(isAttentionFinding);
            setSelectedFindingId(firstAttention?.findingId ?? null);
            setFindingFilter("attention");
          } else {
            setSelectedFindingId(null);
            setFindingFilter("attention");
          }
        })
        .catch((error: unknown) => {
          if (!guard.isCurrent(token, version.versionId) || signal.aborted) return;
          setVersionError(classifyDocumentCheckError(error));
          setVersionLoading(false);
        });
    },
    [client, onVersionChange],
  );

  // Seçili sürüm değiştiğinde veya elle yenilendiğinde sürüm verisini yükle.
  useEffect(() => {
    if (selectedVersionId === null) return;
    const versions = versionsDataRef.current;
    const version = versions?.items.find((item) => item.versionId === selectedVersionId);
    if (version === undefined) return;
    loadVersion(version, null, versionMetaByIdRef.current.get(version.versionId));
  }, [selectedVersionId, versionReloadTick, loadVersion]);

  // activeJobId varsa iş durumunu ölçülü aralıkla sor; bitince sürüm listesi ve bulguları yenile.
  useEffect(() => {
    if (pollingJobId === null || selectedVersionId === null) return;
    const versionIdForPoll = selectedVersionId;

    const poller = startJobPoller({
      jobId: pollingJobId,
      intervalMs: pollIntervalMs,
      poll: (id, signal) => client.getAnalysisJob(id, signal),
      onUpdate: (job) => {
        if (job.documentVersionId !== versionIdForPoll) return;
        setActiveJob(job);
        if (!isActiveAnalysisStatus(job.status)) {
          setPollingJobId(null);
          const currentVersion = versionsDataRef.current?.items.find(
            (item) => item.versionId === versionIdForPoll,
          );
          const currentMeta = versionMetaByIdRef.current.get(versionIdForPoll);
          const clearedMeta: DocumentVersionMetadata | undefined =
            currentMeta !== undefined
              ? {
                  ...(currentMeta.fileNameSafe !== undefined
                    ? { fileNameSafe: currentMeta.fileNameSafe }
                    : {}),
                  analysisStatus: job.status,
                }
              : undefined;
          if (currentVersion !== undefined) {
            const updatedVersion = { ...currentVersion, analysisStatus: job.status, aiExecution: job.aiExecution };
            if (versionsDataRef.current !== null) {
              const nextVersions: DocumentVersionsResponse = {
                ...versionsDataRef.current,
                items: versionsDataRef.current.items.map((item) =>
                  item.versionId === versionIdForPoll ? updatedVersion : item,
                ),
              };
              versionsDataRef.current = nextVersions;
              setVersionsData(nextVersions);
            }
            if (clearedMeta !== undefined) {
              const nextMeta = new Map(versionMetaByIdRef.current);
              nextMeta.set(versionIdForPoll, clearedMeta);
              versionMetaByIdRef.current = nextMeta;
              setVersionMetaById(nextMeta);
            }
            loadVersion(updatedVersion, job, clearedMeta);
          }
        }
      },
      onError: (error) => {
        setPollingJobId(null);
        setVersionError(classifyDocumentCheckError(error));
      },
    });

    return () => {
      poller.stop();
    };
  }, [pollingJobId, selectedVersionId, pollIntervalMs, client, loadVersion]);

  // activeJobId olmadığında da (veya jobId null döndüğünde) sürüm listesini yenileyerek süren analizi izle.
  useEffect(() => {
    if (!pollingVersionStatus || pollingJobId !== null || selectedVersionId === null) return;
    const versionIdForPoll = selectedVersionId;

    const poller = startVersionStatusPoller({
      versionId: versionIdForPoll,
      intervalMs: pollIntervalMs,
      poll: async (signal) => {
        const { versions, metadataByVersionId } = await fetchVersionsAndMetadata(signal);
        const matched = versions.items.find((item) => item.versionId === versionIdForPoll);
        const meta = metadataByVersionId.get(versionIdForPoll);
        const status = matched !== undefined ? resolveVersionAnalysisStatus(matched, meta) : undefined;
        return { versions, status, metadataByVersionId };
      },
      onUpdate: ({ versions, status, metadataByVersionId }) => {
        versionsDataRef.current = versions;
        setVersionsData(versions);
        if (metadataByVersionId !== undefined) {
          versionMetaByIdRef.current = metadataByVersionId;
          setVersionMetaById(metadataByVersionId);
        }
        const freshVersion = versions.items.find((item) => item.versionId === versionIdForPoll);
        const freshMeta = metadataByVersionId?.get(versionIdForPoll);
        if (freshVersion === undefined) {
          setPollingVersionStatus(false);
          return;
        }
        if (!isActiveAnalysisStatus(status)) {
          setPollingVersionStatus(false);
          setActiveJob((prev) =>
            prev !== null && prev.documentVersionId === versionIdForPoll && status !== undefined
              ? { ...prev, status }
              : null,
          );
          loadVersion(
            status !== undefined ? { ...freshVersion, analysisStatus: status } : freshVersion,
            null,
            freshMeta,
          );
        }
      },
      onError: (error) => {
        setPollingVersionStatus(false);
        setVersionError(classifyDocumentCheckError(error));
      },
    });

    return () => {
      poller.stop();
    };
  }, [
    pollingVersionStatus,
    pollingJobId,
    selectedVersionId,
    pollIntervalMs,
    fetchVersionsAndMetadata,
    loadVersion,
  ]);

  const findings = findingsData?.items ?? [];
  const visibleFindingsForViewer = useMemo(
    () => filterFindings(findings, findingFilter),
    [findings, findingFilter],
  );
  const locationGroups = useMemo(
    () => groupFindingsByLocation(visibleFindingsForViewer),
    [visibleFindingsForViewer],
  );
  const summary = useMemo(
    () =>
      summarizeFindings(
        findings,
        client.isMockClient ||
          selectedVersion?.aiExecution?.isMock === true ||
          activeJob?.aiExecution.isMock === true,
      ),
    [findings, client.isMockClient, selectedVersion, activeJob],
  );

  function handleFilterChange(nextFilter: FindingFilter) {
    setFindingFilter(nextFilter);
    const nextList = sortFindingsForDisplay(filterFindings(findings, nextFilter));
    if (selectedFindingId === null || !nextList.some((item) => item.findingId === selectedFindingId)) {
      setSelectedFindingId(nextList[0]?.findingId ?? null);
    }
  }

  function handleSelectDocumentTab(targetDocId: string) {
    if (targetDocId === documentId) return;
    if (onSelectDocument !== undefined) {
      onSelectDocument(targetDocId);
      return;
    }
    if (applicationId !== undefined && applicationId.length > 0 && onNavigate !== undefined) {
      onNavigate(
        `/basvurular/${encodeURIComponent(applicationId)}/belgeler/${encodeURIComponent(targetDocId)}`,
      );
    }
  }

  const selectedFinding = useMemo(
    () => findings.find((item) => item.findingId === selectedFindingId) ?? null,
    [findings, selectedFindingId],
  );

  const selectedLocationKey = useMemo(() => {
    if (selectedFinding === null || selectedFinding.location.kind === "document") return null;
    return getLocationKey(selectedFinding.location);
  }, [selectedFinding]);

  const effectiveAnalysisStatus =
    activeJob?.status ??
    (selectedVersion !== null
      ? resolveVersionAnalysisStatus(selectedVersion, selectedVersionMeta)
      : undefined) ??
    "completed";
  const isAnalysisRunning =
    isActiveAnalysisStatus(effectiveAnalysisStatus) ||
    pollingJobId !== null ||
    pollingVersionStatus;
  const isAnalysisFailed =
    !isAnalysisRunning &&
    (effectiveAnalysisStatus === "failed" || effectiveAnalysisStatus === "cancelled");
  const isOldVersion =
    selectedVersion !== null &&
    (!selectedVersion.isCurrent ||
      (versionsData?.currentVersionId !== null &&
        versionsData?.currentVersionId !== undefined &&
        selectedVersion.versionId !== versionsData.currentVersionId));

  function handleActivateGroup(group: FindingLocationGroup) {
    if (group.findings.length === 0) return;
    const currentIdx = group.findings.findIndex((item) => item.findingId === selectedFindingId);
    const nextFinding =
      currentIdx >= 0 && group.findings.length > 1
        ? group.findings[(currentIdx + 1) % group.findings.length]!
        : group.findings[0]!;
    setSelectedFindingId(nextFinding.findingId);
  }

  function handleJumpToMarker(finding: DocumentFindingItem) {
    if (finding.location.kind === "document") return;
    setSelectedFindingId(finding.findingId);
    setFocusMarkerSignal((n) => n + 1);
  }

  function handleJumpToFindings() {
    setFocusFindingSignal((n) => n + 1);
  }

  async function handleRetryAnalysis() {
    if (selectedVersion === null) return;
    setRetryBusy(true);
    setRetryError(null);
    const scope = `retry:${selectedVersion.versionId}`;
    const idempotencyKey = idempotencyRef.current!.getOrCreate(
      scope,
      JSON.stringify({ versionId: selectedVersion.versionId, forceRerun: true, reason: "retry_after_error" }),
    );
    try {
      const created = await client.createAnalysisJob(
        selectedVersion.versionId,
        { forceRerun: true, reason: "retry_after_error" },
        { csrfToken, idempotencyKey },
      );
      idempotencyRef.current!.clear(scope);
      const nextJob: AnalysisJobDetailResponse = {
        jobId: created.jobId,
        analysisRunId: created.analysisRunId,
        runNumber: created.runNumber,
        documentVersionId: created.documentVersionId,
        isCurrentVersion: selectedVersion.isCurrent,
        isLatestForVersion: false,
        status: created.status,
        ruleSetVersionId: created.ruleSetVersionId,
        policyVersionId: "",
        analysisProfileVersion: created.analysisProfileVersion,
        triggerKind: created.triggerKind,
        requiresHumanReview: created.status === "failed",
        aiExecution: created.aiExecution,
      };
      setActiveJob(nextJob);
      if (isActiveAnalysisStatus(created.status)) {
        if (created.jobId !== null && created.jobId.length > 0) {
          setPollingVersionStatus(false);
          setPollingJobId(created.jobId);
        } else {
          setPollingJobId(null);
          setPollingVersionStatus(true);
        }
      } else {
        setPollingJobId(null);
        setPollingVersionStatus(false);
        loadVersion({ ...selectedVersion, analysisStatus: created.status }, nextJob, selectedVersionMeta);
      }
    } catch (error) {
      const classified = classifyDocumentCheckError(error);
      if (!classified.retryable) {
        idempotencyRef.current!.clear(scope);
      }
      if (classified.kind === "unauthorized") {
        setVersionError(classified);
      } else {
        setRetryError(classified);
      }
    } finally {
      setRetryBusy(false);
    }
  }

  function handleMockDownload() {
    if (selectedVersion === null || binaryBytes === null || binaryBytes.byteLength === 0) return;
    const copy = new Uint8Array(binaryBytes.byteLength);
    copy.set(binaryBytes);
    const blob = new Blob([copy], { type: selectedVersion.mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = selectedVersionMeta?.fileNameSafe ?? `belge-v${selectedVersion.versionNumber}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderErrorCard(err: ErrorState, onRetry: () => void) {
    return (
      <div className={readOnly ? "" : "mx-auto max-w-[88rem] px-4 py-8 sm:px-8"}>
        <section
          role="alert"
          data-error-kind={err.kind}
          className="space-y-4 rounded-2xl border border-destructive-border bg-destructive-background p-6 text-destructive"
        >
          <h1 className="text-xl font-semibold">{headingForErrorKind(err.kind)}</h1>
          <p className="text-sm leading-6 text-foreground">{err.message}</p>
          <div className="flex flex-wrap gap-3">
            {err.kind === "unauthorized" ? (
              <a
                href="/login"
                onClick={(event) => navigateOrFollow(event, "/login")}
                className={buttonVariants({ variant: "default" })}
              >
                Giriş yap
              </a>
            ) : (
              err.retryable && (
                <Button variant="default" onClick={onRetry}>
                  Yeniden dene
                </Button>
              )
            )}
            {backHref !== undefined && (
              <a
                href={backHref}
                onClick={(event) => navigateOrFollow(event, backHref)}
                className={buttonVariants({ variant: "outline" })}
              >
                {backLabel}
              </a>
            )}
          </div>
        </section>
      </div>
    );
  }

  if (versionsLoading) {
    return (
      <div className={readOnly ? "" : "mx-auto max-w-[88rem] px-4 py-8 sm:px-8"}>
        <div role="status" className="rounded-2xl border border-border bg-secondary p-6 text-sm font-semibold text-foreground">
          Belge kontrol bilgileri yükleniyor…
        </div>
      </div>
    );
  }

  if (versionsError !== null) {
    return renderErrorCard(versionsError, () => setVersionsReloadTick((n) => n + 1));
  }

  if (versionsData === null || sortedVersions.length === 0 || selectedVersion === null) {
    return (
      <div className={readOnly ? "" : "mx-auto max-w-[88rem] px-4 py-8 sm:px-8"}>
        <section role="status" className="space-y-3 rounded-2xl border border-border bg-secondary p-6">
          <h1 className="text-2xl font-semibold">Bu belge için henüz sürüm yok</h1>
          <p className="text-sm text-muted-foreground">Belge yüklendikten sonra kontrol sonuçları burada görünür.</p>
          {uploadNewVersionHref !== undefined && (
            <a
              href={uploadNewVersionHref}
              onClick={(event) => navigateOrFollow(event, uploadNewVersionHref)}
              className={buttonVariants({ variant: "accent" })}
            >
              Yeni sürüm yükle
            </a>
          )}
        </section>
      </div>
    );
  }

  const attentionCount = summary.blockingCount + summary.reviewCount + summary.technicalErrorCount;
  const heroHeading = isAnalysisRunning
    ? effectiveAnalysisStatus === "queued"
      ? "Belge analiz sırasında"
      : "Belge kontrol ediliyor"
    : isAnalysisFailed
      ? "Analiz tamamlanamadı"
      : summary.blockingCount > 0
        ? `Göndermeden önce ${summary.blockingCount} kesin eksik var`
        : attentionCount > 0
          ? `${attentionCount} bulgu inceleme bekliyor`
          : "Kesin eksik bulunmuyor";

  const heroDescription = isAnalysisRunning
    ? "Kontrol tamamlandığında sonuçlar otomatik olarak yenilenir."
    : isAnalysisFailed
      ? "Bu durum sistem kaynaklı bir teknik hatadır; belge eksikliği sayılmaz. Analizi yeniden deneyebilirsiniz."
      : summary.blockingCount > 0
        ? "Düzeltmen gereken yerler belgenin üzerinde işaretli. Yalnızca kesin eksikler gönderimi durdurur."
        : summary.reviewCount > 0 || summary.technicalErrorCount > 0
          ? "Kesin eksik yok. Komisyon incelemesi uyarıları, belirsiz sonuçlar ve teknik hatalar gönderimi durdurmaz."
          : "Bu sürümde gönderimi engelleyen bir eksik bulunmadı.";

  const showDocumentTabs = appDocuments.length > 0 && applicationId !== undefined && applicationId.length > 0;

  return (
    <div className={readOnly ? "space-y-3" : ""}>
      {readOnly ? (
        <header className="space-y-3 rounded-xl border border-border bg-secondary px-4 py-3 text-foreground">
          {showDocumentTabs && (
            <div role="tablist" aria-label="Başvuru belgeleri" className="flex flex-wrap gap-2">
              {appDocuments.map((doc) => {
                const isActiveDoc = doc.documentId === documentId;
                const current = doc.versions.find((v) => v.isCurrent) ?? doc.versions[0];
                const counts = appFindingCounts.get(doc.documentId);
                return (
                  <button
                    key={doc.documentId}
                    type="button"
                    role="tab"
                    aria-selected={isActiveDoc}
                    onClick={() => handleSelectDocumentTab(doc.documentId)}
                    className={cn(
                      "inline-flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-lg border px-3.5 py-1.5 text-left text-sm font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      isActiveDoc
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-foreground hover:bg-muted",
                    )}
                  >
                    <span className="max-w-[16rem] truncate">{current?.fileNameSafe ?? doc.applicationDocumentType}</span>
                    <span className={cn("text-[13px] font-normal", isActiveDoc ? "text-white/80" : "text-muted-foreground")}>
                      {doc.applicationDocumentType} · {tabSubtitle(doc, counts, appFindingsLoaded)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <label htmlFor="document-version-select" className="text-sm font-semibold text-foreground">
                Sürüm
              </label>
              <select
                id="document-version-select"
                value={selectedVersion.versionId}
                onChange={(event) => setSelectedVersionId(event.target.value)}
                className="min-h-11 rounded-lg border border-input bg-background px-3 py-2 text-sm font-semibold text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {sortedVersions.map((ver) => (
                  <option key={ver.versionId} value={ver.versionId}>
                    Sürüm {ver.versionNumber} {ver.isCurrent ? "(Güncel)" : "(Eski)"} · {formatDateTime(ver.createdAt)}
                  </option>
                ))}
              </select>

              {!isAnalysisRunning && !isAnalysisFailed && versionError === null && (
                <div className="flex flex-wrap gap-1.5 text-[13px] font-semibold">
                  <span className="rounded-md border border-border bg-background px-2.5 py-1 text-foreground">
                    Kesin eksik: {summary.blockingCount}
                  </span>
                  <span className="rounded-md border border-border bg-background px-2.5 py-1 text-foreground">
                    Komisyon bakacak: {summary.reviewCount}
                  </span>
                  {summary.passCount > 0 && (
                    <span className="rounded-md border border-border bg-background px-2.5 py-1 text-foreground">
                      Geçerli: {summary.passCount}
                    </span>
                  )}
                  {summary.technicalErrorCount > 0 && (
                    <span className="rounded-md border border-border bg-background px-2.5 py-1 text-foreground">
                      Teknik hata: {summary.technicalErrorCount}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(summary.hasMockAi || client.isMockClient) && (
                <span
                  data-mock-badge="true"
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-[13px] font-semibold text-foreground"
                >
                  {client.isMockClient ? "Örnek veri · Mock AI" : "Mock AI sonucu"}
                </span>
              )}
              {client.isMockClient ? (
                <button
                  type="button"
                  disabled={binaryBytes === null || binaryBytes.byteLength === 0}
                  onClick={handleMockDownload}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Dosyayı indir
                </button>
              ) : (
                <a
                  href={client.getDownloadUrl(selectedVersion.versionId)}
                  download={selectedVersionMeta?.fileNameSafe}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Dosyayı indir
                </a>
              )}
            </div>
          </div>
        </header>
      ) : (
        <header className="bg-primary text-primary-foreground">
          <div className={cn("mx-auto max-w-[88rem] px-4 pt-5 sm:px-8 sm:pt-6", showDocumentTabs ? "pb-0" : "pb-6")}>
            <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-white/80">
              <div className="flex flex-wrap items-center gap-2">
                {backHref !== undefined && (
                  <>
                    <a
                      href={backHref}
                      onClick={(event) => navigateOrFollow(event, backHref)}
                      className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white focus-visible:outline-accent"
                    >
                      {backLabel}
                    </a>
                    <span aria-hidden="true">/</span>
                  </>
                )}
                <span className="font-semibold text-white">{versionsData.applicationDocumentType}</span>
                {selectedVersionMeta?.fileNameSafe !== undefined && (
                  <span className="text-white/80">· {selectedVersionMeta.fileNameSafe}</span>
                )}
              </div>

              {(summary.hasMockAi || client.isMockClient) && (
                <span
                  data-mock-badge="true"
                  className="rounded-md bg-white/15 px-2.5 py-1 text-[13px] font-semibold text-accent"
                >
                  {client.isMockClient ? "Örnek veri · Mock AI" : "Mock AI sonucu"}
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
              <div className="min-w-0 space-y-1.5">
                <h1 className="text-2xl font-semibold tracking-tight sm:text-4xl">{heroHeading}</h1>
                <p className="max-w-2xl text-sm leading-6 text-white/85">
                  {heroDescription}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:flex-nowrap">
                {uploadNewVersionHref !== undefined && (
                  <a
                    href={uploadNewVersionHref}
                    onClick={(event) => navigateOrFollow(event, uploadNewVersionHref)}
                    className={buttonVariants({ variant: "accent" })}
                  >
                    Yeni sürüm yükle
                  </a>
                )}
                <button
                  type="button"
                  disabled={isAnalysisRunning || retryBusy || versionLoading}
                  onClick={() => {
                    void handleRetryAnalysis();
                  }}
                  className={buttonVariants({ variant: "outline-dark" })}
                >
                  {retryBusy ? "Analiz başlatılıyor…" : "Yeniden analiz"}
                </button>
                {client.isMockClient ? (
                  <button
                    type="button"
                    disabled={binaryBytes === null || binaryBytes.byteLength === 0}
                    onClick={handleMockDownload}
                    className={buttonVariants({ variant: "outline-dark" })}
                  >
                    Dosyayı indir
                  </button>
                ) : (
                  <a
                    href={client.getDownloadUrl(selectedVersion.versionId)}
                    download={selectedVersionMeta?.fileNameSafe}
                    className={buttonVariants({ variant: "outline-dark" })}
                  >
                    Dosyayı indir
                  </a>
                )}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/15 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <label htmlFor="document-version-select" className="text-sm font-semibold text-white">
                  Belge sürümü
                </label>
                <select
                  id="document-version-select"
                  value={selectedVersion.versionId}
                  onChange={(event) => setSelectedVersionId(event.target.value)}
                  className="min-h-11 rounded-lg border border-white/30 bg-background px-3 py-2 text-sm font-semibold text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {sortedVersions.map((ver) => (
                    <option key={ver.versionId} value={ver.versionId}>
                      Sürüm {ver.versionNumber} {ver.isCurrent ? "(Güncel)" : "(Eski)"} · {formatDateTime(ver.createdAt)}
                    </option>
                  ))}
                </select>
              </div>

              {!isAnalysisRunning && !isAnalysisFailed && versionError === null && (
                <div className="flex flex-wrap gap-2 text-[13px] font-semibold">
                  <span className="rounded-md bg-white/15 px-2.5 py-1 text-white">
                    Kesin eksik: {summary.blockingCount}
                  </span>
                  <span className="rounded-md bg-white/15 px-2.5 py-1 text-white">
                    Komisyon bakacak: {summary.reviewCount}
                  </span>
                  {summary.passCount > 0 && (
                    <span className="rounded-md bg-white/15 px-2.5 py-1 text-white">
                      Geçerli: {summary.passCount}
                    </span>
                  )}
                  {summary.technicalErrorCount > 0 && (
                    <span className="rounded-md bg-white/15 px-2.5 py-1 text-accent">
                      Teknik hata: {summary.technicalErrorCount}
                    </span>
                  )}
                </div>
              )}
            </div>

            {showDocumentTabs && (
              <div
                role="tablist"
                aria-label="Başvuru belgeleri"
                className="mt-1 flex flex-col gap-1.5 pb-3 sm:flex-row sm:items-end sm:gap-2 sm:pb-0"
              >
                {appDocuments.map((doc) => {
                  const isActiveDoc = doc.documentId === documentId;
                  const current = doc.versions.find((v) => v.isCurrent) ?? doc.versions[0];
                  const counts = appFindingCounts.get(doc.documentId);
                  return (
                    <button
                      key={doc.documentId}
                      type="button"
                      role="tab"
                      aria-selected={isActiveDoc}
                      onClick={() => handleSelectDocumentTab(doc.documentId)}
                      className={cn(
                        "flex min-h-11 min-w-0 cursor-pointer flex-col items-start justify-center rounded-xl px-4 py-2.5 text-left transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-w-[13rem] sm:rounded-t-xl sm:rounded-b-none",
                        isActiveDoc
                          ? "bg-muted text-foreground"
                          : "bg-white/10 text-white hover:bg-white/15",
                      )}
                    >
                      <span className="w-full truncate text-sm font-semibold">
                        {current?.fileNameSafe ?? doc.applicationDocumentType}
                      </span>
                      <span
                        className={cn(
                          "text-[13px]",
                          isActiveDoc ? "text-muted-foreground" : "text-white/80",
                        )}
                      >
                        {tabSubtitle(doc, counts, appFindingsLoaded)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </header>
      )}

      <div className={readOnly ? "space-y-3" : "mx-auto max-w-[88rem] space-y-4 px-0 sm:px-0"}>
        {retryError !== null && (
          <div className={readOnly ? "" : "px-4 pt-4 sm:px-8"}>
            <section
              role="alert"
              data-retry-error-kind={retryError.kind}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive-border bg-destructive-background px-4 py-3 text-sm text-destructive"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold">{headingForErrorKind(retryError.kind)}</p>
                <p className="text-foreground">{retryError.message}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {retryError.retryable && (
                  <Button
                    variant="default"
                    disabled={retryBusy}
                    onClick={() => {
                      void handleRetryAnalysis();
                    }}
                  >
                    Yeniden dene
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => setRetryError(null)}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Kapat
                </button>
              </div>
            </section>
          </div>
        )}

        {isOldVersion && (
          <div className={readOnly ? "" : "px-4 pt-4 sm:px-8"}>
            <section
              role="status"
              data-old-version-banner="true"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-warning-border bg-warning-background px-4 py-3 text-sm text-foreground"
            >
              <div className="space-y-0.5">
                <p className="font-semibold text-warning">Bu eski sürüm</p>
                <p className="text-foreground">
                  Sürüm {selectedVersion.versionNumber} görüntüleniyor.
                  {currentVersion !== null
                    ? ` Güncel sürüm Sürüm ${currentVersion.versionNumber} olarak kayıtlı; eski sürüm bulguları gönderimi etkilemez.`
                    : ""}
                </p>
              </div>
              {currentVersion !== null && (
                <Button
                  variant="default"
                  onClick={() => setSelectedVersionId(currentVersion.versionId)}
                >
                  Güncel sürüme geç (Sürüm {currentVersion.versionNumber})
                </Button>
              )}
            </section>
          </div>
        )}

        {versionError !== null ? (
          renderErrorCard(versionError, () => setVersionReloadTick((n) => n + 1))
        ) : (
          <div
            className={cn(
              "grid min-w-0 bg-background lg:grid-cols-[minmax(0,1fr)_23rem]",
              readOnly ? "overflow-hidden rounded-xl border border-border" : "border-b border-border",
            )}
          >
            <section
              aria-label="Belge görünümü"
              className="min-w-0 bg-muted p-4 sm:p-6"
            >
              {versionLoading ? (
                <div role="status" className="rounded-xl border border-border bg-background p-6 text-sm font-semibold text-muted-foreground">
                  Sürüm {selectedVersion.versionNumber} yükleniyor…
                </div>
              ) : (
                <DocumentViewer
                  preview={previewData?.safeContent ?? null}
                  binaryBytes={binaryBytes}
                  mimeType={selectedVersion.mimeType}
                  locationGroups={isAnalysisRunning ? [] : locationGroups}
                  selectedLocationKey={isAnalysisRunning ? null : selectedLocationKey}
                  selectedFindingId={isAnalysisRunning ? null : selectedFindingId}
                  reducedMotion={reducedMotion}
                  focusMarkerSignal={focusMarkerSignal}
                  onActivateGroup={handleActivateGroup}
                  onJumpToFindings={handleJumpToFindings}
                />
              )}
            </section>

            <div className="min-w-0 border-t border-border bg-background p-4 sm:p-5 lg:border-t-0 lg:border-l">
              {onRevisionFinding && selectedFinding && !isOldVersion && (
                <button
                  type="button"
                  className={cn(buttonVariants({ variant: "outline" }), "mb-4 w-full bg-secondary")}
                  onClick={() => onRevisionFinding(selectedFinding, selectedVersion.versionId)}
                >
                  Düzeltme maddesine ekle
                </button>
              )}
              {versionLoading ? (
                <p role="status" className="text-sm text-muted-foreground">
                  Bulgular hazırlanıyor…
                </p>
              ) : isAnalysisRunning ? (
                <section role="status" className="space-y-3 rounded-xl border border-border bg-secondary p-4">
                  <p className="text-base font-semibold text-foreground">
                    {effectiveAnalysisStatus === "queued"
                      ? "Analiz sırada bekliyor…"
                      : "Analiz sürüyor…"}
                  </p>
                  <p className="text-sm leading-6 text-muted-foreground">
                    Belge kuralları kontrol ediliyor. Sayfa açık kaldığı sürece sonuç otomatik yenilenir; sayfadan çıkınca kontrol arka planda devam eder.
                  </p>
                  <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={
                        "h-full w-2/5 rounded-full bg-primary " +
                        (reducedMotion ? "" : "animate-pulse")
                      }
                    />
                  </div>
                </section>
              ) : isAnalysisFailed ? (
                <section role="alert" className="space-y-4 rounded-xl border border-border bg-secondary p-4">
                  <div className="space-y-1.5">
                    <span className="inline-block rounded-md border border-border bg-background px-2 py-0.5 text-[13px] font-semibold text-foreground">
                      Teknik hata
                    </span>
                    <h2 className="text-lg font-semibold text-foreground">
                      Analiz tamamlanamadı
                    </h2>
                    <p className="text-sm leading-6 text-foreground">
                      Bu durum sistem veya analiz servisinden kaynaklanan bir teknik hatadır; belge eksikliği sayılmaz ve başvuruyu otomatik reddetmez.
                    </p>
                    {activeJob?.errorSummary !== undefined && activeJob.errorSummary.length > 0 && (
                      <p className="rounded-lg border border-border bg-background p-3 text-[13px] text-muted-foreground">
                        {activeJob.errorSummary}
                      </p>
                    )}
                  </div>

                  {retryError !== null && (
                    <p role="alert" className="rounded-lg border border-destructive-border bg-destructive-background p-3 text-[13px] text-destructive">
                      {retryError.message}
                    </p>
                  )}

                  {!readOnly && (
                    <Button
                      variant="default"
                      className="w-full"
                      disabled={retryBusy}
                      onClick={() => {
                        void handleRetryAnalysis();
                      }}
                    >
                      {retryBusy ? "Analiz başlatılıyor…" : "Yeniden analiz et"}
                    </Button>
                  )}

                  {findings.length > 0 && (
                    <div className="border-t border-border pt-4">
                      <FindingsPanel
                        findings={findings}
                        summary={summary}
                        selectedFindingId={selectedFindingId}
                        reducedMotion={reducedMotion}
                        focusFindingSignal={focusFindingSignal}
                        filter={findingFilter}
                        onFilterChange={handleFilterChange}
                        {...(actionHintLabel !== undefined ? { actionHintLabel } : {})}
                        onSelectFinding={setSelectedFindingId}
                        onJumpToMarker={handleJumpToMarker}
                      />
                    </div>
                  )}
                </section>
              ) : (
                <FindingsPanel
                  findings={findings}
                  summary={summary}
                  selectedFindingId={selectedFindingId}
                  reducedMotion={reducedMotion}
                  focusFindingSignal={focusFindingSignal}
                  filter={findingFilter}
                  onFilterChange={handleFilterChange}
                  {...(actionHintLabel !== undefined ? { actionHintLabel } : {})}
                  onSelectFinding={setSelectedFindingId}
                  onJumpToMarker={handleJumpToMarker}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
