import { Inflate } from "fflate";
import { DocumentReadError, type DocumentReadLimits, type DocumentSecurityNote } from "./types.js";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;
const INFLATE_CHUNK_BYTES = 4096;
const RATIO_MIN_UNCOMPRESSED_BYTES = 1024;

const MACRO_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)vbaproject\.bin$/i,
  /(?:^|\/)vbadata\.xml$/i,
  /(?:^|\/)vbasignature(?:\.xml|\.bin)?$/i,
  /(?:^|\/)xl\/macrosheets(?:\/|$)/i,
  /(?:^|\/)xl\/dialogsheets(?:\/|$)/i,
  /(?:^|\/)activex(?:\/|$)/i,
];

const EMBEDDING_PATH_PATTERN = /(?:^|\/)(?:word|xl)\/embeddings(?:\/|$)/i;

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface SafeZipEntry {
  readonly name: string;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

export interface SafeZipArchive {
  readonly entries: readonly SafeZipEntry[];
  readonly securityNotes: readonly DocumentSecurityNote[];
  hasEntry(name: string): boolean;
  readEntry(name: string): Uint8Array | undefined;
  readEntryText(name: string): string | undefined;
}

function readU16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < 22) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP paketi eksik veya bozuk.");
  }
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (readU32(view, offset) === EOCD_SIGNATURE) return offset;
  }
  throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP sonu kaydı bulunamadı.");
}

function validateEntryName(rawName: string): string {
  if (rawName.length === 0 || rawName.includes("\0") || rawName.includes("\\") || rawName.startsWith("/")) {
    throw new DocumentReadError("invalid_input", "invalid_path", "Arşiv içinde geçersiz dosya yolu var.");
  }
  if (/^[a-zA-Z]:/.test(rawName)) {
    throw new DocumentReadError("invalid_input", "invalid_path", "Arşiv içinde mutlak yol kullanılamaz.");
  }
  const segments = rawName.split("/");
  if (segments.some((segment) => segment === "..")) {
    throw new DocumentReadError("invalid_input", "invalid_path", "Arşiv içinde üst dizin yolu kullanılamaz.");
  }
  return rawName.replace(/^\.\//, "");
}

function checkRatio(uncompressed: number, compressed: number, maxRatio: number): void {
  if (uncompressed <= RATIO_MIN_UNCOMPRESSED_BYTES) return;
  if (compressed === 0 || uncompressed / compressed > maxRatio) {
    throw new DocumentReadError("file_too_large", "zip_bomb_ratio", "Arşiv sıkıştırma oranı izin verilen sınırı aşıyor.");
  }
}

export function inspectSafeZip(bytes: Uint8Array, limits: DocumentReadLimits): SafeZipArchive {
  if (bytes.byteLength > limits.maxFileBytes) {
    throw new DocumentReadError("file_too_large", "file_size_limit", "Dosya boyutu izin verilen sınırı aşıyor.");
  }
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new DocumentReadError("invalid_input", "invalid_magic_bytes", "Dosya geçerli bir ZIP/OOXML paketi değil.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);
  const diskNumber = readU16(view, eocdOffset + 4);
  const cdDisk = readU16(view, eocdOffset + 6);
  const entriesOnDisk = readU16(view, eocdOffset + 8);
  const totalEntries = readU16(view, eocdOffset + 10);
  const cdSize = readU32(view, eocdOffset + 12);
  const cdOffset = readU32(view, eocdOffset + 16);
  const commentLength = readU16(view, eocdOffset + 20);

  if (eocdOffset + 22 + commentLength !== bytes.byteLength) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP paketi beklenen yapıyla uyuşmuyor.");
  }
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new DocumentReadError("unsupported_file", "corrupt_archive", "Çok parçalı ZIP arşivleri desteklenmez.");
  }
  if (totalEntries === ZIP64_SENTINEL_16 || cdSize === ZIP64_SENTINEL_32 || cdOffset === ZIP64_SENTINEL_32) {
    throw new DocumentReadError("file_too_large", "zip_bomb_size", "ZIP64 arşivleri desteklenmez.");
  }
  if (totalEntries === 0 || totalEntries > limits.maxEntries) {
    throw new DocumentReadError(
      totalEntries === 0 ? "invalid_input" : "file_too_large",
      totalEntries === 0 ? "corrupt_archive" : "zip_bomb_entries",
      totalEntries === 0 ? "ZIP paketi boş." : "Arşivdeki öğe sayısı izin verilen sınırı aşıyor.",
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP dizin sınırları geçersiz.");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: SafeZipEntry[] = [];
  const entryMap = new Map<string, SafeZipEntry>();
  const seenLower = new Set<string>();
  const securityNotes = new Set<DocumentSecurityNote>();
  let declaredTotalUncompressed = 0;
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > eocdOffset || readU32(view, cursor) !== CD_SIGNATURE) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP dizin kaydı bozuk.");
    }
    const flags = readU16(view, cursor + 8);
    const method = readU16(view, cursor + 10);
    const entryCrc = readU32(view, cursor + 16);
    const compressedSize = readU32(view, cursor + 20);
    const uncompressedSize = readU32(view, cursor + 24);
    const nameLen = readU16(view, cursor + 28);
    const extraLen = readU16(view, cursor + 30);
    const commentLen = readU16(view, cursor + 32);
    const localHeaderOffset = readU32(view, cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP dizin kaydı kesik.");
    }
    if ((flags & 0x01) !== 0) {
      throw new DocumentReadError("unsupported_file", "encrypted_file", "Şifreli OOXML arşivleri desteklenmez.");
    }
    if (method !== 0 && method !== 8) {
      throw new DocumentReadError("unsupported_file", "corrupt_archive", "Desteklenmeyen sıkıştırma yöntemi bulundu.");
    }
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localHeaderOffset === ZIP64_SENTINEL_32
    ) {
      throw new DocumentReadError("file_too_large", "zip_bomb_size", "ZIP64 öğesi desteklenmez.");
    }

    let rawName: string;
    try {
      rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    } catch {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP dosya adı UTF-8 biçiminde değil.");
    }

    const name = validateEntryName(rawName);
    const lowerName = name.toLowerCase();
    if (seenLower.has(lowerName)) {
      throw new DocumentReadError("invalid_input", "duplicate_entry", "Arşivde yinelenen dosya yolu var.");
    }
    seenLower.add(lowerName);

    if (MACRO_PATH_PATTERNS.some((pattern) => pattern.test(name))) {
      throw new DocumentReadError("unsupported_file", "macro_detected", "Makrolu dosya kabul edilmez.");
    }
    if (EMBEDDING_PATH_PATTERN.test(name)) {
      securityNotes.add("embedded_objects_ignored");
    }

    declaredTotalUncompressed += uncompressedSize;
    if (declaredTotalUncompressed > limits.maxUncompressedBytes) {
      throw new DocumentReadError("file_too_large", "zip_bomb_size", "Açılmış boyut izin verilen sınırı aşıyor.");
    }
    checkRatio(uncompressedSize, compressedSize, limits.maxCompressionRatio);

    if (localHeaderOffset + 30 > cdOffset) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP yerel başlık konumu geçersiz.");
    }

    const entry: SafeZipEntry = { name, method, crc32: entryCrc, compressedSize, uncompressedSize, localHeaderOffset };
    entries.push(entry);
    entryMap.set(lowerName, entry);
    cursor = recordEnd;
  }

  let totalActualInflated = 0;

  function readEntryBytes(name: string): Uint8Array | undefined {
    const entry = entryMap.get(name.replace(/^\.\//, "").toLowerCase());
    if (entry === undefined) return undefined;
    if (readU32(view, entry.localHeaderOffset) !== LOCAL_SIGNATURE) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP yerel başlık imzası geçersiz.");
    }
    const localMethod = readU16(view, entry.localHeaderOffset + 8);
    if (localMethod !== entry.method) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP sıkıştırma yöntemi tutarsız.");
    }
    const localNameLen = readU16(view, entry.localHeaderOffset + 26);
    const localExtraLen = readU16(view, entry.localHeaderOffset + 28);
    const dataOffset = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataOffset + entry.compressedSize;
    if (dataEnd > cdOffset) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP veri bloğu kesik.");
    }
    const compressed = bytes.subarray(dataOffset, dataEnd);

    let output: Uint8Array;
    if (entry.method === 0) {
      if (totalActualInflated + compressed.byteLength > limits.maxUncompressedBytes) {
        throw new DocumentReadError("file_too_large", "zip_bomb_size", "Açılmış boyut izin verilen sınırı aşıyor.");
      }
      output = compressed.slice();
      totalActualInflated += output.byteLength;
    } else {
      const chunks: Uint8Array[] = [];
      let entryInflated = 0;
      let streamError: unknown;
      const inflater = new Inflate((chunk) => {
        if (streamError !== undefined) return;
        entryInflated += chunk.byteLength;
        totalActualInflated += chunk.byteLength;
        if (totalActualInflated > limits.maxUncompressedBytes) {
          streamError = new DocumentReadError("file_too_large", "zip_bomb_size", "Açılmış boyut izin verilen sınırı aşıyor.");
          return;
        }
        try {
          checkRatio(entryInflated, entry.compressedSize, limits.maxCompressionRatio);
        } catch (error) {
          streamError = error;
          return;
        }
        chunks.push(chunk.slice());
      });

      try {
        for (let offset = 0; offset < compressed.byteLength; offset += INFLATE_CHUNK_BYTES) {
          const end = Math.min(offset + INFLATE_CHUNK_BYTES, compressed.byteLength);
          inflater.push(compressed.subarray(offset, end), end === compressed.byteLength);
          if (streamError !== undefined) throw streamError;
        }
        if (compressed.byteLength === 0) {
          inflater.push(new Uint8Array(0), true);
        }
      } catch (error) {
        if (error instanceof DocumentReadError) throw error;
        throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP sıkıştırılmış verisi bozuk.");
      }
      if (streamError !== undefined) throw streamError;

      output = new Uint8Array(entryInflated);
      let writePos = 0;
      for (const chunk of chunks) {
        output.set(chunk, writePos);
        writePos += chunk.byteLength;
      }
    }

    checkRatio(output.byteLength, entry.compressedSize, limits.maxCompressionRatio);
    if (crc32(output) !== entry.crc32) {
      throw new DocumentReadError("invalid_input", "corrupt_archive", "ZIP bütünlük kontrolü (CRC) başarısız.");
    }
    return output;
  }

  return {
    entries,
    securityNotes: [...securityNotes],
    hasEntry(name: string): boolean {
      return entryMap.has(name.replace(/^\.\//, "").toLowerCase());
    },
    readEntry: readEntryBytes,
    readEntryText(name: string): string | undefined {
      const content = readEntryBytes(name);
      if (content === undefined) return undefined;
      try {
        return decoder.decode(content);
      } catch {
        throw new DocumentReadError("invalid_input", "corrupt_xml", "XML içeriği geçerli UTF-8 değil.");
      }
    },
  };
}
