import { readFile } from "node:fs/promises";
import { Value } from "@sinclair/typebox/value";
import { TextExtractionResultSchema } from "@stajz/contracts";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { DocumentReadError, readDocument } from "./index.js";
import { pdfImageRegions } from "./pdf-reader.js";
import {
  buildSyntheticDocx,
  buildSyntheticJpeg,
  buildSyntheticPdf,
  buildSyntheticPng,
  buildSyntheticXlsx,
} from "./test-helpers.js";

describe("document adapter readers", () => {
  it("reads the existing synthetic DOCX fixture with exact paragraph and table cell locations", async () => {
    const docxUrl = new URL("../../../testkit/fixtures/documents/synthetic-contract.docx", import.meta.url);
    const bytes = new Uint8Array(await readFile(docxUrl));
    const result = await readDocument(bytes, { id: "synthetic-docx", type: "docx", version: 1 });

    expect(result.needsOcr).toBe(false);
    expect(Value.Check(TextExtractionResultSchema, result.extraction)).toBe(true);
    expect(result.extraction.status).toBe("success");
    expect("execution" in result.extraction).toBe(false);
    expect(result.preview.kind).toBe("docx");
    if (result.preview.kind === "docx") {
      expect(result.preview.blocks).toHaveLength(3);
      expect(result.preview.blocks[0]).toMatchObject({
        kind: "paragraph",
        paragraphIndex: 0,
        text: "student.email=ogrenci@example.test",
        location: { kind: "docx_paragraph", paragraphIndex: 0 },
      });
      expect(result.preview.blocks[1]).toMatchObject({
        kind: "paragraph",
        paragraphIndex: 1,
        text: "student.phone=0500 000 00 00",
        location: { kind: "docx_paragraph", paragraphIndex: 1 },
      });
      expect(result.preview.blocks[2]).toMatchObject({
        kind: "table",
        tableIndex: 0,
        rows: [
          {
            rowIndex: 0,
            cells: [
              {
                cellIndex: 0,
                text: "Şirket: Örnek Kurgu",
                location: { kind: "docx_table_cell", tableIndex: 0, rowIndex: 0, cellIndex: 0 },
              },
            ],
          },
        ],
      });
    }
  });

  it("reads the existing synthetic XLSX fixture with exact sheet and cell coordinates", async () => {
    const xlsxUrl = new URL("../../../testkit/fixtures/documents/synthetic-contract.xlsx", import.meta.url);
    const bytes = new Uint8Array(await readFile(xlsxUrl));
    const result = await readDocument(bytes, { id: "synthetic-xlsx", type: "xlsx", version: 1 });

    expect(result.needsOcr).toBe(false);
    expect(Value.Check(TextExtractionResultSchema, result.extraction)).toBe(true);
    expect(result.extraction.status).toBe("success");
    expect(result.preview.kind).toBe("xlsx");
    if (result.preview.kind === "xlsx") {
      expect(result.preview.sheets[0]?.sheetName).toBe("Staj");
      expect(result.preview.sheets[0]?.rows[1]?.cells[0]).toMatchObject({
        address: "C3",
        text: "ogrenci@example.test",
        valueStatus: "present",
        formulaIgnored: false,
        location: { kind: "xlsx_cell", sheetName: "Staj", range: "C3" },
      });
    }
  });

  it("reads XLSX shared strings, cached formula values, and marks missing formula values uncertain", async () => {
    const bytes = buildSyntheticXlsx({
      sharedStrings: ["Öğrenci E-posta", "ogrenci@example.test"],
      sheets: [
        {
          name: "Basvuru",
          cells: [
            { ref: "A1", type: "s", value: "0" },
            { ref: "B1", type: "s", value: "1" },
            { ref: "A2", type: "inlineStr", value: "Çalışan Sayısı" },
            { ref: "B2", formula: "SUM(10,40)", value: "50" },
            { ref: "A3", type: "inlineStr", value: "Firma Telefon" },
            { ref: "B3", formula: "CONCAT(\"0200\",\"000\")" },
          ],
          relsXml: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/phish" TargetMode="External"/>
</Relationships>`,
        },
      ],
    });

    const result = await readDocument(bytes, { id: "xlsx-formula", type: "xlsx", version: 1 });
    expect(Value.Check(TextExtractionResultSchema, result.extraction)).toBe(true);
    expect(result.extraction.status).toBe("uncertain");
    expect(result.securityNotes).toContain("formula_not_executed");
    expect(result.securityNotes).toContain("external_relationships_ignored");
    expect(result.uncertainCells).toEqual([
      {
        location: { kind: "xlsx_cell", sheetName: "Basvuru", range: "B3" },
        reason: "Formül hücresinde kayıtlı son değer yok; formül çalıştırılmadı.",
      },
    ]);
    if (result.preview.kind === "xlsx") {
      expect(result.preview.sheets[0]?.rows[0]?.cells[1]?.text).toBe("ogrenci@example.test");
      expect(result.preview.sheets[0]?.rows[1]?.cells[1]).toMatchObject({
        address: "B2",
        text: "50",
        valueStatus: "formula_cached",
        formulaIgnored: true,
      });
      expect(result.preview.sheets[0]?.rows[2]?.cells[1]).toMatchObject({
        address: "B3",
        text: "",
        valueStatus: "formula_missing_value",
        formulaIgnored: true,
      });
    }
  });

  it("ignores external links, embedded objects, deleted text and field instructions in DOCX", async () => {
    const bytes = buildSyntheticDocx({
      rawDocumentXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:hyperlink r:id="rExt"><w:r><w:t>student.email=ogrenci@example.test</w:t></w:r></w:hyperlink>
      <w:del><w:r><w:delText>SILINMIS</w:delText></w:r></w:del>
      <w:r><w:instrText>HYPERLINK "https://evil.invalid"</w:instrText></w:r>
    </w:p>
    <w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p>
  </w:body>
</w:document>`,
      documentRelsXml: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://evil.invalid" TargetMode="External"/>
</Relationships>`,
      extraFiles: {
        "word/embeddings/ignored.bin": new Uint8Array([1, 2, 3]),
      },
    });

    const result = await readDocument(bytes, { id: "docx-sec", type: "docx", version: 1 });
    expect(result.securityNotes).toContain("external_relationships_ignored");
    expect(result.securityNotes).toContain("embedded_objects_ignored");
    if (result.preview.kind === "docx") {
      expect(result.preview.blocks[0]).toMatchObject({
        kind: "paragraph",
        text: "student.email=ogrenci@example.test",
      });
      // Stored strictly as structured plain text; never wrapped in HTML markup.
      expect(result.preview.blocks[1]).toMatchObject({
        kind: "paragraph",
        text: "<script>alert(1)</script>",
      });
      expect("html" in result.preview).toBe(false);
    }
  });

  it("reads embedded PDF text with normalized page regions and flags empty PDFs for OCR", async () => {
    const textPdf = buildSyntheticPdf({
      pages: [
        [
          { text: "student.email=ogrenci@example.test", x: 60, y: 700 },
          { text: "company.name=Ornek Yazilim", x: 60, y: 660 },
        ],
      ],
    });
    const textResult = await readDocument(textPdf, { id: "pdf-text", type: "pdf", version: 1 });
    expect(textResult.needsOcr).toBe(false);
    expect(Value.Check(TextExtractionResultSchema, textResult.extraction)).toBe(true);
    expect(textResult.preview.kind).toBe("pdf");
    if (textResult.preview.kind === "pdf") {
      expect(textResult.preview.hasEmbeddedText).toBe(true);
      const firstSeg = textResult.preview.pages[0]?.segments[0];
      expect(firstSeg?.text).toBe("student.email=ogrenci@example.test");
      expect(firstSeg?.location.kind).toBe("page_region");
      expect(firstSeg!.location.x).toBeGreaterThanOrEqual(0);
      expect(firstSeg!.location.x + firstSeg!.location.width).toBeLessThanOrEqual(1);
      expect(firstSeg!.location.y + firstSeg!.location.height).toBeLessThanOrEqual(1);
    }

    const scannedPdf = buildSyntheticPdf({ pages: [[]] });
    const scanResult = await readDocument(scannedPdf, { id: "pdf-scan", type: "pdf", version: 1 });
    expect(scanResult.needsOcr).toBe(true);
    expect(scanResult.preview.kind).toBe("pdf");
    if (scanResult.preview.kind === "pdf") {
      expect(scanResult.preview.hasEmbeddedText).toBe(false);
    }
  });

  it("records embedded PDF image regions without changing the safe preview", async () => {
    const result = await readDocument(buildSyntheticPdf({ pages: [[]], imageRect: [100, 200, 80, 40] }), { id: "pdf-image", type: "pdf", version: 1 });
    expect(result.pdfImageInspectionComplete).toBe(true);
    expect(result.pdfImages).toHaveLength(1);
    expect(result.pdfImages?.[0]?.location).toMatchObject({ kind: "page_region", page: 1 });
    expect(result.preview.kind).toBe("pdf");
    if (result.preview.kind === "pdf") expect(result.preview.pages[0]?.segments).toEqual([]);
  });

  it("places every part of a repeated or grouped image operator", () => {
    const viewport = { transform: [1, 0, 0, -1, 0, 100], width: 100, height: 100 };
    const positions = new Float32Array([10, 10, 50, 60]);
    const entries = [{ transform: [20, 0, 0, 20, 10, 10] }, { transform: [20, 0, 0, 20, 50, 60] }];
    const expected = [
      { x: 0.1, y: 0.7, width: 0.2, height: 0.2 },
      { x: 0.5, y: 0.2, width: 0.2, height: 0.2 },
    ];
    for (const [op, args] of [
      [OPS.paintImageXObjectRepeat, ["img", 20, 20, positions]],
      [OPS.paintImageMaskXObjectRepeat, [{}, 20, 0, 0, 20, positions]],
      [OPS.paintInlineImageXObjectGroup, [{}, entries]],
      [OPS.paintImageMaskXObjectGroup, [entries]],
    ] as const) {
      const regions = pdfImageRegions({ fnArray: [op], argsArray: [args] }, viewport, 1);
      expect(regions.map((region) => region.location)).toMatchObject(expected);
    }
  });

  it.each([
    ["an undecodable image", "/Width 10 /Height 10 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"],
    ["an image over the pixel limit", "/Width 100 /Height 100 /ColorSpace /DeviceRGB /BitsPerComponent 8"],
  ])("keeps reading text but reports incomplete image inspection for %s", async (_name, dictionary) => {
    const bytes = buildSyntheticPdf({
      pages: [[{ text: "metin", x: 10, y: 10 }]],
      imageRect: [100, 200, 80, 40],
      image: { dictionary, data: "bozuk" },
    });
    const result = await readDocument(bytes, { id: "pdf-bad-image", type: "pdf", version: 1 }, { limits: { maxImagePixels: 1_000 } });
    expect(result.pdfImageInspectionComplete).toBe(false);
    expect(result.extraction).toMatchObject({ status: "success", text: "metin" });
  });

  it("validates PNG/JPEG headers and marks images for OCR", async () => {
    const pngResult = await readDocument(buildSyntheticPng(100, 200), { id: "img-png", type: "png", version: 1 });
    expect(pngResult.needsOcr).toBe(true);
    expect(pngResult.preview).toEqual({ kind: "image", width: 100, height: 200, segments: [] });

    const jpegResult = await readDocument(buildSyntheticJpeg(320, 240), { id: "img-jpg", type: "jpeg", version: 1 });
    expect(jpegResult.needsOcr).toBe(true);
    expect(jpegResult.preview).toEqual({ kind: "image", width: 320, height: 240, segments: [] });
  });

  it("rejects legacy, macro-enabled, XXE, JavaScript PDF, corrupted, and oversized/bomb files", async () => {
    // Legacy and macro extensions
    await expect(
      readDocument(new Uint8Array([1, 2, 3]), { id: "d1", type: "docx", version: 1 }, { filename: "form.doc" }),
    ).rejects.toMatchObject({ reason: "legacy_format", error: { code: "unsupported_file" } });
    await expect(
      readDocument(new Uint8Array([1, 2, 3]), { id: "d2", type: "xlsx", version: 1 }, { filename: "form.xlsm" }),
    ).rejects.toMatchObject({ reason: "macro_detected", error: { code: "unsupported_file" } });

    // Disguised macro inside .docx (vbaProject.bin)
    const macroDocx = buildSyntheticDocx({
      paragraphs: ["merhaba"],
      extraFiles: { "word/vbaProject.bin": new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]) },
    });
    await expect(
      readDocument(macroDocx, { id: "d3", type: "docx", version: 1 }, { filename: "masum.docx" }),
    ).rejects.toMatchObject({ reason: "macro_detected", error: { code: "unsupported_file" } });

    // XXE / DOCTYPE declaration inside XML
    const xxeDocx = buildSyntheticDocx({
      rawDocumentXml: `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`,
    });
    await expect(
      readDocument(xxeDocx, { id: "d4", type: "docx", version: 1 }),
    ).rejects.toMatchObject({ reason: "xxe_detected", error: { code: "unsupported_file" } });

    // Path traversal inside ZIP
    const traversalZip = zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      "../evil.xml": strToU8("<x/>"),
    });
    await expect(
      readDocument(traversalZip, { id: "d5", type: "docx", version: 1 }),
    ).rejects.toMatchObject({ reason: "invalid_path" });

    // Entry limit exceeded
    const manyEntriesDocx = buildSyntheticDocx({
      extraFiles: {
        "a.txt": strToU8("1"),
        "b.txt": strToU8("2"),
      },
    });
    await expect(
      readDocument(manyEntriesDocx, { id: "d6", type: "docx", version: 1 }, { limits: { maxEntries: 3 } }),
    ).rejects.toMatchObject({ reason: "zip_bomb_entries", error: { code: "file_too_large" } });

    // Uncompressed size and compression ratio bomb
    const bombDocx = buildSyntheticDocx({
      paragraphs: ["A".repeat(20_000)],
    });
    await expect(
      readDocument(bombDocx, { id: "d7", type: "docx", version: 1 }, { limits: { maxUncompressedBytes: 4096 } }),
    ).rejects.toMatchObject({ reason: "zip_bomb_size", error: { code: "file_too_large" } });
    await expect(
      readDocument(bombDocx, { id: "d8", type: "docx", version: 1 }, { limits: { maxCompressionRatio: 5 } }),
    ).rejects.toMatchObject({ reason: "zip_bomb_ratio", error: { code: "file_too_large" } });

    // PDF with JavaScript action
    const jsPdf = buildSyntheticPdf({ pages: [[{ text: "Hello", x: 50, y: 700 }]], withJsAction: true });
    await expect(
      readDocument(jsPdf, { id: "d9", type: "pdf", version: 1 }),
    ).rejects.toMatchObject({ reason: "pdf_javascript_detected", error: { code: "unsupported_file" } });

    // PDF page limit
    const multiPagePdf = buildSyntheticPdf({ pages: [[{ text: "p1", x: 50, y: 700 }], [{ text: "p2", x: 50, y: 700 }]] });
    await expect(
      readDocument(multiPagePdf, { id: "d10", type: "pdf", version: 1 }, { limits: { maxPages: 1 } }),
    ).rejects.toMatchObject({ reason: "limit_exceeded", error: { code: "file_too_large" } });

    // Corrupt archives, XML, PDF, and image
    await expect(readDocument(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff]), { id: "c1", type: "docx", version: 1 }))
      .rejects.toBeInstanceOf(DocumentReadError);
    await expect(readDocument(buildSyntheticDocx({ rawDocumentXml: "<w:document><w:body></w:document>" }), { id: "c2", type: "docx", version: 1 }))
      .rejects.toMatchObject({ reason: "corrupt_xml" });
    await expect(readDocument(Buffer.from("%PDF-1.4\nbroken", "latin1"), { id: "c3", type: "pdf", version: 1 }))
      .rejects.toMatchObject({ reason: "corrupt_pdf" });
    await expect(readDocument(buildSyntheticPng(500, 500), { id: "c4", type: "png", version: 1 }, { limits: { maxImageDimension: 200 } }))
      .rejects.toMatchObject({ reason: "limit_exceeded", error: { code: "file_too_large" } });
    await expect(readDocument(new Uint8Array([0x00, 0x01, 0x02, 0x03]), { id: "c5", type: "jpeg", version: 1 }))
      .rejects.toMatchObject({ reason: "invalid_magic_bytes" });

    // Disguised macro-enabled XLSX via Content_Types and vbaProject.bin
    const macroXlsx = buildSyntheticXlsx({
      sheets: [{ name: "Sayfa1", cells: [{ ref: "A1", type: "inlineStr", value: "test" }] }],
      contentTypesOverride: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>
</Types>`,
    });
    await expect(readDocument(macroXlsx, { id: "m-xlsx", type: "xlsx", version: 1 }, { filename: "masum.xlsx" }))
      .rejects.toMatchObject({ reason: "macro_detected", error: { code: "unsupported_file" } });

    // Mismatched magic bytes (PNG bytes declared as PDF)
    await expect(readDocument(buildSyntheticPng(10, 10), { id: "mm-pdf", type: "pdf", version: 1 }))
      .rejects.toMatchObject({ reason: "invalid_magic_bytes", error: { code: "invalid_input" } });

    // Corrupt CRC inside ZIP entry
    const goodDocx = buildSyntheticDocx({ paragraphs: ["guvenli metin"] }).slice();
    const textIdx = Buffer.from(goodDocx).indexOf(Buffer.from("guvenli"));
    if (textIdx !== -1) goodDocx[textIdx] = (goodDocx[textIdx] ?? 0) ^ 0xff;
    // Flip a byte in the compressed payload (before EOCD) so CRC/deflate fails.
    const eocdPos = goodDocx.length - 22;
    goodDocx[Math.min(50, eocdPos - 1)] = (goodDocx[Math.min(50, eocdPos - 1)] ?? 0) ^ 0x55;
    await expect(readDocument(goodDocx, { id: "crc-bad", type: "docx", version: 1 }))
      .rejects.toBeInstanceOf(DocumentReadError);
  });

  it("splits table-layout PDF rows into separate label and value segments by column gap", async () => {
    const tablePdf = buildSyntheticPdf({
      pages: [
        [
          { text: "company.name", x: 40, y: 700 },
          { text: "Ornek Firma", x: 250, y: 700 },
          { text: "company.email", x: 40, y: 670 },
          { text: "firma@example.test", x: 160, y: 670 },
          { text: "company.phone", x: 320, y: 670 },
          { text: "0200 000 00 00", x: 430, y: 670 },
        ],
      ],
    });
    const result = await readDocument(tablePdf, { id: "pdf-table", type: "pdf", version: 1 });
    expect(result.preview.kind).toBe("pdf");
    if (result.preview.kind === "pdf") {
      const segments = result.preview.pages[0]?.segments ?? [];
      expect(segments.map((segment) => segment.text)).toEqual([
        "company.name",
        "Ornek Firma",
        "company.email",
        "firma@example.test",
        "company.phone",
        "0200 000 00 00",
      ]);
      expect(segments[1]?.location.x).toBeCloseTo(250 / 600, 4);
      expect(segments[3]?.location.x).toBeCloseTo(160 / 600, 4);
      expect(segments[5]?.location.x).toBeCloseTo(430 / 600, 4);
    }
  });

  it("reads DOCX header tables with document location, marks PAGE/NUMPAGES computed, and enforces limits and security", async () => {
    const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:tbl>
    <w:tr>
      <w:tc><w:p><w:r><w:t>Doküman No</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>KDYS.FR.0296</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p><w:r><w:t>Sayfa No</w:t></w:r></w:p></w:tc>
      <w:tc><w:p>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>1</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
        <w:r><w:t>/</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="begin"/></w:r>
        <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:t>3</w:t></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
      </w:p></w:tc>
    </w:tr>
  </w:tbl>
</w:hdr>`;
    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>EK-1</w:t></w:r></w:p>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.test" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Bağlantı</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>
  </w:body>
</w:document>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>`;
    const headerRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://evil.invalid" TargetMode="External"/>
</Relationships>`;

    const docxWithHeader = buildSyntheticDocx({
      rawDocumentXml: docXml,
      documentRelsXml: relsXml,
      extraFiles: {
        "word/header1.xml": strToU8(headerXml),
        "word/_rels/header1.xml.rels": strToU8(headerRelsXml),
      },
    });
    const res = await readDocument(docxWithHeader, { id: "docx-hdr", type: "docx", version: 1 });
    expect(res.securityNotes).toContain("external_relationships_ignored");
    expect(res.preview.kind).toBe("docx");
    if (res.preview.kind === "docx") {
      // Body paragraph indices must remain 0-based and unshifted by header blocks.
      expect(res.preview.blocks[0]).toMatchObject({ kind: "paragraph", paragraphIndex: 0, text: "EK-1" });
      expect(res.preview.blocks[1]).toMatchObject({ kind: "paragraph", paragraphIndex: 1, text: "Bağlantı" });
      expect(res.preview.blocks[1]?.kind === "paragraph" && res.preview.blocks[1].hasComputedValue).toBeFalsy();
      expect(res.preview.headers).toHaveLength(1);
      const hdrTable = res.preview.headers?.[0];
      expect(hdrTable?.kind).toBe("table");
      if (hdrTable?.kind === "table") {
        expect(hdrTable.rows[0]?.cells[1]).toMatchObject({ text: "KDYS.FR.0296", location: { kind: "document" } });
        expect(hdrTable.rows[0]?.cells[1]?.hasComputedValue).toBeFalsy();
        expect(hdrTable.rows[1]?.cells[1]).toMatchObject({ text: "1/3", location: { kind: "document" }, hasComputedValue: true });
      }
    }

    // Header tables/cells count toward document limits.
    await expect(
      readDocument(docxWithHeader, { id: "docx-hdr-limit", type: "docx", version: 1 }, { limits: { maxTableCells: 2 } }),
    ).rejects.toMatchObject({ reason: "limit_exceeded" });

    // XXE inside header XML is rejected.
    const xxeHeaderDocx = buildSyntheticDocx({
      rawDocumentXml: docXml,
      documentRelsXml: relsXml,
      extraFiles: {
        "word/header1.xml": strToU8(`<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`),
      },
    });
    await expect(readDocument(xxeHeaderDocx, { id: "docx-hdr-xxe", type: "docx", version: 1 }))
      .rejects.toMatchObject({ reason: "xxe_detected" });

    // Path traversal header target is rejected.
    const traversalHeaderDocx = buildSyntheticDocx({
      rawDocumentXml: docXml,
      documentRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="../../etc/passwd"/>
</Relationships>`,
    });
    await expect(readDocument(traversalHeaderDocx, { id: "docx-hdr-trav", type: "docx", version: 1 }))
      .rejects.toMatchObject({ reason: "invalid_path" });
  });

  it("splits tight label/value column gaps when font height changes while keeping same-font words merged", async () => {
    const pdf = buildSyntheticPdf({
      pages: [
        [
          // Same font (10pt) with ~8pt justified gap should stay one segment
          { text: "E-Posta", x: 280, y: 500, fontSize: 10 },
          { text: "Adresi", x: 324, y: 500, fontSize: 10 },
          // Font change (10pt -> 12pt) with ~11pt cell gap should split into a separate segment
          { text: "deneme@example.com", x: 363, y: 500, fontSize: 12 },
        ],
      ],
    });
    const res = await readDocument(pdf, { id: "pdf-font-gap", type: "pdf", version: 1 });
    expect(res.preview.kind).toBe("pdf");
    if (res.preview.kind === "pdf") {
      const texts = res.preview.pages[0]?.segments.map((s) => s.text);
      expect(texts).toEqual(["E-Posta Adresi", "deneme@example.com"]);
    }
  });
});
