import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import {
  countPdfPagesAsync,
  INGEST_MAX_PDF_COMPRESSED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
  PdfPageCountError,
  preflightPdfBytes,
} from "../../src/security/limits.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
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

function indirectStreamPdf(options: {
  kind: "ObjStm" | "XRef";
  lengthRef: string;
  lengthObjects: string;
  body: Uint8Array;
  position: "before" | "after";
  extraDict?: string;
}): Uint8Array<ArrayBuffer> {
  const typeFields = options.kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
  const head = ascii(
    `%PDF-1.5\n1 0 obj\n<< /Type /${options.kind} ${typeFields} /Filter /FlateDecode /Length ${options.lengthRef}${options.extraDict ?? ""} >>\nstream\n`,
  );
  const tail = ascii("\nendstream\nendobj\n");
  const objects = ascii(options.lengthObjects);
  if (options.position === "before") {
    return appendMinimalXref([
      ascii("%PDF-1.5\n"),
      objects,
      ascii("1 0 obj\n<< /Type /"),
      ascii(options.kind),
      ascii(` ${typeFields} /Filter /FlateDecode /Length ${options.lengthRef}${options.extraDict ?? ""} >>\nstream\n`),
      options.body,
      tail,
    ]);
  }
  return appendMinimalXref([head, options.body, tail, objects]);
}

function singleLengthObject(num: number, gen: number, value: string): string {
  return `${num} ${gen} obj\n${value}\nendobj\n`;
}

describe("PDF preflight indirect stream references", { timeout: 120_000 }, () => {
  it("accepts legitimate indirect /Length streams across object kinds, positions, generations, and bodies", async () => {
    await runAsyncProperty({
      name: "valid indirect length streams pass preflight",
      runs: 16,
      baseSeed: 0x1d1a_0001,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        position: rng.pick(["before", "after"] as const),
        gen: rng.int(0, 5),
        payloadBytes: rng.int(0, 512),
        fill: rng.int(0, 255),
      }),
      check: async ({ kind, position, gen, payloadBytes, fill }) => {
        const body = new Uint8Array(deflateSync(new Uint8Array(payloadBytes).fill(fill)));
        const ref = `9 ${gen} R`;
        const objects = singleLengthObject(9, gen, String(body.byteLength));
        const pdf = indirectStreamPdf({ kind, lengthRef: ref, lengthObjects: objects, body, position });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });

  it("accepts indirect /Length streams in a real pdf-lib document without false positives", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]).drawText("Indirect stream length");
    const lengthRef = doc.context.register(doc.context.obj(3));
    const stream = doc.context.stream(new Uint8Array([0x20, 0x20, 0x20]), { Length: lengthRef });
    doc.context.register(stream);
    const bytes = await doc.save({ useObjectStreams: false });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
    expect(await countPdfPagesAsync(bytes)).toBe(1);
  });

  it("rejects oversized or inconsistent indirect /Length values fail closed", async () => {
    const smallBody = new Uint8Array(deflateSync(new Uint8Array(32)));
    await runAsyncProperty({
      name: "invalid indirect length values fail closed",
      runs: 12,
      baseSeed: 0x1d1a_0002,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        position: rng.pick(["before", "after"] as const),
        mode: rng.pick(["oversized", "negative", "mismatch", "missing", "non_integer", "unsafe"] as const),
        extra: rng.int(1, 10_000),
      }),
      check: async ({ kind, position, mode, extra }) => {
        const body = smallBody;
        let declared: string;
        let expectedReason: string;
        if (mode === "oversized") {
          declared = String(Math.max(INGEST_MAX_PDF_COMPRESSED_BYTES + extra, body.byteLength + extra + 1_000_000));
          expectedReason = "too_large";
        } else if (mode === "negative") {
          declared = String(-extra);
          expectedReason = "too_complex";
        } else if (mode === "mismatch") {
          declared = String(Math.max(0, body.byteLength - 1 - (extra % 2)));
          expectedReason = "unreadable";
        } else if (mode === "non_integer") {
          declared = `/Name${extra}`;
          expectedReason = "too_complex";
        } else if (mode === "unsafe") {
          declared = "99999999999999999999999999999";
          expectedReason = "too_complex";
        } else {
          declared = String(body.byteLength);
          expectedReason = "too_complex";
        }
        const lengthObjects = mode === "missing" ? "" : singleLengthObject(9, 0, declared);
        const pdf = indirectStreamPdf({ kind, lengthRef: "9 0 R", lengthObjects, body, position });
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: expectedReason });
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
      },
    });
  });

  it("rejects oversized compressed streams that use a valid indirect /Length reference", async () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
    const bodyLength = String(bomb.byteLength);
    const pdf = indirectStreamPdf({
      kind: "ObjStm",
      lengthRef: "9 0 R",
      lengthObjects: singleLengthObject(9, 0, bodyLength),
      body: bomb,
      position: "before",
    });
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
    await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_large" });
    await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("rejects oversized indirect /Type streams including dictionaries beyond the lexer scan window", async () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
    const normalDict = concatBytes([
      ascii("%PDF-1.5\n1 0 obj\n/ObjStm\nendobj\n2 0 obj\n<< /Type 1 0 R /N 1 /First 0 /Filter /FlateDecode /Length "),
      ascii(`${bomb.byteLength} >>\nstream\n`),
      bomb,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(preflightPdfBytes(normalDict, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    const paddedDict = concatBytes([
      ascii("%PDF-1.5\n1 0 obj\n/ObjStm\nendobj\n2 0 obj\n<< /Pad ("),
      new Uint8Array(70_000).fill(0x41),
      ascii(`) /Type 1 0 R /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.byteLength} >>\nstream\n`),
      bomb,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(preflightPdfBytes(paddedDict, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    const multiline = concatBytes([
      ascii("%PDF-1.5\n1 0 obj\n/XRef\nendobj\n2 0 obj\n<< /Pad ("),
      new Uint8Array(70_000).fill(0x41),
      ascii(`\n%) /Type 1 0 R /Size 10 /W [1 2 1] /Filter /FlateDecode /Length ${bomb.byteLength} >>\nstream\n`),
      bomb,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(preflightPdfBytes(multiline, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(countPdfPagesAsync(paddedDict)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(openNativePdf(paddedDict, 10)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("fails closed cleanly on cyclic, deeply nested, malformed, and ambiguous indirect references", async () => {
    const body = new Uint8Array(deflateSync(new Uint8Array(64)));
    await runAsyncProperty({
      name: "cyclic and malformed indirect length references fail closed",
      runs: 12,
      baseSeed: 0x1d1a_0003,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        position: rng.pick(["before", "after"] as const),
        mode: rng.pick(["self_cycle", "two_cycle", "deep_chain", "malformed_ref", "dict_value", "duplicate_conflict"] as const),
        depth: rng.int(33, 96),
      }),
      check: async ({ kind, position, mode, depth }) => {
        let objects = "";
        if (mode === "self_cycle") {
          objects = singleLengthObject(9, 0, "9 0 R");
        } else if (mode === "two_cycle") {
          objects = singleLengthObject(9, 0, "10 0 R") + singleLengthObject(10, 0, "9 0 R");
        } else if (mode === "deep_chain") {
          let chain = singleLengthObject(9 + depth, 0, String(body.byteLength));
          for (let step = depth - 1; step >= 0; step--) chain += singleLengthObject(9 + step, 0, `${10 + step} 0 R`);
          objects = chain;
        } else if (mode === "malformed_ref") {
          objects = singleLengthObject(9, 0, "10 0");
        } else if (mode === "dict_value") {
          objects = singleLengthObject(9, 0, "<< /Length 1 0 R >>");
        } else {
          objects = singleLengthObject(9, 0, String(body.byteLength)) + singleLengthObject(9, 0, "1");
        }
        const pdf = indirectStreamPdf({ kind, lengthRef: "9 0 R", lengthObjects: objects, body, position });
        const started = performance.now();
        await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        expect(performance.now() - started).toBeLessThan(2_000);
      },
    });
  });

  it("requires complete length objects and bounds scanning of unterminated literals", async () => {
    const body = new Uint8Array(deflateSync(ascii("test")));
    const length = singleLengthObject(9, 0, String(body.length));
    for (const objects of [
      singleLengthObject(9, 0, `${body.length} junk`),
      singleLengthObject(9, 0, "10 0 R junk") + singleLengthObject(10, 0, String(body.length)),
      length + "(".repeat(100_000),
    ]) {
      const pdf = indirectStreamPdf({ kind: "ObjStm", lengthRef: "9 0 R", lengthObjects: objects, body, position: "after" });
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    }
    const lengthObjects = singleLengthObject(8, 0, "/Upstream") + length;
    const pdf = indirectStreamPdf({ kind: "ObjStm", lengthRef: "9 0 R", lengthObjects, body, position: "before" });
    await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
  });

  it("resolves indirect length chains within bounds and rejects chains beyond the hop cap", async () => {
    const body = new Uint8Array(deflateSync(new Uint8Array(48)));
    const buildChain = (hops: number): string => {
      let chain = singleLengthObject(10 + hops, 0, String(body.byteLength));
      for (let step = hops - 1; step >= 0; step--) chain += singleLengthObject(10 + step, 0, `${11 + step} 0 R`);
      return chain;
    };
    const valid = indirectStreamPdf({ kind: "ObjStm", lengthRef: "10 0 R", lengthObjects: buildChain(4), body, position: "before" });
    await expect(preflightPdfBytes(valid, 20_000_000)).resolves.toEqual({ compressed: true });
    const tooDeep = indirectStreamPdf({ kind: "ObjStm", lengthRef: "10 0 R", lengthObjects: buildChain(64), body, position: "before" });
    await expect(preflightPdfBytes(tooDeep, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("resolves escaped /Length keys and indirect generation numbers", async () => {
    const body = new Uint8Array(deflateSync(new Uint8Array(24)));
    const pdf = indirectStreamPdf({
      kind: "ObjStm",
      lengthRef: "9 3 R",
      lengthObjects: singleLengthObject(9, 3, String(body.byteLength)),
      body,
      position: "before",
    });
    const escaped = appendMinimalXref([
      ascii("%PDF-1.5\n"),
      ascii(singleLengthObject(9, 3, String(body.byteLength))),
      ascii(`1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Lengt#68 9 3 R >>\nstream\n`),
      body,
      ascii("\nendstream\nendobj\n"),
    ]);
    await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
    await expect(preflightPdfBytes(escaped, 20_000_000)).resolves.toEqual({ compressed: true });
  });

  it("keeps direct-length pdf-lib documents and flat indirect /Type metadata passing preflight", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]).drawText("Direct compressed PDF");
    const compressed = await doc.save({ useObjectStreams: true });
    await expect(preflightPdfBytes(compressed, 20_000_000)).resolves.toEqual({ compressed: true });
    const flat = appendMinimalXref(
      [
        ascii(
          "%PDF-1.4\n% /Type 1 0 R\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Note (/Type 1 0 R) /Extra << /Type 1 0 R >> >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
        ),
      ],
      "/Root 1 0 R",
    );
    await expect(preflightPdfBytes(flat, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it("rejects unsupported indirect /Filter references without attempting inflation", async () => {
    const body = new Uint8Array(deflateSync(new Uint8Array(16)));
    const pdf = concatBytes([
      ascii("%PDF-1.5\n9 0 obj\n/FlateDecode\nendobj\n"),
      ascii(`1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter 9 0 R /Length ${body.byteLength} >>\nstream\n`),
      body,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });
});

describe("Raw PDF scanner indirect stream type safety", () => {
  it("fails closed instead of skipping indirect /Type streams", async () => {
    const { scanPdfObjects } = await import("../../src/export/pdf/pdf-raw-objects.js");
    const raw = "1 0 << /Type /Catalog >>";
    const body = new Uint8Array(deflateSync(ascii(raw)));
    const pdf = concatBytes([
      ascii("%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length "),
      ascii(`${body.byteLength} >>\nstream\n`),
      body,
      ascii("\nendstream\nendobj\n"),
    ]);
    await expect(scanPdfObjects(pdf)).resolves.toMatchObject({ ok: true });
    const indirect = concatBytes([
      ascii("%PDF-1.5\n1 0 obj\n/ObjStm\nendobj\n2 0 obj\n<< /Type 1 0 R /N 1 /First 4 /Filter /FlateDecode /Length "),
      ascii(`${body.byteLength} >>\nstream\n`),
      body,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(scanPdfObjects(indirect)).resolves.toEqual({ ok: false, error: "too_complex" });
  });
});
