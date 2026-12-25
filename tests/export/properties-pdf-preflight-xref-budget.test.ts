import { deflateSync } from "node:zlib";
import { PDFDocument, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { PdfPageCountError, preflightEncryptedPdfStructure, preflightPdfBytes } from "../../src/security/pdf-preflight.js";
import { isInsideCommentOrLiteralOnLine } from "../../src/security/pdf-preflight-indirect.js";
import { findTopLevelDictEnd, skipHexString, skipLiteralString, skipWsAndComments } from "../../src/security/pdf-preflight-lexer.js";
import { hasStreamKeywordAfter } from "../../src/security/pdf-preflight-streams.js";
import { validateXrefStreamOffsets } from "../../src/security/pdf-preflight-xref.js";
import { readUnsignedInt } from "../../src/security/pdf-preflight-xref-decode.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

function ascii(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function padOffset(offset: number): string {
  return String(offset).padStart(10, "0");
}

function buildXrefStreamChunk(xrefObjNum: number, xrefOffset: number, offsets: readonly number[]): Uint8Array<ArrayBuffer> {
  const totalEntries = offsets.length + 2;
  const rowWidth = 5;
  const table = new Uint8Array(totalEntries * rowWidth);
  for (let i = 0; i < offsets.length; i++) {
    const off = offsets[i] ?? 0;
    const base = (i + 1) * rowWidth;
    table[base] = 1;
    table[base + 1] = (off >>> 16) & 0xff;
    table[base + 2] = (off >>> 8) & 0xff;
    table[base + 3] = off & 0xff;
    table[base + 4] = 0;
  }
  const xrefBase = (offsets.length + 1) * rowWidth;
  table[xrefBase] = 1;
  table[xrefBase + 1] = (xrefOffset >>> 16) & 0xff;
  table[xrefBase + 2] = (xrefOffset >>> 8) & 0xff;
  table[xrefBase + 3] = xrefOffset & 0xff;
  table[xrefBase + 4] = 0;
  const compressed = new Uint8Array(deflateSync(table));
  return concatBytes([
    ascii(
      `${xrefObjNum} 0 obj\n<< /Type /XRef /Size ${totalEntries} /Root 1 0 R /W [1 3 1] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
  ]);
}

function appendXrefTable(bodyParts: readonly Uint8Array[], offsets: readonly number[], kind: "plain" | "stream"): Uint8Array<ArrayBuffer> {
  const body = concatBytes(bodyParts);
  const xrefOffset = body.byteLength;
  if (kind === "stream") {
    return concatBytes([body, buildXrefStreamChunk(offsets.length + 1, xrefOffset, offsets)]);
  }
  const rows: string[] = [`xref\n0 ${offsets.length + 1}\n`, "0000000000 65535 f \n"];
  for (const off of offsets) rows.push(`${padOffset(off)} 00000 n \n`);
  rows.push(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return concatBytes([body, ascii(rows.join(""))]);
}

function buildDuplicateOffsetPdf(kind: "plain" | "stream", entryCount: number, dictBytes: number): Uint8Array<ArrayBuffer> {
  const header = ascii("%PDF-1.5\n");
  const obj1Offset = header.byteLength;
  const largeDictObj = ascii(`1 0 obj\n<< /Type /Catalog /Pad (${"A".repeat(dictBytes)}) >>\nendobj\n`);
  const offsets = new Array<number>(entryCount).fill(obj1Offset);
  return appendXrefTable([header, largeDictObj], offsets, kind);
}

function buildStaggeredPrefixPdf(
  kind: "plain" | "stream",
  entryCount: number,
  dictBytes: number,
  prefixChar: " " | "0",
): Uint8Array<ArrayBuffer> {
  const header = ascii("%PDF-1.5\n");
  const prefixStart = header.byteLength;
  const prefix = ascii(prefixChar.repeat(entryCount));
  const targetObj = ascii(`1 0 obj\n<< /Type /Catalog /Pad (${"B".repeat(dictBytes)}) >>\nendobj\n`);
  const offsets = Array.from({ length: entryCount }, (_, idx) => prefixStart + idx);
  return appendXrefTable([header, prefix, targetObj], offsets, kind);
}

function buildNestedOverlappingDictsPdf(kind: "plain" | "stream", depth: number, innerPadBytes: number): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [ascii("%PDF-1.5\n")];
  let cursor = parts[0]!.byteLength;
  const offsets: number[] = [];
  for (let i = 1; i <= depth; i++) {
    offsets.push(cursor);
    const chunk = ascii(`${i} 0 obj << /N `);
    parts.push(chunk);
    cursor += chunk.byteLength;
  }
  const core = ascii(`<< /Pad (${"C".repeat(innerPadBytes)}) >>${" >>".repeat(depth)}\nendobj\n`);
  parts.push(core);
  return appendXrefTable(parts, offsets, kind);
}

function buildHiddenHexStringStreamPdf(kind: "plain" | "stream", duplicateBenignCount: number): Uint8Array<ArrayBuffer> {
  const header = ascii("%PDF-1.5\n");
  const obj1Offset = header.byteLength;
  const obj1 = ascii("1 0 obj\n<< /Type /Catalog >>\nendobj\n");
  const hiddenStream = ascii("2 0 obj << /Filter /FlateDecode /Length 4 >> stream\nabcd\nendstream endobj");
  const hexPayload = Array.from(hiddenStream, (b) => b.toString(16).padStart(2, "0")).join("");
  const obj3Prefix = ascii("3 0 obj\n<");
  const hiddenOffset = obj1Offset + obj1.byteLength + obj3Prefix.byteLength + 2;
  const obj3 = concatBytes([obj3Prefix, ascii(`00${hexPayload}>\nendobj\n`)]);
  const offsets = new Array<number>(duplicateBenignCount).fill(obj1Offset);
  offsets.push(hiddenOffset);
  return appendXrefTable([header, obj1, obj3], offsets, kind);
}

function buildStaggeredXrefStmPdf(staggerMode: "spaces" | "zeros", sectionCount: number): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    parts.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  const obj1Offset = push(ascii("1 0 obj\n<< /Type /Catalog >>\nendobj\n"));
  const prefixStart = push(ascii((staggerMode === "spaces" ? " " : "0").repeat(sectionCount + 2)));
  const xrefStmObjStart = cursor;
  const rowWidth = 4;
  const table = new Uint8Array(3 * rowWidth);
  table[rowWidth] = 1;
  table[rowWidth + 1] = (obj1Offset >>> 8) & 0xff;
  table[rowWidth + 2] = obj1Offset & 0xff;
  table[2 * rowWidth] = 1;
  table[2 * rowWidth + 1] = (xrefStmObjStart >>> 8) & 0xff;
  table[2 * rowWidth + 2] = xrefStmObjStart & 0xff;
  const compressed = new Uint8Array(deflateSync(table));
  push(ascii(`2 0 obj\n<< /Type /XRef /Size 3 /Root 1 0 R /W [1 2 1] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`));
  push(compressed);
  push(ascii("\nendstream\nendobj\n"));
  let prevOffset: number | null = null;
  for (let i = 0; i < sectionCount; i++) {
    const stmTarget = prefixStart + i;
    const prevPart = prevOffset === null ? "" : ` /Prev ${prevOffset}`;
    prevOffset = push(ascii(`xref\n0 0\ntrailer\n<< /Size 3 /Root 1 0 R /XRefStm ${stmTarget}${prevPart} >>\n`));
  }
  push(ascii(`startxref\n${prevOffset ?? 0}\n%%EOF\n`));
  return concatBytes(parts);
}

function buildStartXrefSingleLineFloodPdf(repeats: number): Uint8Array<ArrayBuffer> {
  const header = ascii("%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\n");
  const line = ascii(`% ${"startxref x ".repeat(repeats)}\n%%EOF\n`);
  return concatBytes([header, line]);
}

function buildLoop2TrailingWhitespacePdf(typeRepeats: number, trailingSpaces: number): Uint8Array<ArrayBuffer> {
  return ascii(`%PDF-1.5\n1 0 obj\n<< ${"/Type 1 ".repeat(typeRepeats)}>>${" ".repeat(trailingSpaces)}endobj\n%%EOF\n`);
}

function oracleStaggeredScanCost(entryCount: number): number {
  return (entryCount * (entryCount + 1)) / 2;
}

describe("PDF preflight xref offset deduplication and shared scan budget", { timeout: 60_000 }, () => {
  it.each(["plain", "stream"] as const)(
    "deduplicates 99,998 identical %s xref entries pointing to a 100 KiB dictionary without exhausting shared budget",
    async (kind) => {
      const pdf = buildDuplicateOffsetPdf(kind, 99_998, 100 * 1024);
      const expected = { compressed: kind === "stream" };
      await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual(expected);
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).resolves.toEqual(expected);
    },
  );

  it.each(["plain", "stream"] as const)(
    "fails closed with too_complex on whitespace-staggered and leading-zero-staggered %s xref entries",
    async (kind) => {
      for (const prefixChar of [" ", "0"] as const) {
        const pdf = buildStaggeredPrefixPdf(kind, 12_000, 1024, prefixChar);
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      }
    },
  );

  it.each(["plain", "stream"] as const)(
    "fails closed with too_complex when overlapping nested dictionaries referenced by distinct %s xref entries exhaust shared budget",
    async (kind) => {
      const pdf = buildNestedOverlappingDictsPdf(kind, 60, 100 * 1024);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    },
  );

  it.each(["spaces", "zeros"] as const)(
    "rejects staggered /XRefStm pointers (%s) resolving to an already-visited XRef stream object",
    async (mode) => {
      const pdf = buildStaggeredXrefStmPdf(mode, 4);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    },
  );

  it("rejects single-line startxref floods and Loop 2 trailing whitespace amplification with too_complex", async () => {
    const startXrefFlood = buildStartXrefSingleLineFloodPdf(4_000);
    await expect(preflightPdfBytes(startXrefFlood, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(preflightEncryptedPdfStructure(startXrefFlood, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });

    const loop2Flood = buildLoop2TrailingWhitespacePdf(120, 600_000);
    await expect(preflightPdfBytes(loop2Flood, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("reports too_complex rather than too_large when cumulative decoded XRef stream bytes exceed budget", async () => {
    const parts: Uint8Array[] = [];
    let cursor = 0;
    const push = (chunk: Uint8Array): number => {
      const start = cursor;
      parts.push(chunk);
      cursor += chunk.byteLength;
      return start;
    };
    push(ascii("%PDF-1.5\n"));
    const obj1Offset = push(ascii("1 0 obj\n<< /Type /Catalog >>\nendobj\n"));
    const table = new Uint8Array(28 * 4);
    table[4] = 1;
    table[5] = (obj1Offset >>> 8) & 0xff;
    table[6] = obj1Offset & 0xff;
    const compressed = new Uint8Array(deflateSync(table));
    let prevOffset: number | null = null;
    for (let i = 0; i < 5; i++) {
      const prevEntry = prevOffset === null ? "" : ` /Prev ${prevOffset}`;
      prevOffset = push(
        ascii(
          `${i + 2} 0 obj\n<< /Type /XRef /Size 28 /Root 1 0 R /W [1 2 1] /Filter /FlateDecode${prevEntry} /Length ${compressed.byteLength} >>\nstream\n`,
        ),
      );
      push(compressed);
      push(ascii("\nendstream\nendobj\n"));
    }
    push(ascii(`startxref\n${prevOffset ?? 0}\n%%EOF\n`));
    const pdf = concatBytes(parts);
    const seen = new Set<number>();
    let tooLargeCalled = false;
    await expect(
      validateXrefStreamOffsets({
        bytes: pdf,
        excludedRanges: [],
        seenStreamStarts: seen,
        maxEntries: 1000,
        maxStreamBytes: 128,
        resolveDeclaredLength: (info) => info.length,
        validateXRefDict: () => undefined,
        onTooComplex: () => {
          throw new PdfPageCountError("too_complex");
        },
        onTooLarge: () => {
          tooLargeCalled = true;
          throw new PdfPageCountError("too_large");
        },
      }),
    ).rejects.toMatchObject({ reason: "too_complex" });
    expect(tooLargeCalled).toBe(false);
  });

  it.each(["plain", "stream"] as const)(
    "still rejects hidden xref offsets inside hex strings when mixed with duplicate benign %s xref entries",
    async (kind) => {
      const pdf = buildHiddenHexStringStreamPdf(kind, 200);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    },
  );

  it("property: bounded lexer, numeric, and line helpers obey exact scanBudget conservation", () => {
    runProperty({
      name: "bounded pdf preflight scanners conserve scan budget",
      runs: 60,
      baseSeed: 0x4ef0_0011,
      generate: (rng) => ({
        wsLen: rng.int(4, 40),
        commentLen: rng.int(4, 40),
        strLen: rng.int(8, 80),
        zeroCount: rng.int(4, 60),
        smallCap: rng.int(1, 20),
      }),
      check: ({ wsLen, commentLen, strLen, zeroCount, smallCap }) => {
        const wsBytes = ascii(`${" ".repeat(wsLen)}%${"c".repeat(commentLen)}\n/Key`);
        const fullWsEnd = wsLen + 1 + commentLen + 1;
        expect(skipWsAndComments(wsBytes, 0, wsBytes.length)).toBe(fullWsEnd);
        const wsBudget = { remaining: smallCap };
        const wsStopped = skipWsAndComments(wsBytes, 0, wsBytes.length, wsBudget);
        expect(wsStopped).toBe(Math.min(fullWsEnd, smallCap));
        expect(wsBudget.remaining).toBe(smallCap - wsStopped);

        const unclosedLit = ascii(`(${"a".repeat(strLen)}`);
        const litBudget = { remaining: smallCap };
        expect(skipLiteralString(unclosedLit, 0, unclosedLit.length, litBudget)).toBe(-1);
        expect(litBudget.remaining).toBe(Math.max(0, smallCap - strLen));

        const unclosedHex = ascii(`<${"41".repeat(strLen)}`);
        const hexBudget = { remaining: smallCap };
        expect(skipHexString(unclosedHex, 0, unclosedHex.length, hexBudget)).toBe(-1);
        expect(hexBudget.remaining).toBe(0);

        const badHex = ascii("<z>");
        const badHexBudget = { remaining: 50 };
        expect(skipHexString(badHex, 0, badHex.length, badHexBudget)).toBe(-1);
        expect(badHexBudget.remaining).toBe(49);

        const dictBytes = ascii(`<< /Pad (${"x".repeat(strLen + 40)}) >>`);
        expect(findTopLevelDictEnd(dictBytes, 0, dictBytes.length)).toBe(dictBytes.length);
        const dictBudget = { remaining: smallCap };
        expect(findTopLevelDictEnd(dictBytes, 0, dictBytes.length, undefined, dictBudget)).toBe(-1);
        expect(dictBudget.remaining).toBeLessThanOrEqual(0);

        const zeroBytes = ascii(`${"0".repeat(zeroCount)}7 `);
        expect(readUnsignedInt(zeroBytes, 0, zeroBytes.length)).toEqual({ value: 7, end: zeroCount + 1 });
        const numBudget = { remaining: smallCap };
        const parsedNum = readUnsignedInt(zeroBytes, 0, zeroBytes.length, numBudget);
        if (smallCap <= zeroCount) {
          expect(parsedNum).toBeNull();
          expect(numBudget.remaining).toBe(0);
        } else {
          expect(parsedNum).toEqual({ value: 7, end: zeroCount + 1 });
          expect(numBudget.remaining).toBe(smallCap - (zeroCount + 1));
        }

        const lineBytes = ascii(`% ${"x".repeat(strLen)}startxref`);
        const lineBudget = { remaining: smallCap };
        const inside = isInsideCommentOrLiteralOnLine(lineBytes, lineBytes.length - 9, lineBudget);
        if (smallCap <= strLen + 2) {
          expect(inside).toBe(false);
          expect(lineBudget.remaining).toBe(0);
        } else {
          expect(inside).toBe(true);
          expect(lineBudget.remaining).toBe(smallCap - (strLen + 2) - 1);
        }

        const streamBytes = ascii(`${" ".repeat(wsLen + 20)}stream\n`);
        expect(hasStreamKeywordAfter(streamBytes, 0)).toBe(true);
        const streamBudget = { remaining: smallCap };
        expect(hasStreamKeywordAfter(streamBytes, 0, streamBudget)).toBe(false);
        expect(streamBudget.remaining).toBe(0);
      },
    });
  });

  it("property: adversarial xref shapes match budget oracle while legitimate pdf-lib PDFs pass cleanly", async () => {
    await runAsyncProperty({
      name: "xref deduplication, shared budget oracle, and legitimate pdf parity",
      runs: 12,
      baseSeed: 0x4ef0_0012,
      generate: (rng) => ({
        kind: rng.pick(["plain", "stream"] as const),
        mode: rng.pick(["duplicate", "staggered_small", "staggered_exhaust", "zeros_exhaust", "nested_exhaust"] as const),
        dictBytes: rng.int(4_096, 16_384),
        useObjectStreams: rng.bool(),
        pageCount: rng.int(1, 3),
      }),
      check: async ({ kind, mode, dictBytes, useObjectStreams, pageCount }) => {
        if (mode === "duplicate") {
          const pdf = buildDuplicateOffsetPdf(kind, 5_000, dictBytes);
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: kind === "stream" });
        } else if (mode === "staggered_small") {
          const pdf = buildStaggeredPrefixPdf(kind, 48, dictBytes, " ");
          expect(oracleStaggeredScanCost(48)).toBeLessThan(pdf.byteLength * 2 + 262_144);
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: kind === "stream" });
        } else if (mode === "staggered_exhaust") {
          const pdf = buildStaggeredPrefixPdf(kind, 5_000, dictBytes, " ");
          expect(oracleStaggeredScanCost(5_000)).toBeGreaterThan(pdf.byteLength * 2 + 262_144);
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else if (mode === "zeros_exhaust") {
          const pdf = buildStaggeredPrefixPdf(kind, 5_000, dictBytes, "0");
          expect(oracleStaggeredScanCost(5_000)).toBeGreaterThan(pdf.byteLength * 2 + 262_144);
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          const pdf = buildNestedOverlappingDictsPdf(kind, 60, 64 * 1024);
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        }

        const doc = await PDFDocument.create();
        for (let p = 0; p < pageCount; p++) {
          doc.addPage([200, 200]).drawText(`Tax Form Page ${p + 1}`);
        }
        doc.context.trailerInfo.Info = doc.context.register(doc.context.obj({ Title: PDFString.of("Form 1040 (2025)") }));
        const validBytes = await doc.save({ useObjectStreams });
        await expect(preflightPdfBytes(validBytes, 20_000_000)).resolves.toEqual({ compressed: useObjectStreams });
        await expect(preflightEncryptedPdfStructure(validBytes, 20_000_000)).resolves.toEqual({ compressed: useObjectStreams });
      },
    });
  });
});
