import type { DocumentReference } from "@stajz/contracts";
import {
  DocumentReadError,
  resolveLimits,
  type DocumentReadLimits,
  type DocumentReadResult,
} from "./types.js";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 24 || PNG_MAGIC.some((expected, idx) => bytes[idx] !== expected)) {
    throw new DocumentReadError("invalid_input", "invalid_magic_bytes", "Dosya geçerli bir PNG görüntüsü değil.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLength = view.getUint32(8, false);
  const ihdrType = view.getUint32(12, false);
  // "IHDR" === 0x49484452
  if (ihdrLength < 13 || ihdrType !== 0x49484452) {
    throw new DocumentReadError("invalid_input", "corrupt_image", "PNG başlığı bozuk.");
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    throw new DocumentReadError("invalid_input", "corrupt_image", "PNG boyutları geçersiz.");
  }
  return { width, height };
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new DocumentReadError("invalid_input", "invalid_magic_bytes", "Dosya geçerli bir JPEG görüntüsü değil.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG işaretçi yapısı bozuk.");
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset] ?? 0;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.byteLength) {
      throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG bölümü kesik.");
    }
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) {
      throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG bölüm uzunluğu geçersiz.");
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7) {
        throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG SOF bölümü bozuk.");
      }
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      if (width === 0 || height === 0) {
        throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG boyutları geçersiz.");
      }
      return { width, height };
    }
    offset += segmentLength;
  }
  throw new DocumentReadError("invalid_input", "corrupt_image", "JPEG boyut bilgisi bulunamadı.");
}

export function readImage(
  bytes: Uint8Array,
  document: DocumentReference & { readonly type: "jpeg" | "png" },
  limitOverrides?: Partial<DocumentReadLimits>,
): DocumentReadResult {
  const limits = resolveLimits(limitOverrides);
  if (bytes.byteLength > limits.maxFileBytes) {
    throw new DocumentReadError("file_too_large", "file_size_limit", "Görüntü dosya boyutu izin verilen sınırı aşıyor.");
  }
  const { width, height } = document.type === "png" ? readPngDimensions(bytes) : readJpegDimensions(bytes);
  if (width > limits.maxImageDimension || height > limits.maxImageDimension) {
    throw new DocumentReadError("file_too_large", "limit_exceeded", "Görüntü çözünürlüğü izin verilen sınırı aşıyor.");
  }

  return {
    document,
    extraction: {
      status: "uncertain",
      document,
      method: "embedded_text",
      explanation: "Görüntü dosyasında gömülü metin yoktur; OCR gerekir.",
      alternatives: [],
    },
    preview: {
      kind: "image",
      width,
      height,
      segments: [],
    },
    needsOcr: true,
    uncertainCells: [],
    securityNotes: [],
  };
}
