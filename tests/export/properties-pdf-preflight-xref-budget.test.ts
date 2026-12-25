import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { PdfPageCountError, preflightEncryptedPdfStructure, preflightPdfBytes } from "../../src/security/pdf-preflight.js";
import { findTopLevelDictEnd, skipWsAndComments } from "../../src/security/pdf-preflight-lexer.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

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

function buildWhitespaceStaggeredPdf(kind: "plain" | "stream", entryCount: number, dictBytes: number): Uint8Array<ArrayBuffer> {
  const header = ascii("%PDF-1.5\n");
  const wsStart = header.byteLength;
  const spaces = ascii(" ".repeat(entryCount));
  const targetObj = ascii(`1 0 obj\n<< /Type /Catalog /Pad (${"B".repeat(dictBytes)}) >>\nendobj\n`);
  const offsets = Array.from({ length: entryCount }, (_, idx) => wsStart + idx);
  return appendXrefTable([header, spaces, targetObj], offsets, kind);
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

describe("PDF preflight xref offset deduplication and shared scan budget", { timeout: 60_000 }, () => {
  it.each(["plain", "stream"] as const)(
    "completes in under 250ms for 100,000 duplicate %s xref entries pointing to a 100 KiB dictionary",
    async (kind) => {
      const pdf = buildDuplicateOffsetPdf(kind, 99_998, 100 * 1024);
      const expected = { compressed: kind === "stream" };

      const startPdf = performance.now();
      await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual(expected);
      expect(performance.now() - startPdf).toBeLessThan(250);

      const startEnc = performance.now();
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).resolves.toEqual(expected);
      expect(performance.now() - startEnc).toBeLessThan(250);
    },
  );

  it.each(["plain", "stream"] as const)(
    "fails closed with too_complex in under 250ms for 20,000 whitespace-staggered %s xref entries",
    async (kind) => {
      const pdf = buildWhitespaceStaggeredPdf(kind, 20_000, 1024);

      const startPdf = performance.now();
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      expect(performance.now() - startPdf).toBeLessThan(250);

      const startEnc = performance.now();
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      expect(performance.now() - startEnc).toBeLessThan(250);
    },
  );

  it.each(["plain", "stream"] as const)(
    "fails closed with too_complex in under 250ms when nested dictionaries referenced by distinct %s xref entries exhaust shared budget",
    async (kind) => {
      const pdf = buildNestedOverlappingDictsPdf(kind, 60, 100 * 1024);

      const startPdf = performance.now();
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      expect(performance.now() - startPdf).toBeLessThan(250);

      const startEnc = performance.now();
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      expect(performance.now() - startEnc).toBeLessThan(250);
    },
  );

  it.each(["plain", "stream"] as const)(
    "still rejects hidden xref offsets inside hex strings when mixed with duplicate benign %s xref entries",
    async (kind) => {
      const pdf = buildHiddenHexStringStreamPdf(kind, 200);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    },
  );

  it("bounds skipWsAndComments and findTopLevelDictEnd when given a shared scanBudget while preserving default behavior", () => {
    const wsBytes = ascii("     % comment line\n   /Key");
    expect(skipWsAndComments(wsBytes, 0, wsBytes.length)).toBe(wsBytes.length - 4);

    const smallWsBudget = { remaining: 8 };
    const stopped = skipWsAndComments(wsBytes, 0, wsBytes.length, smallWsBudget);
    expect(stopped).toBe(8);
    expect(smallWsBudget.remaining).toBe(0);

    const dictBytes = ascii(`<< /Pad (${"x".repeat(200)}) >>`);
    expect(findTopLevelDictEnd(dictBytes, 0, dictBytes.length)).toBe(dictBytes.length);

    const smallDictBudget = { remaining: 40 };
    expect(findTopLevelDictEnd(dictBytes, 0, dictBytes.length, undefined, smallDictBudget)).toBe(-1);
    expect(smallDictBudget.remaining).toBeLessThanOrEqual(0);
  });

  it("property: duplicate and staggered xref offsets stay bounded across plain and stream xref tables", async () => {
    await runAsyncProperty({
      name: "xref offset deduplication and shared budget invariants",
      runs: 10,
      baseSeed: 0x4ef0_0010,
      generate: (rng) => ({
        kind: rng.pick(["plain", "stream"] as const),
        mode: rng.pick(["duplicate", "staggered_small", "staggered_exhaust", "nested_exhaust"] as const),
        dictBytes: rng.int(4_096, 16_384),
      }),
      check: async ({ kind, mode, dictBytes }) => {
        const started = performance.now();
        if (mode === "duplicate") {
          const pdf = buildDuplicateOffsetPdf(kind, 5_000, dictBytes);
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: kind === "stream" });
        } else if (mode === "staggered_small") {
          const pdf = buildWhitespaceStaggeredPdf(kind, 64, dictBytes);
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: kind === "stream" });
        } else if (mode === "staggered_exhaust") {
          const pdf = buildWhitespaceStaggeredPdf(kind, 5_000, dictBytes);
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          const pdf = buildNestedOverlappingDictsPdf(kind, 60, 64 * 1024);
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        }
        expect(performance.now() - started).toBeLessThan(250);
      },
    });
  });
});
