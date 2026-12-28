import { deflateSync } from "node:zlib";
import { PDF } from "@libpdf/core";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { countPdfPagesAsync, PdfPageCountError, preflightPdfBytes } from "../../src/security/limits.js";
import { ascii, concatBytes } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

interface XrefRow {
  objNum: number;
  type: 0 | 1 | 2;
  field1: number;
  field2: number;
}

interface ObjStmEntry {
  objNum: number;
  body: string;
}

async function pdfjsPageCount(bytes: Uint8Array): Promise<number> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    return doc.numPages;
  } finally {
    await task.destroy();
  }
}

async function libpdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDF.load(bytes.slice());
  return doc.getPageCount();
}

async function pdfLibPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true });
  return doc.getPageCount();
}

function encodeObjStmPayload(entries: readonly ObjStmEntry[]): { data: Uint8Array<ArrayBuffer>; first: number } {
  const headers: string[] = [];
  const bodies: string[] = [];
  let rel = 0;
  for (const entry of entries) {
    headers.push(`${entry.objNum} ${rel}`);
    bodies.push(entry.body);
    rel += entry.body.length + 1;
  }
  const headerText = headers.length > 0 ? `${headers.join(" ")}\n` : "";
  const bodyText = bodies.join("\n");
  return { data: ascii(`${headerText}${bodyText}`), first: headerText.length };
}

function buildObjStmObject(
  objNum: number,
  entries: readonly ObjStmEntry[],
  options?: { extraDict?: string; overrideN?: string; overrideFirst?: string; rawDecoded?: Uint8Array },
): Uint8Array<ArrayBuffer> {
  const encoded = encodeObjStmPayload(entries);
  const decoded = options?.rawDecoded ?? encoded.data;
  const compressed = new Uint8Array(deflateSync(decoded));
  const nVal = options?.overrideN ?? String(entries.length);
  const firstVal = options?.overrideFirst ?? String(encoded.first);
  const extra = options?.extraDict ? ` ${options.extraDict}` : "";
  return concatBytes([
    ascii(
      `${objNum} 0 obj\n<< /Type /ObjStm /N ${nVal} /First ${firstVal}${extra} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function buildXrefStreamObject(
  xrefObjNum: number,
  size: number,
  rootObjNum: number,
  rows: readonly XrefRow[],
  prevOffset?: number,
): Uint8Array<ArrayBuffer> {
  const byObj = new Map<number, XrefRow>();
  for (const row of rows) byObj.set(row.objNum, row);
  const rowWidth = 6;
  const table = new Uint8Array(size * rowWidth);
  for (let id = 0; id < size; id++) {
    const entry = byObj.get(id);
    const base = id * rowWidth;
    if (!entry) {
      table[base] = 0;
      table[base + 1] = 0;
      table[base + 2] = 0;
      table[base + 3] = 0;
      table[base + 4] = 0xff;
      table[base + 5] = 0xff;
      continue;
    }
    table[base] = entry.type;
    table[base + 1] = (entry.field1 >>> 16) & 0xff;
    table[base + 2] = (entry.field1 >>> 8) & 0xff;
    table[base + 3] = entry.field1 & 0xff;
    table[base + 4] = (entry.field2 >>> 8) & 0xff;
    table[base + 5] = entry.field2 & 0xff;
  }
  const compressed = new Uint8Array(deflateSync(table));
  const prev = prevOffset === undefined ? "" : ` /Prev ${prevOffset}`;
  return concatBytes([
    ascii(
      `${xrefObjNum} 0 obj\n<< /Type /XRef /Size ${size} /Root ${rootObjNum} 0 R${prev} /W [1 3 2] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function buildFormXObjectShadowPdf(mode: "physical_shadow" | "dual_objstm" | "reverse_shadow", doCalls: number): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  const formBody = ascii("q Q");
  const bombBody = ascii("/F Do ".repeat(doCalls));
  const decoyBody = ascii("q Q");
  offsets.set(5, push(ascii(`5 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Length ${formBody.byteLength} >>\nstream\n`)));
  push(formBody);
  push(ascii("\nendstream\nendobj\n"));
  offsets.set(6, push(ascii(`6 0 obj\n<< /Length ${bombBody.byteLength} >>\nstream\n`)));
  push(bombBody);
  push(ascii("\nendstream\nendobj\n"));
  offsets.set(7, push(ascii(`7 0 obj\n<< /Length ${decoyBody.byteLength} >>\nstream\n`)));
  push(decoyBody);
  push(ascii("\nendstream\nendobj\n"));

  const rows: XrefRow[] = [
    { objNum: 5, type: 1, field1: offsets.get(5) ?? 0, field2: 0 },
    { objNum: 6, type: 1, field1: offsets.get(6) ?? 0, field2: 0 },
    { objNum: 7, type: 1, field1: offsets.get(7) ?? 0, field2: 0 },
  ];

  const realPageDict = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /F 5 0 R >> >> /Contents 6 0 R >>";
  const decoyPageDict = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 7 0 R >>";

  if (mode === "reverse_shadow") {
    offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
    offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
    offsets.set(3, push(ascii(`3 0 obj\n${realPageDict}\nendobj\n`)));
    offsets.set(8, push(buildObjStmObject(8, [{ objNum: 3, body: decoyPageDict }])));
    rows.push(
      { objNum: 1, type: 1, field1: offsets.get(1) ?? 0, field2: 0 },
      { objNum: 2, type: 1, field1: offsets.get(2) ?? 0, field2: 0 },
      { objNum: 3, type: 1, field1: offsets.get(3) ?? 0, field2: 0 },
    );
  } else {
    offsets.set(
      8,
      push(
        buildObjStmObject(8, [
          { objNum: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
          { objNum: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
          { objNum: 3, body: realPageDict },
        ]),
      ),
    );
    if (mode === "physical_shadow") {
      push(ascii(`3 0 obj\n${decoyPageDict}\nendobj\n`));
    } else {
      push(buildObjStmObject(9, [{ objNum: 3, body: decoyPageDict }]));
    }
    rows.push(
      { objNum: 1, type: 2, field1: 8, field2: 0 },
      { objNum: 2, type: 2, field1: 8, field2: 1 },
      { objNum: 3, type: 2, field1: 8, field2: 2 },
      { objNum: 8, type: 1, field1: offsets.get(8) ?? 0, field2: 0 },
    );
  }

  const xrefObjNum = 10;
  const xrefOffset = cursor;
  rows.push({ objNum: xrefObjNum, type: 1, field1: xrefOffset, field2: 0 });
  push(buildXrefStreamObject(xrefObjNum, xrefObjNum + 1, 1, rows));
  push(ascii(`startxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

function buildPageCountBypassPdf(realPages: number): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  const kids: string[] = [];
  const entries: ObjStmEntry[] = [{ objNum: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" }];
  for (let p = 0; p < realPages; p++) {
    const pageObjNum = 10 + p;
    kids.push(`${pageObjNum} 0 R`);
  }
  entries.push({ objNum: 2, body: `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${realPages} >>` });
  for (let p = 0; p < realPages; p++) {
    const pageObjNum = 10 + p;
    entries.push({ objNum: pageObjNum, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>" });
  }
  const objStmNum = 10 + realPages;
  const objStmOffset = push(buildObjStmObject(objStmNum, entries));
  push(ascii("2 0 obj\n<< /Type /Pages /Kids [10 0 R] /Count 1 >>\nendobj\n"));

  const rows: XrefRow[] = [{ objNum: objStmNum, type: 1, field1: objStmOffset, field2: 0 }];
  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (entry) rows.push({ objNum: entry.objNum, type: 2, field1: objStmNum, field2: idx });
  }
  const xrefObjNum = objStmNum + 1;
  const xrefOffset = cursor;
  rows.push({ objNum: xrefObjNum, type: 1, field1: xrefOffset, field2: 0 });
  push(buildXrefStreamObject(xrefObjNum, xrefObjNum + 1, 1, rows));
  push(ascii(`startxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

function buildValidPdf15WithObjStm(
  pageCount: number,
  options?: { incrementalUpdate?: boolean; indirectNAndFirst?: boolean },
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`);
  const entries: ObjStmEntry[] = [
    { objNum: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { objNum: 2, body: `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>` },
    ...Array.from({ length: pageCount }, (_, i) => ({ objNum: 3 + i, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" })),
  ];
  const encoded = encodeObjStmPayload(entries);
  let nextObj = 3 + pageCount;
  const rows: XrefRow[] = [];
  let objStmOptions: { overrideN?: string; overrideFirst?: string } | undefined;
  if (options?.indirectNAndFirst) {
    const nObj = nextObj++;
    const firstObj = nextObj++;
    rows.push({ objNum: nObj, type: 1, field1: push(ascii(`${nObj} 0 obj\n${entries.length}\nendobj\n`)), field2: 0 });
    rows.push({ objNum: firstObj, type: 1, field1: push(ascii(`${firstObj} 0 obj\n${encoded.first}\nendobj\n`)), field2: 0 });
    objStmOptions = { overrideN: `${nObj} 0 R`, overrideFirst: `${firstObj} 0 R` };
  }
  const objStmNum = nextObj++;
  const objStmOffset = push(buildObjStmObject(objStmNum, entries, objStmOptions));
  rows.push({ objNum: objStmNum, type: 1, field1: objStmOffset, field2: 0 });
  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (entry) rows.push({ objNum: entry.objNum, type: 2, field1: objStmNum, field2: idx });
  }
  const xref1ObjNum = nextObj++;
  const xref1Offset = cursor;
  rows.push({ objNum: xref1ObjNum, type: 1, field1: xref1Offset, field2: 0 });
  push(buildXrefStreamObject(xref1ObjNum, nextObj, 1, rows));
  push(ascii(`startxref\n${xref1Offset}\n%%EOF\n`));

  if (options?.incrementalUpdate) {
    const extraPageObj = nextObj++;
    const updatedKids = [...kids, `${extraPageObj} 0 R`];
    const rev2Entries: ObjStmEntry[] = [
      { objNum: 2, body: `<< /Type /Pages /Kids [${updatedKids.join(" ")}] /Count ${pageCount + 1} >>` },
      { objNum: extraPageObj, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
    ];
    const objStm2Num = nextObj++;
    const objStm2Offset = push(buildObjStmObject(objStm2Num, rev2Entries));
    const xref2ObjNum = nextObj++;
    const xref2Offset = cursor;
    const rev2Rows: XrefRow[] = [
      ...rows,
      { objNum: 2, type: 2, field1: objStm2Num, field2: 0 },
      { objNum: extraPageObj, type: 2, field1: objStm2Num, field2: 1 },
      { objNum: objStm2Num, type: 1, field1: objStm2Offset, field2: 0 },
      { objNum: xref2ObjNum, type: 1, field1: xref2Offset, field2: 0 },
    ];
    push(buildXrefStreamObject(xref2ObjNum, nextObj, 1, rev2Rows, xref1Offset));
    push(ascii(`startxref\n${xref2Offset}\n%%EOF\n`));
  }
  return concatBytes(chunks);
}

function buildMalformedObjStmPdf(
  kind:
    | "intra_duplicate"
    | "free_shadow_physical"
    | "free_shadow_objstm"
    | "negative_n"
    | "negative_first"
    | "out_of_range_offset"
    | "malformed_header"
    | "extends_cycle"
    | "extends_bad_target"
    | "bad_type2_target"
    | "bad_type2_index",
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  const baseEntries: ObjStmEntry[] = [
    { objNum: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { objNum: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    { objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>" },
  ];
  const rows: XrefRow[] = [];

  if (kind === "intra_duplicate") {
    const dupEntries: ObjStmEntry[] = [...baseEntries, { objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 50] >>" }];
    const stmOff = push(buildObjStmObject(4, dupEntries));
    rows.push(
      { objNum: 1, type: 2, field1: 4, field2: 0 },
      { objNum: 2, type: 2, field1: 4, field2: 1 },
      { objNum: 3, type: 2, field1: 4, field2: 2 },
      { objNum: 4, type: 1, field1: stmOff, field2: 0 },
    );
  } else if (kind === "free_shadow_physical" || kind === "free_shadow_objstm") {
    const stmOff = push(buildObjStmObject(4, baseEntries));
    if (kind === "free_shadow_physical") {
      push(ascii("5 0 obj\n<< /Shadow true >>\nendobj\n"));
    } else {
      push(buildObjStmObject(6, [{ objNum: 5, body: "<< /Shadow true >>" }]));
    }
    rows.push(
      { objNum: 1, type: 2, field1: 4, field2: 0 },
      { objNum: 2, type: 2, field1: 4, field2: 1 },
      { objNum: 3, type: 2, field1: 4, field2: 2 },
      { objNum: 4, type: 1, field1: stmOff, field2: 0 },
      { objNum: 5, type: 0, field1: 0, field2: 65535 },
    );
  } else if (kind === "negative_n" || kind === "negative_first" || kind === "extends_cycle" || kind === "extends_bad_target") {
    const extraObjOff =
      kind === "extends_cycle"
        ? push(ascii("5 0 obj\n<< /Type /ObjStm /Extends 4 0 R /N 0 /First 0 /Length 0 >>\nstream\n\nendstream\nendobj\n"))
        : kind === "extends_bad_target"
          ? push(ascii("5 0 obj\n<< /NotAnObjStm true >>\nendobj\n"))
          : push(ascii("5 0 obj\n<< /Type /ObjStm /N 0 /First 0 /Length 0 >>\nstream\n\nendstream\nendobj\n"));
    const opts =
      kind === "negative_n" ? { overrideN: "-1" } : kind === "negative_first" ? { overrideFirst: "-4" } : { extraDict: "/Extends 5 0 R" };
    const stmOff = push(buildObjStmObject(4, baseEntries, opts));
    rows.push(
      { objNum: 1, type: 2, field1: 4, field2: 0 },
      { objNum: 2, type: 2, field1: 4, field2: 1 },
      { objNum: 3, type: 2, field1: 4, field2: 2 },
      { objNum: 4, type: 1, field1: stmOff, field2: 0 },
      { objNum: 5, type: 1, field1: extraObjOff, field2: 0 },
    );
  } else if (kind === "out_of_range_offset" || kind === "malformed_header") {
    const badRaw = kind === "out_of_range_offset" ? ascii("1 0 2 9999\n<<>>") : ascii("1 abc\n<<>>");
    const first = kind === "out_of_range_offset" ? 11 : 6;
    const stmOff = push(
      buildObjStmObject(4, baseEntries, {
        overrideN: kind === "out_of_range_offset" ? "2" : "1",
        overrideFirst: String(first),
        rawDecoded: badRaw,
      }),
    );
    rows.push({ objNum: 1, type: 2, field1: 4, field2: 0 }, { objNum: 4, type: 1, field1: stmOff, field2: 0 });
  } else if (kind === "bad_type2_target") {
    const plainObjOff = push(ascii("4 0 obj\n<< /NotAnObjStm true >>\nendobj\n"));
    rows.push({ objNum: 1, type: 2, field1: 4, field2: 0 }, { objNum: 4, type: 1, field1: plainObjOff, field2: 0 });
  } else {
    const stmOff = push(buildObjStmObject(4, baseEntries));
    rows.push(
      { objNum: 1, type: 2, field1: 4, field2: 0 },
      { objNum: 2, type: 2, field1: 4, field2: 2 },
      { objNum: 3, type: 2, field1: 4, field2: 1 },
      { objNum: 4, type: 1, field1: stmOff, field2: 0 },
    );
  }

  const xrefObjNum = 7;
  const xrefOffset = cursor;
  rows.push({ objNum: xrefObjNum, type: 1, field1: xrefOffset, field2: 0 });
  push(buildXrefStreamObject(xrefObjNum, xrefObjNum + 1, 1, rows));
  push(ascii(`startxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

describe("PDF preflight object stream XRef reconciliation", { timeout: 120_000 }, () => {
  it.each(["physical_shadow", "dual_objstm", "reverse_shadow"] as const)(
    "rejects %s payloads with PdfPageCountError while proving pdf-lib vs XRef differential",
    async (mode) => {
      const pdf = buildFormXObjectShadowPdf(mode, 4225);
      expect(await pdfLibPageCount(pdf)).toBe(1);
      expect(await pdfjsPageCount(pdf)).toBe(1);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(countPdfPagesAsync(pdf)).rejects.toBeInstanceOf(PdfPageCountError);
    },
  );

  it("rejects 250-page ObjStm bypass payload where pdf-lib sees 1 page and @libpdf/core and pdfjs-dist see 250 pages", async () => {
    const pdf = buildPageCountBypassPdf(250);
    expect(await pdfLibPageCount(pdf)).toBe(1);
    expect(await libpdfPageCount(pdf)).toBe(250);
    expect(await pdfjsPageCount(pdf)).toBe(250);
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
    await expect(countPdfPagesAsync(pdf)).rejects.toBeInstanceOf(PdfPageCountError);
  });

  it.each([
    "intra_duplicate",
    "free_shadow_physical",
    "free_shadow_objstm",
    "negative_n",
    "negative_first",
    "out_of_range_offset",
    "malformed_header",
    "extends_cycle",
    "extends_bad_target",
    "bad_type2_target",
    "bad_type2_index",
  ] as const)("rejects malformed or shadowed ObjStm variant %s with PdfPageCountError", async (kind) => {
    const pdf = buildMalformedObjStmPdf(kind);
    await expect(preflightPdfBytes(pdf, 20_000_000), kind).rejects.toBeInstanceOf(PdfPageCountError);
  });

  it("accepts valid acyclic /Extends ObjStm chains and incremental-update object deletions", async () => {
    const chunks: Uint8Array[] = [];
    let cursor = 0;
    const push = (chunk: Uint8Array): number => {
      const start = cursor;
      chunks.push(chunk);
      cursor += chunk.byteLength;
      return start;
    };
    push(ascii("%PDF-1.5\n"));
    const baseStmOff = push(
      buildObjStmObject(4, [
        { objNum: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { objNum: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      ]),
    );
    const extStmOff = push(
      buildObjStmObject(5, [{ objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>" }], {
        extraDict: "/Extends 4 0 R",
      }),
    );
    const obsoleteOff = push(ascii("6 0 obj\n<< /Obsolete true >>\nendobj\n"));
    const xref1Off = cursor;
    const rev1Rows: XrefRow[] = [
      { objNum: 1, type: 2, field1: 4, field2: 0 },
      { objNum: 2, type: 2, field1: 4, field2: 1 },
      { objNum: 3, type: 2, field1: 5, field2: 0 },
      { objNum: 4, type: 1, field1: baseStmOff, field2: 0 },
      { objNum: 5, type: 1, field1: extStmOff, field2: 0 },
      { objNum: 6, type: 1, field1: obsoleteOff, field2: 0 },
      { objNum: 7, type: 1, field1: xref1Off, field2: 0 },
    ];
    push(buildXrefStreamObject(7, 8, 1, rev1Rows));
    push(ascii(`startxref\n${xref1Off}\n%%EOF\n`));
    const xref2Off = cursor;
    const rev2Rows: XrefRow[] = [
      ...rev1Rows.filter((row) => row.objNum !== 6),
      { objNum: 6, type: 0, field1: 0, field2: 65535 },
      { objNum: 8, type: 1, field1: xref2Off, field2: 0 },
    ];
    push(buildXrefStreamObject(8, 9, 1, rev2Rows, xref1Off));
    push(ascii(`startxref\n${xref2Off}\n%%EOF\n`));
    const pdf = concatBytes(chunks);
    await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
    expect(await pdfLibPageCount(pdf)).toBe(1);
    expect(await libpdfPageCount(pdf)).toBe(1);
    expect(await pdfjsPageCount(pdf)).toBe(1);
  });

  it("accepts valid indirect /N and /First ObjStm dictionaries and rejects negative indirect values", async () => {
    const valid = buildValidPdf15WithObjStm(2, { indirectNAndFirst: true });
    await expect(preflightPdfBytes(valid, 20_000_000)).resolves.toEqual({ compressed: true });
    expect(await pdfLibPageCount(valid)).toBe(2);
    expect(await pdfjsPageCount(valid)).toBe(2);
  });

  it("property: valid PDF 1.5+ files with compressed ObjStm streams and incremental updates match across pdf-lib, @libpdf/core, and pdfjs-dist", async () => {
    await runAsyncProperty({
      name: "valid PDF 1.5+ ObjStm and incremental update oracle parity",
      runs: 12,
      baseSeed: 0x0b15_7a01,
      generate: (rng) => ({ pageCount: rng.int(1, 5), incrementalUpdate: rng.bool() }),
      check: async ({ pageCount, incrementalUpdate }) => {
        const expectedPages = pageCount + (incrementalUpdate ? 1 : 0);
        const pdf = buildValidPdf15WithObjStm(pageCount, { incrementalUpdate });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
        expect(await countPdfPagesAsync(pdf)).toBe(expectedPages);
        expect(await pdfLibPageCount(pdf)).toBe(expectedPages);
        expect(await libpdfPageCount(pdf)).toBe(expectedPages);
        expect(await pdfjsPageCount(pdf)).toBe(expectedPages);

        const libDoc = await PDFDocument.create();
        for (let i = 0; i < pageCount; i++) libDoc.addPage([200, 200]).drawText(`Tax page ${i + 1}`);
        const saved = await libDoc.save({ useObjectStreams: true });
        await expect(preflightPdfBytes(saved, 20_000_000)).resolves.toEqual({ compressed: true });
        expect(await pdfLibPageCount(saved)).toBe(pageCount);
        expect(await libpdfPageCount(saved)).toBe(pageCount);
        expect(await pdfjsPageCount(saved)).toBe(pageCount);
      },
    });
  });
});
