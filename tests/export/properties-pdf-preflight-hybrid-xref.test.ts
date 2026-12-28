import { deflateSync } from "node:zlib";
import { PDF } from "@libpdf/core";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { PdfPageCountError, preflightPdfBytes } from "../../src/security/limits.js";
import { preflightEncryptedPdfStructure } from "../../src/security/pdf-preflight.js";
import { validateXrefStreamOffsets } from "../../src/security/pdf-preflight-xref.js";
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

function padOffset(offset: number): string {
  return String(offset).padStart(10, "0");
}

async function libpdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDF.load(bytes.slice());
  return doc.getPageCount();
}

async function pdfLibPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true });
  return doc.getPageCount();
}

function buildObjStm(objNum: number, entries: readonly ObjStmEntry[]): Uint8Array<ArrayBuffer> {
  const headers: string[] = [];
  const bodies: string[] = [];
  let rel = 0;
  for (const entry of entries) {
    headers.push(`${entry.objNum} ${rel}`);
    bodies.push(entry.body);
    rel += entry.body.length + 1;
  }
  const headerText = headers.length > 0 ? `${headers.join(" ")}\n` : "";
  const decoded = ascii(`${headerText}${bodies.join("\n")}`);
  const compressed = new Uint8Array(deflateSync(decoded));
  return concatBytes([
    ascii(
      `${objNum} 0 obj\n<< /Type /ObjStm /N ${entries.length} /First ${headerText.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function encodeXrefRows(rows: readonly XrefRow[]): Uint8Array<ArrayBuffer> {
  const rowWidth = 6;
  const table = new Uint8Array(rows.length * rowWidth);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const base = i * rowWidth;
    table[base] = row.type;
    table[base + 1] = (row.field1 >>> 16) & 0xff;
    table[base + 2] = (row.field1 >>> 8) & 0xff;
    table[base + 3] = row.field1 & 0xff;
    table[base + 4] = (row.field2 >>> 8) & 0xff;
    table[base + 5] = row.field2 & 0xff;
  }
  return table;
}

function buildXrefStream(
  xrefObjNum: number,
  size: number,
  rows: readonly XrefRow[],
  options?: { index?: readonly number[]; rootObjNum?: number; prevOffset?: number },
): Uint8Array<ArrayBuffer> {
  let ordered: XrefRow[];
  if (options?.index) {
    const byObj = new Map<number, XrefRow>();
    for (const row of rows) byObj.set(row.objNum, row);
    ordered = [];
    for (let i = 0; i < options.index.length; i += 2) {
      const start = options.index[i] ?? 0;
      const count = options.index[i + 1] ?? 0;
      for (let k = 0; k < count; k++) {
        ordered.push(byObj.get(start + k) ?? { objNum: start + k, type: 0, field1: 0, field2: 65535 });
      }
    }
  } else {
    const byObj = new Map<number, XrefRow>();
    for (const row of rows) byObj.set(row.objNum, row);
    ordered = Array.from({ length: size }, (_, id) => byObj.get(id) ?? { objNum: id, type: 0, field1: 0, field2: 65535 });
  }
  const compressed = new Uint8Array(deflateSync(encodeXrefRows(ordered)));
  const indexPart = options?.index ? ` /Index [${options.index.join(" ")}]` : "";
  const rootPart = options?.rootObjNum !== undefined ? ` /Root ${options.rootObjNum} 0 R` : "";
  const prevPart = options?.prevOffset !== undefined ? ` /Prev ${options.prevOffset}` : "";
  return concatBytes([
    ascii(
      `${xrefObjNum} 0 obj\n<< /Type /XRef /Size ${size}${indexPart}${rootPart}${prevPart} /W [1 3 2] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function buildPlainXref(
  size: number,
  entries: ReadonlyMap<number, number | "free">,
  trailerExtra: string,
  xrefOffset: number,
): Uint8Array<ArrayBuffer> {
  const lines = [`xref\n0 ${size}\n`];
  for (let id = 0; id < size; id++) {
    const entry = entries.get(id);
    if (entry === undefined || entry === "free") {
      lines.push("0000000000 65535 f \n");
    } else {
      lines.push(`${padOffset(entry)} 00000 n \n`);
    }
  }
  lines.push(`trailer\n<< /Size ${size} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return ascii(lines.join(""));
}

type HybridCorruption =
  | "none"
  | "wrong_index_oob"
  | "wrong_index_swap"
  | "wrong_objstm_missing"
  | "wrong_objstm_non_objstm"
  | "plain_live_vs_stm_compressed"
  | "plain_live_vs_stm_offset_mismatch"
  | "plain_free_vs_stm_hidden_type1"
  | "free_shadow_unrevived"
  | "duplicate_split_around_xrefstm"
  | "xrefstm_points_to_plain_xref";

function buildHybridPdf(options: { pageCount: number; hideMetaInPlain?: boolean; useIndex?: boolean; corruption?: HybridCorruption }): {
  bytes: Uint8Array<ArrayBuffer>;
  plainXrefOffset: number;
  objStmNum: number;
  nextObjNum: number;
  pageObjNums: number[];
} {
  const b = makeBuilder();
  const corruption = options.corruption ?? "none";
  b.push(ascii("%PDF-1.5\n"));
  const pageObjNums = Array.from({ length: options.pageCount }, (_, i) => 3 + i);
  const objStmNum = 3 + options.pageCount;
  const xrefStmNum = objStmNum + 1;
  const extraNum = xrefStmNum + 1;
  const size = corruption === "free_shadow_unrevived" || corruption === "plain_free_vs_stm_hidden_type1" ? extraNum + 1 : xrefStmNum + 1;

  const off1 = b.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");
  const off2 = b.push(ascii(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${options.pageCount} >>\nendobj\n`));

  const compressedEntries: ObjStmEntry[] = pageObjNums.map((n) => ({
    objNum: n,
    body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] >>",
  }));
  if (corruption === "free_shadow_unrevived") {
    compressedEntries.push({ objNum: extraNum, body: "<< /Shadow true >>" });
  }
  const objStmOff = b.push(buildObjStm(objStmNum, compressedEntries));

  let hiddenOffset = 0;
  if (corruption === "plain_free_vs_stm_hidden_type1") {
    b.push(ascii(`% `));
    hiddenOffset = b.push(ascii(`${extraNum} 0 obj << /Length 4 >> stream\nabcd\nendstream endobj\n`));
  }

  const stmRows: XrefRow[] = [];
  for (let idx = 0; idx < pageObjNums.length; idx++) {
    const objNum = pageObjNums[idx];
    if (objNum === undefined) continue;
    let field1 = objStmNum;
    let field2 = idx;
    if (idx === 0) {
      if (corruption === "wrong_index_oob") field2 = pageObjNums.length + 3;
      else if (corruption === "wrong_index_swap") field2 = pageObjNums.length > 1 ? 1 : 2;
      else if (corruption === "wrong_objstm_missing") field1 = size + 5;
      else if (corruption === "wrong_objstm_non_objstm") field1 = 1;
    }
    stmRows.push({ objNum, type: 2, field1, field2 });
  }
  if (corruption === "plain_live_vs_stm_compressed") {
    stmRows.push({ objNum: 2, type: 2, field1: objStmNum, field2: 0 });
  } else if (corruption === "plain_live_vs_stm_offset_mismatch") {
    stmRows.push({ objNum: 2, type: 1, field1: off1, field2: 0 });
  } else if (corruption === "plain_free_vs_stm_hidden_type1") {
    stmRows.push({ objNum: extraNum, type: 1, field1: hiddenOffset, field2: 0 });
  }

  const xrefStmOff = b.pos();
  stmRows.push({ objNum: objStmNum, type: 1, field1: objStmOff, field2: 0 });
  stmRows.push({ objNum: xrefStmNum, type: 1, field1: xrefStmOff, field2: 0 });
  const index =
    options.useIndex === false
      ? undefined
      : corruption === "plain_live_vs_stm_compressed" || corruption === "plain_live_vs_stm_offset_mismatch"
        ? [2, 1, 3, options.pageCount + 2]
        : corruption === "plain_free_vs_stm_hidden_type1"
          ? [3, options.pageCount + 3]
          : [3, options.pageCount + 2];
  b.push(buildXrefStream(xrefStmNum, size, stmRows, { index }));

  if (corruption === "duplicate_split_around_xrefstm") {
    b.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"));
  }

  const plainEntries = new Map<number, number | "free">([
    [0, "free"],
    [1, off1],
    [2, off2],
  ]);
  for (const pageObjNum of pageObjNums) plainEntries.set(pageObjNum, "free");
  plainEntries.set(objStmNum, options.hideMetaInPlain ? "free" : objStmOff);
  plainEntries.set(xrefStmNum, options.hideMetaInPlain ? "free" : xrefStmOff);
  if (corruption === "free_shadow_unrevived" || corruption === "plain_free_vs_stm_hidden_type1") {
    plainEntries.set(extraNum, "free");
  }

  const plainXrefOffset = b.pos();
  const xrefStmTarget = corruption === "xrefstm_points_to_plain_xref" ? plainXrefOffset : xrefStmOff;
  b.push(buildPlainXref(size, plainEntries, ` /XRefStm ${xrefStmTarget}`, plainXrefOffset));
  return { bytes: b.finish(), plainXrefOffset, objStmNum, nextObjNum: size, pageObjNums };
}

function plainMap(entries: readonly (number | "free")[]): Map<number, number | "free"> {
  return new Map(entries.map((entry, idx) => [idx, entry]));
}

function makeBuilder(initial?: Uint8Array) {
  const chunks: Uint8Array[] = initial ? [initial] : [];
  let cursor = initial ? initial.byteLength : 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  return { push, pos: () => cursor, finish: () => concatBytes(chunks) };
}

function sparseIndex(rows: readonly XrefRow[]): number[] {
  return [...new Set(rows.map((r) => r.objNum))].sort((a, b) => a - b).flatMap((id) => [id, 1]);
}

function convergeOffsets<T extends { offsets: readonly number[] }>(count: number, build: (guess: readonly number[]) => T): T {
  let cur = build(Array.from({ length: count }, () => 500));
  for (let step = 0; step < 8; step++) {
    const next = build(cur.offsets);
    const done = next.offsets.every((val, idx) => val === cur.offsets[idx]);
    cur = next;
    if (done) break;
  }
  return cur;
}

describe("PDF preflight hybrid-reference same-revision precedence", { timeout: 120_000 }, () => {
  it("property: accepts valid hybrid PDFs and rejects wrong compressed references even when classic xref marks objects free", async () => {
    const badModes = ["wrong_index_oob", "wrong_index_swap", "wrong_objstm_missing", "wrong_objstm_non_objstm"] as const;
    await runAsyncProperty({
      name: "hybrid-reference compressed reference validation",
      runs: 16,
      baseSeed: 0x417b_0001,
      generate: (rng) => ({ pageCount: rng.int(1, 4), hideMetaInPlain: rng.bool(), useIndex: rng.bool(), badMode: rng.pick(badModes) }),
      check: async ({ pageCount, hideMetaInPlain, useIndex, badMode }) => {
        const valid = buildHybridPdf({ pageCount, hideMetaInPlain, useIndex });
        await expect(preflightPdfBytes(valid.bytes, 20_000_000)).resolves.toEqual({ compressed: true });
        await expect(preflightEncryptedPdfStructure(valid.bytes, 20_000_000)).resolves.toEqual({ compressed: true });
        expect(await pdfLibPageCount(valid.bytes)).toBe(pageCount);
        if (useIndex) expect(await libpdfPageCount(valid.bytes)).toBe(pageCount);

        const broken = buildHybridPdf({ pageCount, hideMetaInPlain, useIndex, corruption: badMode });
        await expect(preflightPdfBytes(broken.bytes, 20_000_000), badMode).rejects.toMatchObject({ reason: "too_complex" });
        if (badMode === "wrong_objstm_missing" || badMode === "wrong_objstm_non_objstm") {
          await expect(preflightEncryptedPdfStructure(broken.bytes, 20_000_000), badMode).rejects.toMatchObject({ reason: "too_complex" });
        }
      },
    });
  });

  it.each([
    ["plain_live_vs_stm_compressed", "too_complex"],
    ["plain_live_vs_stm_offset_mismatch", "too_complex"],
    ["plain_free_vs_stm_hidden_type1", "too_complex"],
    ["xrefstm_points_to_plain_xref", "too_complex"],
    ["free_shadow_unrevived", "too_large"],
    ["duplicate_split_around_xrefstm", "too_large"],
  ] as const)("rejects same-revision hybrid anomaly %s with %s", async (corruption, expectedReason) => {
    const { bytes } = buildHybridPdf({ pageCount: 2, corruption });
    await expect(preflightPdfBytes(bytes, 20_000_000), corruption).rejects.toBeInstanceOf(PdfPageCountError);
    await expect(preflightPdfBytes(bytes, 20_000_000), corruption).rejects.toMatchObject({ reason: expectedReason });
  });

  it("property: keeps newer incremental revisions authoritative over older hybrid revisions while still checking inherited compressed refs", async () => {
    const updateKinds = ["override_physical", "override_compressed", "delete_compressed", "unrelated_update"] as const;
    await runAsyncProperty({
      name: "newer revision precedence over older hybrid revision",
      runs: 16,
      baseSeed: 0x417b_0002,
      generate: (rng) => ({ basePages: rng.int(1, 3), updateKind: rng.pick(updateKinds), corruptBaseRef: rng.bool() }),
      check: async ({ basePages, updateKind, corruptBaseRef }) => {
        const base = buildHybridPdf({ pageCount: basePages, corruption: corruptBaseRef ? "wrong_index_oob" : "none" });
        const b = makeBuilder(base.bytes);
        let nextObj = base.nextObjNum;
        let expectedPages = basePages;
        const targetPage = base.pageObjNums[0] ?? 3;
        const rev2Rows: XrefRow[] = [];

        if (updateKind === "override_physical") {
          const off = b.push(ascii(`${targetPage} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 150 150] >>\nendobj\n`));
          rev2Rows.push({ objNum: targetPage, type: 1, field1: off, field2: 0 });
        } else if (updateKind === "override_compressed") {
          const newStmNum = nextObj++;
          const newStmOff = b.push(
            buildObjStm(newStmNum, [{ objNum: targetPage, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 160] >>" }]),
          );
          rev2Rows.push({ objNum: targetPage, type: 2, field1: newStmNum, field2: 0 });
          rev2Rows.push({ objNum: newStmNum, type: 1, field1: newStmOff, field2: 0 });
        } else if (updateKind === "delete_compressed") {
          const kept = base.pageObjNums.slice(1);
          const extraPage = nextObj++;
          const extraOff = b.push(ascii(`${extraPage} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 140 140] >>\nendobj\n`));
          const allKids = [...kept, extraPage];
          const pagesOff = b.push(
            ascii(`2 0 obj\n<< /Type /Pages /Kids [${allKids.map((n) => `${n} 0 R`).join(" ")}] /Count ${allKids.length} >>\nendobj\n`),
          );
          rev2Rows.push({ objNum: 2, type: 1, field1: pagesOff, field2: 0 });
          rev2Rows.push({ objNum: targetPage, type: 0, field1: 0, field2: 65535 });
          rev2Rows.push({ objNum: extraPage, type: 1, field1: extraOff, field2: 0 });
          expectedPages = allKids.length;
        } else {
          const extraPage = nextObj++;
          const extraOff = b.push(ascii(`${extraPage} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 140 140] >>\nendobj\n`));
          const allKids = [...base.pageObjNums, extraPage];
          const pagesOff = b.push(
            ascii(`2 0 obj\n<< /Type /Pages /Kids [${allKids.map((n) => `${n} 0 R`).join(" ")}] /Count ${allKids.length} >>\nendobj\n`),
          );
          rev2Rows.push({ objNum: 2, type: 1, field1: pagesOff, field2: 0 });
          rev2Rows.push({ objNum: extraPage, type: 1, field1: extraOff, field2: 0 });
          expectedPages = allKids.length;
        }

        const xref2Num = nextObj++;
        const xref2Off = b.pos();
        rev2Rows.push({ objNum: xref2Num, type: 1, field1: xref2Off, field2: 0 });
        b.push(
          buildXrefStream(xref2Num, nextObj, rev2Rows, { index: sparseIndex(rev2Rows), rootObjNum: 1, prevOffset: base.plainXrefOffset }),
        );
        b.push(ascii(`startxref\n${xref2Off}\n%%EOF\n`));
        const pdf = b.finish();

        if (updateKind === "unrelated_update" && corruptBaseRef) {
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
          expect(await pdfLibPageCount(pdf)).toBe(expectedPages);
          expect(await libpdfPageCount(pdf)).toBe(expectedPages);
        }
      },
    });
  });

  it("enforces maxEntries without double-counting same-revision hybrid overrides", async () => {
    const { bytes } = buildHybridPdf({ pageCount: 1, useIndex: true });
    const exactMaxEntries = 6;
    const seenStarts = new Set<number>();
    const excludedRanges: { start: number; end: number }[] = [];
    const text = new TextDecoder("latin1").decode(bytes);
    let pos = text.indexOf("\nstream\n");
    while (pos >= 0) {
      const start = pos + "\nstream\n".length;
      const end = text.indexOf("\nendstream", start);
      seenStarts.add(start);
      if (end > start) excludedRanges.push({ start, end });
      pos = text.indexOf("\nstream\n", Math.max(start, end));
    }
    const runWithLimit = (maxEntries: number) =>
      validateXrefStreamOffsets({
        bytes,
        excludedRanges,
        seenStreamStarts: seenStarts,
        maxEntries,
        maxStreamBytes: 1024 * 1024,
        resolveDeclaredLength: (info) => info.length,
        validateXRefDict: () => undefined,
        onTooComplex: () => {
          throw new PdfPageCountError("too_complex");
        },
        onTooLarge: () => {
          throw new PdfPageCountError("too_large");
        },
      });
    await expect(runWithLimit(exactMaxEntries)).resolves.toBeUndefined();
    await expect(runWithLimit(exactMaxEntries - 1)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("property: rejects conflicting physical and compressed definitions across a single hybrid revision's classic table while accepting non-conflicting layouts", async () => {
    type CrossMode =
      | "valid_objstm_after_plain"
      | "physical_before_compressed_after"
      | "compressed_before_physical_after_plain_live"
      | "compressed_before_physical_after_stm_live";
    const buildCrossTableHybrid = (options: { pageCount: number; xrefStmAfterPlain: boolean; mode: CrossMode }) => {
      const pageObjNums = Array.from({ length: options.pageCount }, (_, i) => 3 + i);
      const [objStmNum, xrefStmNum, size] = [3 + options.pageCount, 4 + options.pageCount, 5 + options.pageCount];
      const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");
      const objStmChunk = buildObjStm(
        objStmNum,
        pageObjNums.map((n) => ({ objNum: n, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] >>" })),
      );
      const physPage = ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n");
      return convergeOffsets(3, ([guessObjStmOff = 500, guessPhysAfterOff = 500, guessXrefStmOff = 500]) => {
        const b = makeBuilder();
        b.push(ascii("%PDF-1.5\n"));
        const off1 = b.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
        const off2 = b.push(ascii(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${options.pageCount} >>\nendobj\n`));
        let objStmOff = guessObjStmOff;
        if (options.mode === "physical_before_compressed_after") b.push(physPage);
        if (options.mode.startsWith("compressed_before_")) objStmOff = b.push(objStmChunk);
        const makeRows = (stmOff: number, xOff: number, physOff: number): XrefRow[] => {
          const rows: XrefRow[] = [];
          for (let idx = 0; idx < pageObjNums.length; idx++) {
            const objNum = pageObjNums[idx];
            if (objNum === undefined) continue;
            if (idx === 0 && options.mode === "compressed_before_physical_after_plain_live") continue;
            if (idx === 0 && options.mode === "compressed_before_physical_after_stm_live") {
              rows.push({ objNum, type: 1, field1: physOff, field2: 0 });
              continue;
            }
            rows.push({ objNum, type: 2, field1: objStmNum, field2: idx });
          }
          rows.push({ objNum: objStmNum, type: 1, field1: stmOff, field2: 0 }, { objNum: xrefStmNum, type: 1, field1: xOff, field2: 0 });
          return rows;
        };
        let xrefStmOff = guessXrefStmOff;
        if (!options.xrefStmAfterPlain) {
          xrefStmOff = b.pos();
          const rows = makeRows(objStmOff, xrefStmOff, guessPhysAfterOff);
          b.push(buildXrefStream(xrefStmNum, size, rows, { index: sparseIndex(rows) }));
        }
        const plainEntries = plainMap(["free", off1, off2, ...pageObjNums.map((): "free" => "free"), "free", "free"]);
        if (options.mode === "compressed_before_physical_after_plain_live") plainEntries.set(3, guessPhysAfterOff);
        b.push(buildPlainXref(size, plainEntries, ` /XRefStm ${xrefStmOff}`, b.pos()));
        let physAfterOff = guessPhysAfterOff;
        if (options.mode === "valid_objstm_after_plain" || options.mode === "physical_before_compressed_after") {
          objStmOff = b.push(objStmChunk);
        } else physAfterOff = b.push(physPage);
        if (options.xrefStmAfterPlain) {
          xrefStmOff = b.pos();
          const rows = makeRows(objStmOff, xrefStmOff, physAfterOff);
          b.push(buildXrefStream(xrefStmNum, size, rows, { index: sparseIndex(rows) }));
        }
        return { bytes: b.finish(), offsets: [objStmOff, physAfterOff, xrefStmOff] };
      });
    };
    const conflictModes = [
      "physical_before_compressed_after",
      "compressed_before_physical_after_plain_live",
      "compressed_before_physical_after_stm_live",
    ] as const;
    await runAsyncProperty({
      name: "single-revision hybrid cross-table conflict rejection",
      runs: 18,
      baseSeed: 0x417c_0001,
      generate: (rng) => ({ pageCount: rng.int(1, 3), xrefStmAfterPlain: rng.bool(), conflictMode: rng.pick(conflictModes) }),
      check: async ({ pageCount, xrefStmAfterPlain, conflictMode }) => {
        const valid = buildCrossTableHybrid({ pageCount, xrefStmAfterPlain, mode: "valid_objstm_after_plain" });
        await expect(preflightPdfBytes(valid.bytes, 20_000_000)).resolves.toEqual({ compressed: true });
        expect(await pdfLibPageCount(valid.bytes)).toBe(pageCount);
        expect(await libpdfPageCount(valid.bytes)).toBe(pageCount);
        const conflict = buildCrossTableHybrid({ pageCount, xrefStmAfterPlain, mode: conflictMode });
        await expect(preflightPdfBytes(conflict.bytes, 20_000_000), `${conflictMode}/${xrefStmAfterPlain}`).rejects.toBeInstanceOf(
          PdfPageCountError,
        );
        await expect(preflightPdfBytes(conflict.bytes, 20_000_000), `${conflictMode}/${xrefStmAfterPlain}`).rejects.toMatchObject({
          reason: "too_large",
        });
      },
    });
  });

  it("property: rejects same-revision hybrid conflicts across classic tables in multi-revision PDFs while allowing legitimate newer hybrid overrides", async () => {
    const scenarios = [
      "older_hybrid_conflict_inherited",
      "older_hybrid_conflict_full_rev2",
      "newer_hybrid_conflict",
      "newer_hybrid_valid",
    ] as const;
    await runAsyncProperty({
      name: "multi-revision hybrid cross-table conflict vs valid override",
      runs: 16,
      baseSeed: 0x417c_0002,
      generate: (rng) => ({ scenario: rng.pick(scenarios), objStmAfterPlain: rng.bool(), xrefStmAfterPlain: rng.bool() }),
      check: async ({ scenario, objStmAfterPlain, xrefStmAfterPlain }) => {
        const makeRows = (sOff: number, xOff: number): XrefRow[] => [
          { objNum: 3, type: 2, field1: 4, field2: 0 },
          { objNum: 4, type: 1, field1: sOff, field2: 0 },
          { objNum: 5, type: 1, field1: xOff, field2: 0 },
        ];
        const startDoc = () => {
          const b = makeBuilder();
          b.push(ascii("%PDF-1.5\n"));
          const off1 = b.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
          const off2 = b.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"));
          const off3 = b.push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n"));
          return { b, off1, off2, off3 };
        };
        if (scenario === "older_hybrid_conflict_inherited" || scenario === "older_hybrid_conflict_full_rev2") {
          const stmAfterPlain = scenario === "older_hybrid_conflict_full_rev2" ? true : xrefStmAfterPlain;
          const built = convergeOffsets(2, ([guessObjStmOff = 500, guessXrefStmOff = 500]) => {
            const { b, off1, off2 } = startDoc();
            let xrefStmOff = guessXrefStmOff;
            if (!stmAfterPlain) {
              xrefStmOff = b.pos();
              b.push(buildXrefStream(5, 6, makeRows(guessObjStmOff, xrefStmOff), { index: [3, 3] }));
            }
            const plainOff = b.pos();
            b.push(buildPlainXref(6, plainMap(["free", off1, off2, "free", "free", "free"]), ` /XRefStm ${xrefStmOff}`, plainOff));
            const objStmOff = b.push(buildObjStm(4, [{ objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] >>" }]));
            if (stmAfterPlain) {
              xrefStmOff = b.pos();
              b.push(buildXrefStream(5, 6, makeRows(objStmOff, xrefStmOff), { index: [3, 3] }));
            }
            const off6 = b.push(ascii("6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 140 140] >>\nendobj\n"));
            const off2Rev2 = b.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>\nendobj\n"));
            const xref2Off = b.pos();
            const rev2Rows: XrefRow[] = [
              { objNum: 2, type: 1, field1: off2Rev2, field2: 0 },
              { objNum: 6, type: 1, field1: off6, field2: 0 },
              { objNum: 7, type: 1, field1: xref2Off, field2: 0 },
            ];
            if (scenario === "older_hybrid_conflict_full_rev2") {
              rev2Rows.push({ objNum: 1, type: 1, field1: off1, field2: 0 }, ...makeRows(objStmOff, xrefStmOff));
            }
            b.push(buildXrefStream(7, 8, rev2Rows, { index: sparseIndex(rev2Rows), rootObjNum: 1, prevOffset: plainOff }));
            b.push(ascii(`startxref\n${xref2Off}\n%%EOF\n`));
            return { bytes: b.finish(), offsets: [objStmOff, xrefStmOff] };
          });
          await expect(preflightPdfBytes(built.bytes, 20_000_000), scenario).rejects.toMatchObject({ reason: "too_large" });
          return;
        }
        const rev2ObjStmAfterPlain = scenario === "newer_hybrid_conflict" ? true : objStmAfterPlain;
        const built = convergeOffsets(2, ([guessObjStmOff = 500, guessXrefStmOff = 500]) => {
          const { b, off1, off2, off3 } = startDoc();
          const rev0XrefOff = b.pos();
          b.push(buildPlainXref(4, plainMap(["free", off1, off2, off3]), "", rev0XrefOff));
          if (scenario === "newer_hybrid_conflict") {
            b.push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 110 110] >>\nendobj\n"));
          }
          let objStmOff = guessObjStmOff;
          if (!rev2ObjStmAfterPlain) {
            objStmOff = b.push(buildObjStm(4, [{ objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 130 130] >>" }]));
          }
          let xrefStmOff = guessXrefStmOff;
          if (!xrefStmAfterPlain) {
            xrefStmOff = b.pos();
            b.push(buildXrefStream(5, 6, makeRows(objStmOff, xrefStmOff), { index: [3, 3] }));
          }
          const plain1Off = b.pos();
          b.push(
            ascii(
              `xref\n3 3\n0000000000 65535 f \n0000000000 65535 f \n0000000000 65535 f \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${rev0XrefOff} /XRefStm ${xrefStmOff} >>\nstartxref\n${plain1Off}\n%%EOF\n`,
            ),
          );
          if (rev2ObjStmAfterPlain) {
            objStmOff = b.push(buildObjStm(4, [{ objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 130 130] >>" }]));
          }
          if (xrefStmAfterPlain) {
            xrefStmOff = b.pos();
            b.push(buildXrefStream(5, 6, makeRows(objStmOff, xrefStmOff), { index: [3, 3] }));
          }
          return { bytes: b.finish(), offsets: [objStmOff, xrefStmOff] };
        });
        if (scenario === "newer_hybrid_conflict") {
          await expect(preflightPdfBytes(built.bytes, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
        } else {
          await expect(preflightPdfBytes(built.bytes, 20_000_000)).resolves.toEqual({ compressed: true });
          expect(await pdfLibPageCount(built.bytes)).toBe(1);
          expect(await libpdfPageCount(built.bytes)).toBe(1);
        }
      },
    });
  });
});
