import { DocxPreviewView } from "./DocxPreviewView.js";
import type { FindingLocationGroup } from "./findings-model.js";
import { ImageCanvasView } from "./ImageCanvasView.js";
import { PdfCanvasView } from "./PdfCanvasView.js";
import type { SafePreviewContent } from "./types.js";
import { XlsxPreviewView } from "./XlsxPreviewView.js";

export interface DocumentViewerProps {
  readonly preview: SafePreviewContent | null;
  readonly binaryBytes: Uint8Array | null;
  readonly mimeType: string;
  readonly locationGroups: readonly FindingLocationGroup[];
  readonly selectedLocationKey: string | null;
  readonly selectedFindingId: string | null;
  readonly reducedMotion: boolean;
  readonly focusMarkerSignal: number;
  readonly onActivateGroup: (group: FindingLocationGroup) => void;
  readonly onJumpToFindings: () => void;
}

export function DocumentViewer({
  preview,
  binaryBytes,
  mimeType,
  locationGroups,
  selectedLocationKey,
  selectedFindingId,
  reducedMotion,
  focusMarkerSignal,
  onActivateGroup,
  onJumpToFindings,
}: DocumentViewerProps) {
  if (preview === null) {
    return (
      <div
        role="status"
        className="flex min-h-72 items-center justify-center rounded-xl border border-border bg-background p-6 text-center text-sm text-muted-foreground"
      >
        Belge önizlemesi henüz hazır değil.
      </div>
    );
  }

  switch (preview.kind) {
    case "pdf":
      return (
        <PdfCanvasView
          bytes={binaryBytes}
          locationGroups={locationGroups}
          selectedLocationKey={selectedLocationKey}
          selectedFindingId={selectedFindingId}
          reducedMotion={reducedMotion}
          focusMarkerSignal={focusMarkerSignal}
          onActivateGroup={onActivateGroup}
          onJumpToFindings={onJumpToFindings}
        />
      );

    case "image":
      return (
        <ImageCanvasView
          preview={preview}
          bytes={binaryBytes}
          mimeType={mimeType}
          locationGroups={locationGroups}
          selectedLocationKey={selectedLocationKey}
          selectedFindingId={selectedFindingId}
          reducedMotion={reducedMotion}
          focusMarkerSignal={focusMarkerSignal}
          onActivateGroup={onActivateGroup}
          onJumpToFindings={onJumpToFindings}
        />
      );

    case "docx":
      return (
        <DocxPreviewView
          preview={preview}
          locationGroups={locationGroups}
          selectedLocationKey={selectedLocationKey}
          selectedFindingId={selectedFindingId}
          reducedMotion={reducedMotion}
          focusMarkerSignal={focusMarkerSignal}
          onActivateGroup={onActivateGroup}
          onJumpToFindings={onJumpToFindings}
        />
      );

    case "xlsx":
      return (
        <XlsxPreviewView
          preview={preview}
          locationGroups={locationGroups}
          selectedLocationKey={selectedLocationKey}
          selectedFindingId={selectedFindingId}
          reducedMotion={reducedMotion}
          focusMarkerSignal={focusMarkerSignal}
          onActivateGroup={onActivateGroup}
          onJumpToFindings={onJumpToFindings}
        />
      );

    default:
      return (
        <div
          role="alert"
          className="flex min-h-72 items-center justify-center rounded-xl border border-border bg-background p-6 text-center text-sm text-muted-foreground"
        >
          Bu belge biçimi için güvenli önizleme gösterilemiyor.
        </div>
      );
  }
}
