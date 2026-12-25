import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ingestPdfPages } from "../../src/mcp/ingest/pages.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { countPdfPagesAsync, type IngestLimits, PdfPageCountError, preflightPdfBytes } from "../../src/security/limits.js";
import { parseDecodeParmsDict, parseXrefAuxDict, resolveXrefStageDecodeParms } from "../../src/security/pdf-preflight-xref-decode.js";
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

function toAsciiHex(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return ascii(`${hex}>`);
}

function buildHiddenStreamObject(objNum: number, payload: Uint8Array, asciiSafe = false): Uint8Array<ArrayBuffer> {
  const compressed = new Uint8Array(deflateSync(payload));
  if (asciiSafe) {
    const body = toAsciiHex(compressed);
    return concatBytes([
      ascii(`${objNum} 0 obj\n<< /Filter [/ASCIIHexDecode /FlateDecode] /Length ${body.byteLength} >>\nstream\n`),
      body,
      ascii("\nendstream\nendobj\n"),
    ]);
  }
  return concatBytes([
    ascii(`${objNum} 0 obj\n<< /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function buildPdfWithPlainXref(options: {
  hideIn: "decoy_stream" | "top_literal" | "dict_literal" | "comment" | "none";
  paddingBeforeHidden?: number;
  payload?: Uint8Array;
}): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.4\n"));
  const hiddenPayload = options.payload ?? ascii("BT /F1 12 Tf (Hidden) Tj ET");
  const asciiSafe = options.hideIn === "top_literal" || options.hideIn === "dict_literal";
  const hiddenObj = buildHiddenStreamObject(5, hiddenPayload, asciiSafe);
  const pad = ascii("A".repeat(options.paddingBeforeHidden ?? 0));

  if (options.hideIn === "dict_literal") {
    offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Note (")));
    push(pad);
    offsets.set(5, push(hiddenObj));
    push(ascii(") >>\nendobj\n"));
  } else {
    offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  }
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>\nendobj\n")));

  if (options.hideIn === "decoy_stream") {
    const decoyBody = concatBytes([pad, hiddenObj]);
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${decoyBody.byteLength} >>\nstream\n`)));
    const bodyStart = cursor;
    push(decoyBody);
    offsets.set(5, bodyStart + pad.byteLength);
    push(ascii("\nendstream\nendobj\n"));
  } else if (options.hideIn === "top_literal") {
    offsets.set(4, push(ascii("4 0 obj\n(")));
    push(pad);
    offsets.set(5, push(hiddenObj));
    push(ascii(")\nendobj\n"));
  } else if (options.hideIn === "comment") {
    offsets.set(4, push(ascii("4 0 obj\n<< /Info true >>\nendobj\n")));
    const compressed = new Uint8Array(deflateSync(hiddenPayload));
    push(ascii("% "));
    offsets.set(5, push(ascii(`5 0 obj << /Filter /FlateDecode /Length ${compressed.byteLength} >> stream\n`)));
    push(compressed);
    push(ascii("\nendstream\nendobj\n"));
  } else if (options.hideIn === "none") {
    offsets.set(4, push(ascii("4 0 obj\n<< /Length 12 >>\nstream\nhello world!\nendstream\nendobj\n")));
    offsets.set(5, push(hiddenObj));
  } else {
    offsets.set(4, push(ascii("4 0 obj\n<< /Info true >>\nendobj\n")));
  }

  const xrefOffset = cursor;
  const rows = ["xref\n0 6\n", "0000000000 65535 f \n"];
  for (let id = 1; id <= 5; id++) {
    rows.push(`${padOffset(offsets.get(id) ?? 0)} 00000 n \n`);
  }
  push(ascii(rows.join("")));
  push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

function encodePngUp(raw: Uint8Array, rowWidth: number): Uint8Array<ArrayBuffer> {
  const rows = raw.length / rowWidth;
  const out = new Uint8Array(rows * (rowWidth + 1));
  for (let r = 0; r < rows; r++) {
    const dst = r * (rowWidth + 1);
    out[dst] = 2;
    for (let c = 0; c < rowWidth; c++) {
      const cur = raw[r * rowWidth + c] ?? 0;
      const up = r > 0 ? (raw[(r - 1) * rowWidth + c] ?? 0) : 0;
      out[dst + 1 + c] = (cur - up) & 0xff;
    }
  }
  return out;
}

interface XrefStreamOpts {
  hidden?: boolean;
  filterExpr?: string;
  decodeParmsExpr?: string;
  stages?: readonly ("flate" | "flate_png_up")[];
  extraObjs?: readonly { id: number; body: string }[];
}

function buildPdfWithXrefStream(options: boolean | XrefStreamOpts): Uint8Array<ArrayBuffer> {
  const opts: XrefStreamOpts =
    typeof options === "boolean"
      ? { decodeParmsExpr: options ? "<< /Predictor 12 /Columns 4 >>" : undefined, stages: [options ? "flate_png_up" : "flate"] }
      : options;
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
  offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>\nendobj\n")));
  const hiddenObj = buildHiddenStreamObject(5, ascii("BT (XRefStreamHidden) Tj ET"));
  if (opts.hidden ?? true) {
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${hiddenObj.byteLength} >>\nstream\n`)));
    offsets.set(5, push(hiddenObj));
    push(ascii("\nendstream\nendobj\n"));
  } else {
    offsets.set(4, push(ascii("4 0 obj\n<< /Length 4 >>\nstream\ndata\nendstream\nendobj\n")));
    offsets.set(5, push(hiddenObj));
  }
  for (const extra of opts.extraObjs ?? []) offsets.set(extra.id, push(ascii(`${extra.id} 0 obj\n${extra.body}\nendobj\n`)));
  const xrefOffset = cursor;
  offsets.set(6, xrefOffset);
  const maxId = Math.max(6, ...(opts.extraObjs ?? []).map((o) => o.id));
  const rowWidth = 4;
  const table = new Uint8Array((maxId + 1) * rowWidth);
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id) ?? 0;
    if (off === 0) continue;
    table[id * rowWidth] = 1;
    table[id * rowWidth + 1] = (off >>> 8) & 0xff;
    table[id * rowWidth + 2] = off & 0xff;
  }
  let streamBody: Uint8Array = table;
  const stages = opts.stages ?? ["flate"];
  for (let s = stages.length - 1; s >= 0; s--) {
    const cols = s === stages.length - 1 ? rowWidth : 1;
    streamBody = new Uint8Array(deflateSync(stages[s] === "flate_png_up" ? encodePngUp(streamBody, cols) : streamBody));
  }
  const dp = opts.decodeParmsExpr ? ` /DecodeParms ${opts.decodeParmsExpr}` : "";
  push(
    ascii(
      `6 0 obj\n<< /Type /XRef /Size ${maxId + 1} /Root 1 0 R /W [1 2 1] /Filter ${opts.filterExpr ?? "/FlateDecode"}${dp} /Length ${streamBody.byteLength} >>\nstream\n`,
    ),
  );
  push(streamBody);
  push(ascii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

function appendIncrementalUpdate(
  basePdf: Uint8Array,
  prevXrefOffset: number,
  options: { overrideObj5: "none" | "free" | "valid_object"; cyclicPrev?: boolean },
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [basePdf];
  let cursor = basePdf.byteLength;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  let newObj5Offset = 0;
  if (options.overrideObj5 === "valid_object") {
    newObj5Offset = push(buildHiddenStreamObject(5, ascii("BT (CleanOverride) Tj ET")));
  }
  const newObj6Offset = push(ascii("6 0 obj\n<< /Updated true >>\nendobj\n"));
  const newXrefOffset = cursor;
  const prevTarget = options.cyclicPrev ? newXrefOffset : prevXrefOffset;
  if (options.overrideObj5 === "free") {
    push(ascii(`xref\n5 2\n0000000000 65535 f \n${padOffset(newObj6Offset)} 00000 n \n`));
  } else if (options.overrideObj5 === "valid_object") {
    push(ascii(`xref\n5 2\n${padOffset(newObj5Offset)} 00000 n \n${padOffset(newObj6Offset)} 00000 n \n`));
  } else {
    push(ascii(`xref\n6 1\n${padOffset(newObj6Offset)} 00000 n \n`));
  }
  push(ascii(`trailer\n<< /Size 7 /Root 1 0 R /Prev ${prevTarget} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

function findXrefStartOffset(pdf: Uint8Array): number {
  const text = new TextDecoder("latin1").decode(pdf);
  const idx = text.lastIndexOf("\nxref\n");
  return idx >= 0 ? idx + 1 : -1;
}

function indexOfAscii(bytes: Uint8Array, text: string): number {
  const pattern = ascii(text);
  outer: for (let i = 0; i + pattern.length <= bytes.length; i++) {
    for (let j = 0; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function withStartXrefValue(pdf: Uint8Array<ArrayBuffer>, value: number): Uint8Array<ArrayBuffer> {
  const marker = ascii("startxref");
  let markerStart = -1;
  outer: for (let i = pdf.length - marker.length; i >= 0; i--) {
    for (let j = 0; j < marker.length; j++) {
      if (pdf[i + j] !== marker[j]) continue outer;
    }
    markerStart = i;
    break;
  }
  if (markerStart < 0) throw new Error("startxref marker missing");
  let cursor = markerStart + marker.length;
  while (cursor < pdf.length && (pdf[cursor] === 0x20 || pdf[cursor] === 0x0a || pdf[cursor] === 0x0d || pdf[cursor] === 0x09)) {
    cursor += 1;
  }
  let end = cursor;
  while (end < pdf.length && (pdf[end] ?? 0) >= 0x30 && (pdf[end] ?? 0) <= 0x39) end += 1;
  return concatBytes([pdf.slice(0, cursor), ascii(String(value)), pdf.slice(end)]);
}

function buildPrefixedPdf(options: { prefixLength: number; offsetOrigin: "file" | "header"; hidden: boolean }): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("J".repeat(options.prefixLength)));
  const headerStart = cursor;
  push(ascii("%PDF-1.4\n"));
  offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>\nendobj\n")));
  const hiddenObj = buildHiddenStreamObject(5, ascii("BT (PrefixedHidden) Tj ET"));
  if (options.hidden) {
    const pad = ascii("A".repeat(96));
    const decoyBody = concatBytes([pad, hiddenObj]);
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${decoyBody.byteLength} >>\nstream\n`)));
    const bodyStart = cursor;
    push(decoyBody);
    offsets.set(5, bodyStart + pad.byteLength);
    push(ascii("\nendstream\nendobj\n"));
  } else {
    const body = ascii("C".repeat(1200));
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${body.byteLength} >>\nstream\n`)));
    push(body);
    push(ascii("\nendstream\nendobj\n"));
    offsets.set(5, push(buildHiddenStreamObject(5, ascii("BT (PrefixedClean) Tj ET"))));
  }
  const stored = (absolute: number): number => (options.offsetOrigin === "file" ? absolute : absolute - headerStart);
  const xrefOffset = cursor;
  const rows = ["xref\n0 6\n", "0000000000 65535 f \n"];
  for (let id = 1; id <= 5; id++) rows.push(`${padOffset(stored(offsets.get(id) ?? 0))} 00000 n \n`);
  push(ascii(rows.join("")));
  push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${stored(xrefOffset)}\n%%EOF\n`));
  return concatBytes(chunks);
}

function buildRepeatedXrefPdf(options: { entryCount: number; revisions: number; hidden: boolean }): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.4\n"));
  offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>\nendobj\n")));
  if (options.hidden) {
    const hiddenObj = buildHiddenStreamObject(5, ascii("BT (RevisionHidden) Tj ET"));
    const pad = ascii("A".repeat(64));
    const decoyBody = concatBytes([pad, hiddenObj]);
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${decoyBody.byteLength} >>\nstream\n`)));
    const bodyStart = cursor;
    push(decoyBody);
    offsets.set(5, bodyStart + pad.byteLength);
    push(ascii("\nendstream\nendobj\n"));
  } else {
    offsets.set(4, push(ascii("4 0 obj\n<< /Length 4 >>\nstream\ndata\nendstream\nendobj\n")));
    offsets.set(5, push(buildHiddenStreamObject(5, ascii("BT (RevisionClean) Tj ET"))));
  }
  const rows = ["0000000000 65535 f \n"];
  for (let id = 1; id < options.entryCount; id++) {
    const offset = offsets.get(id);
    rows.push(offset === undefined ? "0000000000 00000 f \n" : `${padOffset(offset)} 00000 n \n`);
  }
  const table = rows.join("");
  let prev: number | null = null;
  for (let revision = 0; revision < options.revisions; revision++) {
    const xrefOffset = cursor;
    const prevEntry = prev === null ? "" : ` /Prev ${prev}`;
    push(
      ascii(
        `xref\n0 ${options.entryCount}\n${table}trailer\n<< /Size ${options.entryCount} /Root 1 0 R${prevEntry} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      ),
    );
    prev = xrefOffset;
  }
  return concatBytes(chunks);
}

describe("PDF preflight xref stream offset validation", { timeout: 120_000 }, () => {
  it("rejects hidden streams inside decoy streams, literal strings, and comments referenced by plain-text xref", async () => {
    for (const hideIn of ["decoy_stream", "top_literal", "dict_literal", "comment"] as const) {
      const pdf = buildPdfWithPlainXref({ hideIn });
      await expect(preflightPdfBytes(pdf, 20_000_000), hideIn).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightPdfBytes(pdf, 20_000_000), hideIn).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(countPdfPagesAsync(pdf), hideIn).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10), hideIn).rejects.toMatchObject({ reason: "too_complex" });
    }
    const clean = buildPdfWithPlainXref({ hideIn: "none" });
    await expect(preflightPdfBytes(clean, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it("rejects hidden streams referenced by compressed /Type /XRef streams with and without PNG predictors", async () => {
    for (const usePredictor of [false, true]) {
      const pdf = buildPdfWithXrefStream(usePredictor);
      await expect(preflightPdfBytes(pdf, 20_000_000), `predictor=${usePredictor}`).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf), `predictor=${usePredictor}`).rejects.toMatchObject({ reason: "too_complex" });
    }
  });

  it("handles incremental updates via /Prev, superseded entries, and /Prev cycles", async () => {
    const baseHidden = buildPdfWithPlainXref({ hideIn: "decoy_stream" });
    const baseXrefOffset = findXrefStartOffset(baseHidden);

    const stillHidden = appendIncrementalUpdate(baseHidden, baseXrefOffset, { overrideObj5: "none" });
    await expect(preflightPdfBytes(stillHidden, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });

    const freed = appendIncrementalUpdate(baseHidden, baseXrefOffset, { overrideObj5: "free" });
    await expect(preflightPdfBytes(freed, 20_000_000)).resolves.toEqual({ compressed: false });

    const overridden = appendIncrementalUpdate(baseHidden, baseXrefOffset, { overrideObj5: "valid_object" });
    await expect(preflightPdfBytes(overridden, 20_000_000)).resolves.toEqual({ compressed: false });

    const baseClean = buildPdfWithPlainXref({ hideIn: "none" });
    const cleanXrefOffset = findXrefStartOffset(baseClean);
    const cleanUpdate = appendIncrementalUpdate(baseClean, cleanXrefOffset, { overrideObj5: "none" });
    await expect(preflightPdfBytes(cleanUpdate, 20_000_000)).resolves.toEqual({ compressed: false });

    const selfCycle = appendIncrementalUpdate(baseClean, cleanXrefOffset, { overrideObj5: "none", cyclicPrev: true });
    const started = performance.now();
    await expect(preflightPdfBytes(selfCycle, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("property: hidden xref stream offsets fail closed while legitimate PDFs pass without false positives", async () => {
    await runAsyncProperty({
      name: "xref offset containment and legitimate pdf parity",
      runs: 16,
      baseSeed: 0x4ef0_0001,
      generate: (rng) => ({
        hideIn: rng.pick(["decoy_stream", "top_literal", "dict_literal", "comment", "none"] as const),
        paddingBeforeHidden: rng.int(0, 256),
        useObjectStreams: rng.bool(),
        payloadLen: rng.int(8, 256),
        fill: rng.int(0x20, 0x7e),
      }),
      check: async ({ hideIn, paddingBeforeHidden, useObjectStreams, payloadLen, fill }) => {
        const payload = new Uint8Array(payloadLen).fill(fill);
        const synthetic = buildPdfWithPlainXref({ hideIn, paddingBeforeHidden, payload });
        if (hideIn === "none") {
          await expect(preflightPdfBytes(synthetic, 20_000_000)).resolves.toEqual({ compressed: false });
        } else {
          await expect(preflightPdfBytes(synthetic, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        }
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]).drawText(`Page ${payloadLen} (${fill})`);
        const validBytes = await doc.save({ useObjectStreams });
        await expect(preflightPdfBytes(validBytes, 20_000_000)).resolves.toEqual({ compressed: useObjectStreams });
      },
    });
  });

  it("rejects hidden-stream PDFs in MCP ingestPdfPages while allowing legitimate PDFs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "preflight-xref-"));
    const limits: Required<IngestLimits> = {
      maxFiles: 10,
      maxFileBytes: 20_000_000,
      maxTotalBytes: 20_000_000,
      maxPages: 200,
      maxStructuredRows: 10_000,
      maxBodyBytes: 20_000_000,
      maxJsonBodyBytes: 1_000_000,
      maxUnpackedZipFiles: 10,
      maxUnpackedZipBytes: 20_000_000,
    };
    try {
      const hiddenPath = join(dir, "hidden.pdf");
      writeFileSync(hiddenPath, buildPdfWithPlainXref({ hideIn: "decoy_stream" }));
      const hiddenRes = await ingestPdfPages({ paths: [hiddenPath], pdfPages: { mode: "triage" } }, limits);
      expect("error" in hiddenRes).toBe(true);

      const cleanDoc = await PDFDocument.create();
      cleanDoc.addPage([200, 200]).drawText("Legitimate W-2");
      const cleanPath = join(dir, "clean.pdf");
      writeFileSync(cleanPath, await cleanDoc.save({ useObjectStreams: true }));
      const cleanRes = await ingestPdfPages({ paths: [cleanPath], pdfPages: { mode: "triage" } }, limits);
      expect("pageCount" in cleanRes && cleanRes.pageCount).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("property: prefixed PDFs validate objects using the xref offset origin", async () => {
    await runAsyncProperty({
      name: "prefixed pdf offset origin handling",
      runs: 12,
      baseSeed: 0x4ef0_0002,
      generate: (rng) => ({ prefixLength: rng.int(200, 400), offsetOrigin: rng.pick(["file", "header"] as const), hidden: rng.bool() }),
      check: async ({ prefixLength, offsetOrigin, hidden }) => {
        const pdf = buildPrefixedPdf({ prefixLength, offsetOrigin, hidden });
        if (hidden) {
          await expect(preflightPdfBytes(pdf, 20_000_000), `${prefixLength}/${offsetOrigin}`).rejects.toMatchObject({
            reason: "too_complex",
          });
        } else {
          await expect(preflightPdfBytes(pdf, 20_000_000), `${prefixLength}/${offsetOrigin}`).resolves.toEqual({ compressed: false });
        }
      },
    });
  });

  it("property: unreadable startxref targets fail closed instead of skipping xref validation", async () => {
    await runAsyncProperty({
      name: "unreadable startxref fail closed",
      runs: 8,
      baseSeed: 0x4ef0_0003,
      generate: (rng) => ({ hidden: rng.bool(), target: rng.pick(["object", "out_of_range"] as const), objectNum: rng.int(1, 4) }),
      check: async ({ hidden, target, objectNum }) => {
        const base = buildPrefixedPdf({ prefixLength: 0, offsetOrigin: "file", hidden });
        const value = target === "object" ? indexOfAscii(base, `${objectNum} 0 obj`) : base.byteLength + 500;
        expect(value).toBeGreaterThanOrEqual(0);
        const pdf = withStartXrefValue(base, value);
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_complex" });
      },
    });
  });

  it("property: startxref pointing at whitespace before xref accepts clean PDFs and rejects hidden streams", async () => {
    await runAsyncProperty({
      name: "whitespace-prefixed xref target handling",
      runs: 10,
      baseSeed: 0x4ef0_0005,
      generate: (rng) => ({
        prefixLength: rng.int(0, 64),
        hidden: rng.bool(),
        whitespaceBeforeXref: rng.pick(["\n", "\r\n", " \n"] as const),
      }),
      check: async ({ prefixLength, hidden, whitespaceBeforeXref }) => {
        const base = buildPrefixedPdf({ prefixLength, offsetOrigin: "file", hidden });
        const xrefOffset = findXrefStartOffset(base);
        expect(xrefOffset).toBeGreaterThan(0);
        const prefixed = concatBytes([base.slice(0, xrefOffset), ascii(whitespaceBeforeXref), base.slice(xrefOffset)]);
        const withOffset = withStartXrefValue(prefixed, xrefOffset);
        if (hidden) {
          await expect(preflightPdfBytes(withOffset, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          await expect(preflightPdfBytes(withOffset, 20_000_000)).resolves.toEqual({ compressed: false });
        }
      },
    });
  });

  it("property: repeated full xref revisions count distinct objects rather than superseded rows", async () => {
    await runAsyncProperty({
      name: "repeated xref revisions dedupe entries",
      runs: 5,
      baseSeed: 0x4ef0_0004,
      generate: (rng) => {
        const entryCount = rng.int(5500, 6500);
        const minRevisions = Math.ceil(100_001 / entryCount);
        return { entryCount, revisions: minRevisions + rng.int(0, 3), hidden: rng.bool() };
      },
      check: async ({ entryCount, revisions, hidden }) => {
        const pdf = buildRepeatedXrefPdf({ entryCount, revisions, hidden });
        expect(entryCount * revisions).toBeGreaterThan(100_000);
        if (hidden) {
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: false });
        }
      },
    });
  });

  it("rejects indirect and multi-stage XRef /DecodeParms bypasses while accepting clean multi-stage inline XRef streams", async () => {
    const obj7 = [{ id: 7, body: "<< /Predictor 12 /Columns 4 >>" }];
    const multiOpts: XrefStreamOpts = {
      filterExpr: "[/FlateDecode /FlateDecode]",
      decodeParmsExpr: "[null << /Predictor 12 /Columns 4 >>]",
      stages: ["flate", "flate_png_up"],
    };
    const variants: Array<[string, XrefStreamOpts]> = [
      ["indirect dict", { decodeParmsExpr: "7 0 R", stages: ["flate_png_up"], extraObjs: obj7 }],
      ["indirect array", { decodeParmsExpr: "[7 0 R]", stages: ["flate_png_up"], extraObjs: obj7 }],
      ["indirect predictor", { decodeParmsExpr: "<< /Predictor 1 0 R /Columns 4 >>", stages: ["flate_png_up"] }],
      ["multi-stage hidden", multiOpts],
    ];
    for (const [label, opts] of variants) {
      const pdf = buildPdfWithXrefStream(opts);
      await expect(preflightPdfBytes(pdf, 20_000_000), label).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000), label).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf), label).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10), label).rejects.toMatchObject({ reason: "too_complex" });
    }
    const cleanMulti = buildPdfWithXrefStream({ ...multiOpts, hidden: false });
    await expect(preflightPdfBytes(cleanMulti, 20_000_000)).resolves.toEqual({ compressed: true });
    const cleanNull = buildPdfWithXrefStream({ hidden: false, decodeParmsExpr: "null", stages: ["flate"] });
    await expect(preflightPdfBytes(cleanNull, 20_000_000)).resolves.toEqual({ compressed: true });
  });

  it("property: XRef DecodeParms validation fails closed on malformed dicts and matches multi-stage oracle", async () => {
    const badAux = [
      "/Prev 1 0 R|/XRefStm 2 0 R|/Prev 10 /Prev 20|/XRefStm 10 /XRefStm 20|/DecodeParms null /DecodeParms null",
      "/DP << /Predictor 12 /Columns 4 >>|/DecodeParms 7 0 R|/DecodeParms [7 0 R]|/DecodeParms [null << /Predictor 12 /Columns 4 >>",
      "/Size 7 /Prev|/Size 7 123|/Size (unterminated",
    ];
    for (const body of badAux.join("|").split("|")) expect(parseXrefAuxDict(ascii(`<< ${body} >>`), 0, body.length + 6).invalid).toBe(true);
    const badParms =
      "/Predictor 1 0 R /Columns 4|/Predictor 12 /Columns 4 0 R|/Predictor 12 /Predictor 1|/Predictor /None|/Columns -4|/Predictor|/Extra (unterminated";
    for (const body of badParms.split("|")) expect(parseDecodeParmsDict(ascii(`<< ${body} >>`), 0, body.length + 6).valid).toBe(false);
    const stageFor = (raw: string, n: number) => resolveXrefStageDecodeParms(parseXrefAuxDict(ascii(raw), 0, raw.length), n);
    const single = "<< /DecodeParms << /Predictor 12 /Columns 4 >> >>";
    expect([stageFor(single, 0), stageFor(single, 1)?.length, stageFor(single, 2)]).toEqual([[], 1, null]);
    const pair = "<< /DecodeParms [null << /Predictor 12 /Columns 4 >>] >>";
    expect([stageFor(pair, 1), stageFor(pair, 2)?.length]).toEqual([null, 2]);
    await runAsyncProperty({
      name: "multi-stage inline xref decodeParms parity",
      runs: 8,
      baseSeed: 0x4ef0_0006,
      generate: (rng) => ({ hidden: rng.bool(), stage0Pred: rng.bool(), stage1Pred: rng.bool() }),
      check: async ({ hidden, stage0Pred, stage1Pred }) => {
        const stages = [stage0Pred ? "flate_png_up" : "flate", stage1Pred ? "flate_png_up" : "flate"] as const;
        const p0 = stage0Pred ? "<< /Predictor 12 /Columns 1 >>" : "null";
        const p1 = stage1Pred ? "<< /Predictor 12 /Columns 4 >>" : "null";
        const pdf = buildPdfWithXrefStream({ hidden, filterExpr: "[/FlateDecode /FlateDecode]", decodeParmsExpr: `[${p0} ${p1}]`, stages });
        if (hidden) await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        else await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });
});
