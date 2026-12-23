/**
 * YALNIZ GELİŞTİRME VE TEST İÇİNDİR — production derlemesine girmez.
 * Sentetik PDF (çok sayfalı ve 90° döndürülmüş sayfalı), sentetik PNG, DOCX ve XLSX örnekleri üretir.
 */

const textEncoder = new TextEncoder();

function escapePdfText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

interface PdfPageSpec {
  readonly width: number;
  readonly height: number;
  readonly rotate?: 0 | 90 | 180 | 270;
  readonly stream: string;
}

function buildMinimalPdf(pages: readonly PdfPageSpec[]): Uint8Array {
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica font
  const pageObjectIds: number[] = [];
  const nextIdStart = 4;

  for (let i = 0; i < pages.length; i += 1) {
    pageObjectIds.push(nextIdStart + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] >>\nendobj\n`,
  );
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const pageId = nextIdStart + i * 2;
    const contentId = pageId + 1;
    const streamBytes = textEncoder.encode(page.stream);
    const rotatePart = page.rotate !== undefined && page.rotate !== 0 ? ` /Rotate ${page.rotate}` : "";
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}]${rotatePart} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n${page.stream}\nendstream\nendobj\n`,
    );
  }

  let output = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(textEncoder.encode(output).byteLength);
    output += obj;
  }

  const xrefOffset = textEncoder.encode(output).byteLength;
  output += `xref\n0 ${objects.length + 1}\n`;
  output += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    output += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return textEncoder.encode(output);
}

function pdfBox(x: number, y: number, w: number, h: number, label: string, value: string): string {
  return [
    "0.78 0.84 0.83 RG 1 w",
    `${x} ${y} ${w} ${h} re S`,
    "0.30 0.39 0.40 rg",
    `BT /F1 9 Tf ${x + 10} ${y + h - 16} Td (${escapePdfText(label)}) Tj ET`,
    "0.07 0.16 0.17 rg",
    `BT /F1 12 Tf ${x + 10} ${y + 14} Td (${escapePdfText(value)}) Tj ET`,
  ].join("\n");
}

/**
 * 2 sayfalı sentetik EK-1 PDF üretir:
 * - Sayfa 1: Dikey A4 (595x842), bilinen kutu koordinatlarıyla
 * - Sayfa 2: 90° döndürülmüş (/Rotate 90) yatay ek sayfa
 */
export function buildSyntheticEk1Pdf(version: 1 | 2): Uint8Array {
  const phoneText = version === 1 ? "Bos birakilmis" : "0266 555 01 42";
  const endDateText = version === 1 ? "30 Temmuz 2027" : "2 Agustos 2027";

  const page1Stream = [
    "0.05 0.17 0.19 rg",
    "BT /F1 18 Tf 45 785 Td (Yaz staji basvuru formu) Tj ET",
    "BT /F1 12 Tf 515 785 Td (EK-1) Tj ET",
    "0.05 0.17 0.19 RG 2 w 45 772 m 550 772 l S",
    "0.07 0.16 0.17 rg",
    "BT /F1 11 Tf 45 745 Td (Ogrenci) Tj ET",
    pdfBox(45, 685, 250, 50, "Ad soyad", "Deniz Aksoy"),
    pdfBox(295, 685, 255, 50, "Ogrenci numarasi", "202313709042"),
    "0.07 0.16 0.17 rg",
    "BT /F1 11 Tf 45 650 Td (Firma bilgileri) Tj ET",
    pdfBox(45, 590, 250, 50, "Firma adi", "Mavi Kiyi Yazilim"),
    pdfBox(295, 590, 255, 50, "Faaliyet alani", "Yazilim gelistirme"),
    pdfBox(45, 540, 250, 50, "E-posta", "staj@mavikiyi.example"),
    // Telefon kutusu: PDF x=295..550, y=540..590 -> norm x=0.4958, y=0.2993, w=0.4286, h=0.0594
    pdfBox(295, 540, 255, 50, "Telefon", phoneText),
    "0.07 0.16 0.17 rg",
    "BT /F1 11 Tf 45 505 Td (Staj bilgileri) Tj ET",
    pdfBox(45, 445, 250, 50, "Baslangic", "5 Temmuz 2027"),
    // Bitis tarihi kutusu: PDF x=295..550, y=445..495 -> norm x=0.4958, y=0.4121, w=0.4286, h=0.0594
    pdfBox(295, 445, 255, 50, "Bitis", endDateText),
    pdfBox(45, 395, 250, 50, "Cumartesi calismasi", "Hayir"),
    pdfBox(295, 395, 255, 50, "Ucret", "Evet"),
    "0.07 0.16 0.17 rg",
    "BT /F1 11 Tf 45 360 Td (Firma onayi) Tj ET",
    // Imza ve kase kutusu: PDF x=45..550, y=240..345 -> norm x=0.0756, y=0.5903, w=0.8487, h=0.1247
    pdfBox(45, 240, 505, 105, "Imza ve kase", "MAVI KIYI YAZILIM - Balikesir (Ornek kase)"),
    "0.11 0.35 0.56 RG 1.5 w 65 258 175 44 re S",
    "0.30 0.39 0.40 rg",
    "BT /F1 9 Tf 45 70 Td (Sentetik test belgesi - Sayfa 1 / 2) Tj ET",
  ].join("\n");

  // Sayfa 2: /Rotate 90 ile yatay gorunum (gorunen genislik=842, yukseklik=595)
  // PDF /Rotate 90 donusumunde PDF kutusu (pdfX, pdfY, pdfW, pdfH) gorunende:
  // left = pdfY / 842, top = pdfX / 595, width = pdfH / 842, height = pdfW / 595
  // Metin saat yonunde 90° donunce duz okunabilsin diye CTM [0 1 -1 0 pdfX pdfY] ile yazilir.
  const page2Stream = [
    "q 0 1 -1 0 90 70 cm 0.05 0.17 0.19 rg BT /F1 16 Tf 0 0 Td (EK-1 Ek Sayfa - 90 derece dondurulmus yatay belge) Tj ET Q",
    // PDF kutu: x=150..270 (h=120), y=80..420 (w=340) -> gorunende left=80/842=0.0950, top=150/595=0.2521, w=340/842=0.4038, h=120/595=0.2017
    "0.78 0.84 0.83 RG 1.5 w 150 80 120 340 re S",
    "q 0 1 -1 0 190 95 cm 0.30 0.39 0.40 rg BT /F1 10 Tf 0 0 Td (Yetkili imza tarihi - Sayfa 2) Tj ET Q",
    `q 0 1 -1 0 235 95 cm 0.07 0.16 0.17 rg BT /F1 13 Tf 0 0 Td (${version === 1 ? "Tarih eksik" : "10 Haziran 2027"}) Tj ET Q`,
    // Ikinci kutu: x=150..270, y=450..760
    "0.78 0.84 0.83 RG 1.5 w 150 450 120 310 re S",
    "q 0 1 -1 0 190 465 cm 0.30 0.39 0.40 rg BT /F1 10 Tf 0 0 Td (Kurum onay durumu) Tj ET Q",
    "q 0 1 -1 0 235 465 cm 0.07 0.16 0.17 rg BT /F1 13 Tf 0 0 Td (Onay alani hazir) Tj ET Q",
    "q 0 1 -1 0 545 70 cm 0.30 0.39 0.40 rg BT /F1 9 Tf 0 0 Td (Sentetik test belgesi - Sayfa 2 / 2 - Rotate 90) Tj ET Q",
  ].join("\n");

  return buildMinimalPdf([
    { width: 595, height: 842, rotate: 0, stream: page1Stream },
    { width: 595, height: 842, rotate: 90, stream: page2Stream },
  ]);
}

// --- Saf JS sentetik PNG üretici (dış bağımlılıksız, geçerli CRC32 + zlib) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  writeU32BE(out, 8 + data.length, crc);
  return out;
}

function encodeUncompressedZlib(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.ceil(raw.length / maxBlock);
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let readPos = 0;
  let writePos = 2;
  for (let b = 0; b < blockCount; b += 1) {
    const remaining = raw.length - readPos;
    const len = Math.min(maxBlock, remaining);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    out[writePos++] = isFinal;
    out[writePos++] = len & 0xff;
    out[writePos++] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[writePos++] = nlen & 0xff;
    out[writePos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(readPos, readPos + len), writePos);
    readPos += len;
    writePos += len;
  }
  writeU32BE(out, writePos, adler32(raw));
  return out;
}

/**
 * 640x440 boyutunda sentetik taranmış belge PNG'si üretir.
 * Çizilen dikdörtgen alanlar page_region koordinatlarıyla bire bir örtüşür.
 */
export function buildSyntheticScanPng(version: 1 | 2): Uint8Array {
  const width = 640;
  const height = 440;
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);

  const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = y * stride + 1 + x * 3;
    raw[idx] = r;
    raw[idx + 1] = g;
    raw[idx + 2] = b;
  };

  const fillRect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        setPixel(px, py, r, g, b);
      }
    }
  };

  const strokeRect = (x: number, y: number, w: number, h: number, t: number, r: number, g: number, b: number) => {
    fillRect(x, y, w, t, r, g, b);
    fillRect(x, y + h - t, w, t, r, g, b);
    fillRect(x, y, t, h, r, g, b);
    fillRect(x + w - t, y, t, h, r, g, b);
  };

  // Beyaz kağıt zemin
  fillRect(0, 0, width, height, 255, 255, 255);
  // Üst başlık şeridi
  fillRect(32, 24, 576, 44, 12, 43, 48);
  // Başlık metni simülasyonu (beyaz satır çizgileri)
  fillRect(52, 40, 210, 10, 255, 255, 255);
  fillRect(520, 40, 68, 10, 143, 227, 207);

  // Öğrenci / Firma satırı 1 (sol + sağ kutular)
  fillRect(32, 92, 280, 76, 246, 250, 249);
  strokeRect(32, 92, 280, 76, 2, 203, 216, 214);
  fillRect(48, 110, 120, 8, 75, 98, 100);
  fillRect(48, 134, 185, 12, 18, 40, 43);

  // Sağ üst kutu (Telefon / Tarih alanı: x=328..608, y=92..168 -> norm x=0.5125, y=0.2091, w=0.4375, h=0.1727)
  fillRect(328, 92, 280, 76, 246, 250, 249);
  strokeRect(328, 92, 280, 76, 2, 203, 216, 214);
  fillRect(344, 110, 110, 8, 75, 98, 100);
  if (version === 2) {
    fillRect(344, 134, 160, 12, 19, 90, 76);
  }

  // Orta bilgi kutusu
  fillRect(32, 188, 576, 84, 246, 250, 249);
  strokeRect(32, 188, 576, 84, 2, 203, 216, 214);
  fillRect(48, 206, 150, 8, 75, 98, 100);
  fillRect(48, 228, 360, 10, 18, 40, 43);
  fillRect(48, 246, 280, 10, 18, 40, 43);

  // Alt imza / kaşe kutusu: x=32..608, y=292..404 -> norm x=0.05, y=0.6636, w=0.90, h=0.2545
  fillRect(32, 292, 576, 112, 252, 250, 245);
  strokeRect(32, 292, 576, 112, 2, 203, 216, 214);
  // Örnek kaşe çerçevesi
  strokeRect(64, 320, 190, 56, 3, 46, 94, 168);
  fillRect(84, 336, 148, 8, 46, 94, 168);
  fillRect(102, 354, 110, 6, 46, 94, 168);
  // Örnek imza çizgisi
  for (let i = 0; i < 120; i += 1) {
    const sy = Math.round(352 + Math.sin(i * 0.14) * 14);
    fillRect(280 + i, sy, 3, 3, 28, 54, 120);
  }

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", encodeUncompressedZlib(raw));
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const png = new Uint8Array(signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let pos = 0;
  png.set(signature, pos); pos += signature.length;
  png.set(ihdrChunk, pos); pos += ihdrChunk.length;
  png.set(idatChunk, pos); pos += idatChunk.length;
  png.set(iendChunk, pos);
  return png;
}
