import { strToU8, zipSync } from "fflate";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface SynthDocxTable {
  readonly rows: readonly (readonly string[])[];
}

export interface SynthDocxOptions {
  readonly paragraphs?: readonly string[];
  readonly tables?: readonly SynthDocxTable[];
  readonly extraFiles?: Record<string, Uint8Array>;
  readonly contentTypesOverride?: string;
  readonly documentRelsXml?: string;
  readonly rawDocumentXml?: string;
}

export function buildSyntheticDocx(options: SynthDocxOptions = {}): Uint8Array {
  const paragraphsXml = (options.paragraphs ?? [])
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`)
    .join("");
  const tablesXml = (options.tables ?? [])
    .map((table) => {
      const rowsXml = table.rows
        .map((row) => {
          const cellsXml = row
            .map((text) => `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:tc>`)
            .join("");
          return `<w:tr>${cellsXml}</w:tr>`;
        })
        .join("");
      return `<w:tbl>${rowsXml}</w:tbl>`;
    })
    .join("");

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      options.contentTypesOverride ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    ),
    "word/document.xml": strToU8(
      options.rawDocumentXml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphsXml}${tablesXml}<w:sectPr/></w:body></w:document>`,
    ),
    ...(options.documentRelsXml !== undefined
      ? { "word/_rels/document.xml.rels": strToU8(options.documentRelsXml) }
      : {}),
    ...options.extraFiles,
  };
  return zipSync(files, { level: 6 });
}

export interface SynthXlsxCell {
  readonly ref: string;
  readonly type?: "inlineStr" | "s" | "n" | "b" | "str" | "e";
  readonly value?: string;
  readonly formula?: string;
}

export interface SynthXlsxSheet {
  readonly name: string;
  readonly cells: readonly SynthXlsxCell[];
  readonly relsXml?: string;
}

export interface SynthXlsxOptions {
  readonly sheets: readonly SynthXlsxSheet[];
  readonly sharedStrings?: readonly string[];
  readonly extraFiles?: Record<string, Uint8Array>;
  readonly contentTypesOverride?: string;
}

export function buildSyntheticXlsx(options: SynthXlsxOptions): Uint8Array {
  const sheetsMeta = options.sheets
    .map((sheet, idx) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join("");
  const wbRels = options.sheets
    .map((_sheet, idx) => `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
    .join("");
  const overrides = options.sheets
    .map((_sheet, idx) => `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      options.contentTypesOverride ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${overrides}
</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetsMeta}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels}</Relationships>`,
    ),
  };

  if (options.sharedStrings !== undefined) {
    const siXml = options.sharedStrings.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join("");
    files["xl/sharedStrings.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${siXml}</sst>`,
    );
  }

  options.sheets.forEach((sheet, idx) => {
    const byRow = new Map<number, SynthXlsxCell[]>();
    for (const cell of sheet.cells) {
      const rowMatch = /([1-9][0-9]*)$/.exec(cell.ref);
      const rowNum = Number(rowMatch?.[1] ?? "1");
      const list = byRow.get(rowNum) ?? [];
      list.push(cell);
      byRow.set(rowNum, list);
    }
    const sortedRows = [...byRow.entries()].sort((a, b) => a[0] - b[0]);
    const rowsXml = sortedRows
      .map(([rowNum, cells]) => {
        const cellsXml = cells
          .map((cell) => {
            const typeAttr = cell.type ? ` t="${cell.type}"` : "";
            const formulaXml = cell.formula !== undefined ? `<f>${escapeXml(cell.formula)}</f>` : "";
            let valueXml = "";
            if (cell.type === "inlineStr" && cell.value !== undefined) {
              valueXml = `<is><t>${escapeXml(cell.value)}</t></is>`;
            } else if (cell.value !== undefined) {
              valueXml = `<v>${escapeXml(cell.value)}</v>`;
            }
            return `<c r="${cell.ref}"${typeAttr}>${formulaXml}${valueXml}</c>`;
          })
          .join("");
        return `<row r="${rowNum}">${cellsXml}</row>`;
      })
      .join("");
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    );
    if (sheet.relsXml !== undefined) {
      files[`xl/worksheets/_rels/sheet${idx + 1}.xml.rels`] = strToU8(sheet.relsXml);
    }
  });

  if (options.extraFiles !== undefined) {
    Object.assign(files, options.extraFiles);
  }
  return zipSync(files, { level: 6 });
}

function pdfStringLiteral(text: string): string {
  return `(${text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
}

export interface SynthPdfOptions {
  readonly pages: readonly (readonly { readonly text: string; readonly x: number; readonly y: number; readonly fontSize?: number }[])[];
  /** Image drawn on every page as [x, y, width, height] in upright bottom-left page coordinates. */
  readonly imageRect?: readonly [number, number, number, number];
  /** Extra content operators; may draw the image (/Im1) or the form XObject (/Fm1). */
  readonly imageContent?: string;
  /** Replaces the dictionary entries and data of the 1x1 image, e.g. to make it undecodable or huge. */
  readonly image?: { readonly dictionary: string; readonly data: string };
  /** Declares /Fm1, a form XObject that fills its unit square with the image. */
  readonly formMatrix?: readonly [number, number, number, number, number, number];
  /** Stamp annotation whose appearance is the image. */
  readonly stampRect?: readonly [number, number, number, number];
  /** Sets /Rotate 90 and rotates the content so the page still reads upright. */
  readonly rotated?: boolean;
  readonly withJsAction?: boolean;
}

export function buildSyntheticPdf(options: SynthPdfOptions): Uint8Array {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const addObject = (body: string): number => objects.push(body);
  const stream = (dictionary: string, data: string): string =>
    `<< ${dictionary} /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}\nendstream`;

  // WinAnsi lacks some Turkish letters: give them spare byte codes and describe them with a ToUnicode map.
  const extraChars = [...new Set(options.pages.flat().flatMap((line) => [...line.text]).filter((char) => char.charCodeAt(0) > 0xff))];
  const encode = (text: string): string =>
    [...text].map((char) => (extraChars.includes(char) ? String.fromCharCode(0x80 + extraChars.indexOf(char)) : char)).join("");

  // Object 1: Catalog, Object 2: Pages, Object 3: Font
  addObject("");
  addObject("");
  addObject("");
  let toUnicode = "";
  if (extraChars.length > 0) {
    const mappings = extraChars
      .map((char, index) => `<${(0x80 + index).toString(16)}> <${char.charCodeAt(0).toString(16).padStart(4, "0")}>`)
      .join("\n");
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <00> <ff> endcodespacerange ${extraChars.length} beginbfchar\n${mappings}\nendbfchar endcmap end end`;
    toUnicode = ` /ToUnicode ${addObject(stream("", cmap))} 0 R`;
  }
  objects[2] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding${toUnicode} >>`;

  const image = options.image ?? {
    dictionary: "/Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8",
    data: String.fromCharCode(255, 0, 0),
  };
  const imageNum = addObject(stream(`/Type /XObject /Subtype /Image ${image.dictionary}`, image.data));
  const formNum = addObject(stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Matrix [${(options.formMatrix ?? [1, 0, 0, 1, 0, 0]).join(" ")}] /Resources << /XObject << /Im1 ${imageNum} 0 R >> >>`,
    "q /Im1 Do Q",
  ));
  const appearanceNum = addObject(stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Resources << /XObject << /Im1 ${imageNum} 0 R >> >>`,
    "q /Im1 Do Q",
  ));
  const annotations = options.stampRect === undefined
    ? ""
    : ` /Annots [${addObject(`<< /Type /Annot /Subtype /Stamp /Rect [${options.stampRect.join(" ")}] /AP << /N ${appearanceNum} 0 R >> >>`)} 0 R]`;

  for (const pageLines of options.pages) {
    const rect = options.imageRect;
    const imageOps = rect === undefined ? "" : `q ${rect[2]} 0 0 ${rect[3]} ${rect[0]} ${rect[1]} cm /Im1 Do Q`;
    const body = [
      ...pageLines.map((line) => `BT /F1 ${line.fontSize ?? 12} Tf ${line.x} ${line.y} Td ${pdfStringLiteral(encode(line.text))} Tj ET`),
      imageOps,
      options.imageContent ?? "",
    ].filter(Boolean).join("\n");
    const ops = options.rotated === true ? `q 0 1 -1 0 800 0 cm\n${body}\nQ` : body;
    const streamNum = addObject(stream("", ops));
    const box = options.rotated === true ? "[0 0 800 600] /Rotate 90" : "[0 0 600 800]";
    pageObjNums.push(addObject(
      `<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 ${imageNum} 0 R /Fm1 ${formNum} 0 R >> >> /Contents ${streamNum} 0 R${annotations} >>`,
    ));
  }

  let catalogExtras = "";
  if (options.withJsAction === true) {
    const jsObjNum = addObject(`<< /S /JavaScript /JS (app.alert('xss');) >>`);
    catalogExtras = ` /OpenAction ${jsObjNum} 0 R /Names << /JavaScript << /Names [(init) ${jsObjNum} 0 R] >> >>`;
  }

  objects[0] = `<< /Type /Catalog /Pages 2 0 R${catalogExtras} >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

export function buildSyntheticPng(width = 16, height = 16): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8; // bit depth
  bytes[25] = 2; // RGB
  return bytes;
}

export function buildSyntheticJpeg(width = 32, height = 24): Uint8Array {
  const bytes = new Uint8Array(23);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00], 0);
  // SOF0 segment: length=11 (2 bytes len + 1 precision + 2 height + 2 width + 1 components + 3 component bytes)
  bytes.set([0xff, 0xc0, 0x00, 0x0b, 0x08], 8);
  const view = new DataView(bytes.buffer);
  view.setUint16(13, height, false);
  view.setUint16(15, width, false);
  bytes.set([0x01, 0x01, 0x11, 0x00, 0xff, 0xd9], 17);
  return bytes;
}
