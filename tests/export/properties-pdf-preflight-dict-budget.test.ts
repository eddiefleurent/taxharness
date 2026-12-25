import { deflateSync } from "node:zlib";
import { PDFDocument, PDFRawStream, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  countPdfPageObjects,
  INGEST_MAX_PDF_IMAGE_DIMENSION,
  INGEST_MAX_PDF_STREAM_BYTES,
  preflightEncryptedPdfStructure,
  preflightPdfBytes,
  preflightPdfStructure,
} from "../../src/security/pdf-preflight.js";
import { findEnclosingDict, parseTopLevelDict } from "../../src/security/pdf-preflight-lexer.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const encoder = new TextEncoder();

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

function wrapStreamPdf(dictBody: string, body: Uint8Array, extraObjs = ""): Uint8Array<ArrayBuffer> {
  return appendMinimalXref([
    encoder.encode(`%PDF-1.5\n${extraObjs}1 0 obj\n<< ${dictBody} /Length ${body.byteLength} >>\nstream\n`),
    body,
    encoder.encode("\nendstream\nendobj\n"),
  ]);
}

function wrapOverlappingStreamPdfWithPrefix(innerBody: Uint8Array, innerPrefix: Uint8Array): Uint8Array<ArrayBuffer> {
  const innerSuffix = encoder.encode("\nendstream\n");
  const outerBody = concatBytes([innerPrefix, innerBody, innerSuffix]);
  return appendMinimalXref([
    encoder.encode(`%PDF-1.5\n1 0 obj\n<< /Length ${outerBody.byteLength} >>\nstream\n`),
    outerBody,
    encoder.encode("endstream\nendobj\n"),
  ]);
}

function wrapOverlappingStreamPdf(kind: "ObjStm" | "XRef", innerBody: Uint8Array, padding: string): Uint8Array<ArrayBuffer> {
  const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
  const innerPrefix = encoder.encode(
    `${padding}<< /Type /${kind} ${fields} /Filter /FlateDecode /Length ${innerBody.byteLength} >>\nstream\n`,
  );
  return wrapOverlappingStreamPdfWithPrefix(innerBody, innerPrefix);
}

function deflateStages(payload: Uint8Array, stages: number): Uint8Array<ArrayBuffer> {
  let current: Uint8Array = payload;
  for (let i = 0; i < stages; i++) current = new Uint8Array(deflateSync(current));
  return new Uint8Array(current);
}

describe("findEnclosingDict budget exhaustion", () => {
  it("never returns a spoofed inner dictionary when the scan budget runs out before the real opener", () => {
    const head = "<< /Filter [/FlateDecode /FlateDecode /FlateDecode] /S (";
    const junk = "\\(<<".repeat(9000);
    const tail = "<< ) /Type /ObjStm /Length 10 >>\nstream\n";
    const text = head + junk + tail;
    const found = findEnclosingDict(encoder.encode(text), text.indexOf("/Type"));
    expect(found === null || found.start === 0).toBe(true);
  });

  it("finds the real dictionary for a small honest object stream header", () => {
    const text = "<< /Filter /FlateDecode /Type /ObjStm /Length 4 >>\nstream\n";
    const found = findEnclosingDict(encoder.encode(text), text.indexOf("/Type"));
    expect(found?.start).toBe(0);
  });

  it("ignores /Type tokens nested inside arrays while still resolving post-array and inner-dict keys", () => {
    const inArray = "<< /Arr [/Type /ObjStm /Type /XRef] /Length 4 >>";
    expect(findEnclosingDict(encoder.encode(inArray), inArray.indexOf("/Type"))).toBeNull();

    const inNestedArray = "<< /Arr [[/Type /ObjStm]] /Length 4 >>";
    expect(findEnclosingDict(encoder.encode(inNestedArray), inNestedArray.indexOf("/Type"))).toBeNull();

    const afterArray = "<< /Filter [/FlateDecode /Fl] /Type /ObjStm /Length 4 >>";
    expect(findEnclosingDict(encoder.encode(afterArray), afterArray.indexOf("/Type"))).toEqual({ start: 0, end: afterArray.length });

    const dictInArray = "<< /Arr [ << /Type /ObjStm >> ] /Length 4 >>";
    const innerStart = dictInArray.indexOf("<<", 2);
    expect(findEnclosingDict(encoder.encode(dictInArray), dictInArray.indexOf("/Type"))).toEqual({
      start: innerStart,
      end: dictInArray.indexOf(">>", innerStart) + 2,
    });

    const budget = { remaining: 20 };
    expect(findEnclosingDict(encoder.encode(afterArray), afterArray.indexOf("/Type"), budget)).toBeNull();
    expect(budget.remaining).toBeLessThanOrEqual(0);
  });
});

describe("compressed PDF scan work", () => {
  it.each([1000, 2000, 4000])("bounds repeated comment lookahead for %i tokens", async (count) => {
    const bytes = encoder.encode(`%PDF-1.5\n% ${"/Type%".repeat(count)}\n/Other\n`);
    await expect(preflightPdfBytes(bytes, bytes.length)).rejects.toMatchObject({ reason: "too_complex" });
    expect(() => countPdfPageObjects(bytes)).toThrow("too_complex");
  });

  it.each(["ObjStm", "XRef"])("checks overlapping %s markers inside type lookahead", async (type) => {
    const bytes = encoder.encode(
      `%PDF-1.5\n<< /Type % << /Type /${type} /Filter 9 0 R /Size 999999 >> stream\n/ObjStm /Length 0 >> stream\nendstream\n`,
    );
    await expect(preflightPdfBytes(bytes, bytes.length)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it.each(["ObjStm", "XRef"])(
    "completes in linear time for thousands of repeated /Type /%s tokens inside a stream dictionary array",
    async (type) => {
      const body = deflateStages(encoder.encode("ok"), 1);
      const repeated = `/Type /${type} `.repeat(4000);
      const pdf = wrapStreamPdf(`/Arr [${repeated}] /Filter /FlateDecode`, body);
      const started = performance.now();
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({
        reason: expect.stringMatching(/^(unreadable|too_complex)$/),
      });
      expect(performance.now() - started).toBeLessThan(250);
    },
  );

  it.each([1_000, 10_000])(
    "treats %i unmatched opening parentheses in a filtered stream body as binary data without rescanning",
    async (count) => {
      const pdf = wrapStreamPdf("/Filter /FlateDecode", encoder.encode("(".repeat(count)));
      const started = performance.now();
      expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: false });
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "unreadable" });
      expect(performance.now() - started).toBeLessThan(250);
    },
  );

  it("accepts a stream body with one unmatched opening parenthesis", async () => {
    const pdf = wrapStreamPdf("", encoder.encode(`(${"x".repeat(32)}`));
    expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it("accepts a valid 1 MiB PDF whose binary stream contains early non-hex less-than bytes", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const body = encoder.encode("<z".repeat(512 * 1024));
    doc.context.register(PDFRawStream.of(doc.context.obj({ Length: body.byteLength }), body));
    const bytes = await doc.save({ useObjectStreams: false });
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBe(1);
    expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
    expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it.each(["ObjStm", "XRef"])("detects a nested %s stream dictionary between comment lines containing parentheses", async (kind) => {
    const body = encoder.encode("0 0");
    const fields = kind === "ObjStm" ? "/N 1 /First 0" : "/Size 1 /W [1 2 1]";
    const inner = `<< /Type /${kind} ${fields} /Length ${body.byteLength} >> stream\n`;
    const build = (comments: boolean) =>
      appendMinimalXref([
        encoder.encode(`%PDF-1.5\n${comments ? "% ( open comment\n" : ""}<< /Outer ${inner}`),
        body,
        encoder.encode(`\nendstream >>\n${comments ? "% ) close comment\n" : ""}`),
      ]);
    const baseline = preflightPdfStructure(build(false), 20_000_000);
    expect(baseline).toEqual({ compressed: true });
    const withComments = build(true);
    expect(preflightPdfStructure(withComments, 20_000_000)).toEqual(baseline);
    await expect(preflightPdfBytes(withComments, 20_000_000)).resolves.toEqual(baseline);
  });

  it("detects compressed stream dictionaries hidden inside an outer declared stream body", async () => {
    await runAsyncProperty({
      name: "overlapped compressed stream dictionaries are recorded",
      runs: 12,
      baseSeed: 0x0f1a_0093,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        padding: "P".repeat(rng.int(0, 96)),
        payload: new Uint8Array(deflateSync(new Uint8Array(rng.int(0, 256)).fill(rng.int(0, 255)))),
      }),
      check: async ({ kind, padding, payload }) => {
        const pdf = wrapOverlappingStreamPdf(kind, payload, padding);
        expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });

  it("detects compressed stream dictionaries hidden behind a percent byte inside an outer stream body", async () => {
    await runAsyncProperty({
      name: "stream body percent prefixes do not hide compressed stream dictionaries",
      runs: 12,
      baseSeed: 0x0f1a_0096,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        prefix: rng.pick(["%", "A%", "(50%)", "text 100%"] as const),
        payload: new Uint8Array(deflateSync(new Uint8Array(rng.int(0, 64)).fill(rng.int(0, 255)))),
      }),
      check: async ({ kind, prefix, payload }) => {
        const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
        const innerPrefix = encoder.encode(
          `${prefix}<< /Type /${kind} ${fields} /Filter /FlateDecode /Length ${payload.byteLength} >>\nstream\n`,
        );
        const pdf = wrapOverlappingStreamPdfWithPrefix(payload, innerPrefix);
        expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });

  it("detects compressed stream dictionaries larger than the dictionary scan window inside an outer stream body", async () => {
    await runAsyncProperty({
      name: "large nested stream dictionaries are recorded within budget",
      runs: 8,
      baseSeed: 0x0f1a_0097,
      generate: (rng) => ({
        kind: rng.pick(["ObjStm", "XRef"] as const),
        padPosition: rng.pick(["before", "after"] as const),
        padLength: rng.pick([65_536, 70_000, 96_000, 140_000, 192_000]),
        payload: new Uint8Array(deflateSync(new Uint8Array(rng.int(0, 64)).fill(rng.int(0, 255)))),
      }),
      check: async ({ kind, padPosition, padLength, payload }) => {
        const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
        const pad = `/Pad (${"A".repeat(padLength)})`;
        const dict =
          padPosition === "before"
            ? `<< ${pad} /Type /${kind} ${fields} /Filter /FlateDecode /Length ${payload.byteLength} >>`
            : `<< /Type /${kind} ${fields} ${pad} /Filter /FlateDecode /Length ${payload.byteLength} >>`;
        const innerPrefix = encoder.encode(`${dict}\nstream\n`);
        const pdf = wrapOverlappingStreamPdfWithPrefix(payload, innerPrefix);
        expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });

  it.each(["ObjStm", "XRef"] as const)("detects overlapping %s stream dictionaries larger than 128 KiB within budget", async (kind) => {
    await runAsyncProperty({
      name: "oversized overlapping compressed stream dictionaries are found",
      runs: 4,
      baseSeed: 0x0f1a_0099,
      generate: (rng) => ({
        padBefore: rng.bool(),
        padLength: rng.int(132_000, 160_000),
        payload: new Uint8Array(deflateSync(encoder.encode(`payload-${rng.digits(6)}`))),
      }),
      check: async ({ padBefore, padLength, payload }) => {
        const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
        const pad = `/Pad (${"A".repeat(padLength)})`;
        const dict = padBefore
          ? `<< ${pad} /Type /${kind} ${fields} /Filter /FlateDecode /Length ${payload.byteLength} >>`
          : `<< /Type /${kind} ${fields} ${pad} /Filter /FlateDecode /Length ${payload.byteLength} >>`;
        const pdf = wrapOverlappingStreamPdfWithPrefix(payload, encoder.encode(`${dict}\nstream\n`));
        expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
      },
    });
  });

  it.each(["ObjStm", "XRef"] as const)(
    "rejects a compressed bomb inside an overlapping %s dictionary larger than 128 KiB",
    async (kind) => {
      const bomb = deflateStages(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024), 1);
      await runAsyncProperty({
        name: "oversized overlapping stream dictionaries keep decompression limits enforced",
        runs: 2,
        baseSeed: 0x0f1a_009a,
        generate: (rng) => ({ padBefore: rng.bool(), padLength: rng.int(132_000, 150_000) }),
        check: async ({ padBefore, padLength }) => {
          const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
          const pad = `/Pad (${"A".repeat(padLength)})`;
          const dict = padBefore
            ? `<< ${pad} /Type /${kind} ${fields} /Filter /FlateDecode /Length ${bomb.byteLength} >>`
            : `<< /Type /${kind} ${fields} ${pad} /Filter /FlateDecode /Length ${bomb.byteLength} >>`;
          const pdf = wrapOverlappingStreamPdfWithPrefix(bomb, encoder.encode(`${dict}\nstream\n`));
          expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
        },
      });
    },
  );

  it("rejects a compressed bomb hidden inside an outer declared stream body", async () => {
    const bomb = deflateStages(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024), 1);
    const pdf = wrapOverlappingStreamPdf("ObjStm", bomb, "P");
    expect(preflightPdfStructure(pdf, 20_000_000)).toEqual({ compressed: true });
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("fails fast with too_complex when Loop 2 cumulative candidate or byte scan budget is exceeded", async () => {
    const paddedNonStream = `%PDF-1.5\n1 0 obj\n<< /Pad (${"a".repeat(40_000)}) ${"/Type 1 0 R ".repeat(50)} >>\nendobj\n%%EOF\n`;
    const pdf = encoder.encode(paddedNonStream);
    const started = performance.now();
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("caches visited stream dictionaries across Loop 1 and Loop 2 for repeated flat tokens without stalling", async () => {
    const body = deflateStages(encoder.encode("ok"), 1);
    const flatTokens = Array.from({ length: 3000 }, (_, idx) => `/K${idx} /Type /V${idx} /ObjStm`).join(" ");
    const pdf = wrapStreamPdf(`${flatTokens} /Filter /FlateDecode`, body);
    const started = performance.now();
    await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: false });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it.each(["ObjStm", "XRef"])(
    "fails closed on hidden %s stream dictionaries behind a non-name /Type decoy and literal string",
    async (kind) => {
      const body = deflateStages(encoder.encode("ok"), 1);
      const fields = kind === "XRef" ? "/Size 10 /W [1 2 1]" : "/N 1 /First 0";
      const inner = `<< /Foo /Type (stop) /Type /${kind} ${fields} /Filter /FlateDecode /Length ${body.byteLength} >>`;
      const pdf = concatBytes([encoder.encode(`%PDF-1.5\n<< /Outer ${inner} stream\n`), body, encoder.encode("\nendstream >>\n%%EOF\n")]);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({
        reason: expect.stringMatching(/^(too_complex|unreadable)$/),
      });
      expect(() => preflightPdfStructure(pdf, 20_000_000)).toThrow(/pdf_page_count_(too_complex|unreadable)/);
    },
  );

  it("accepts legitimate multi-ObjStm PDFs with thousands of indirect objects without exhausting Loop 2 budget", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    for (let i = 0; i < 2000; i++) {
      doc.context.register(doc.context.obj({ N: i }));
    }
    const bytes = await doc.save({ useObjectStreams: true });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: true });
  });

  it.each([
    "<< /X /Type >> stream",
    "<< /Type /X >> stream",
    "prefix\n<< /X /Type >> stream\nsuffix",
    "escaped \\( paren << /X /Type >> stream",
  ])("accepts valid PDFs whose literal strings contain %j", async (title) => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    doc.context.trailerInfo.Info = doc.context.register(doc.context.obj({ Title: PDFString.of(title) }));
    const bytes = await doc.save({ useObjectStreams: false });
    expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBe(1);
  });

  it.each([50, 200])("skips %i repeated inferred stream markers inside one bounded stream body without rescanning", async (count) => {
    const blocks = Array.from({ length: count }, () => "<< /X /Type >> stream\n").join("");
    const bytes = appendMinimalXref([encoder.encode(`%PDF-1.5\n<< /Outer 1\n${blocks}${"A".repeat(512 * 1024)}\nendstream >>\n`)]);
    const started = performance.now();
    expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("accepts an inferred stream dictionary without /Length when its body fits the scan budget", async () => {
    const bytes = appendMinimalXref([encoder.encode("%PDF-1.5\n<< /Outer << /X /Type >> stream\nhello\nendstream >>\n")]);
    expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it.each(["ObjStm", "XRef"])("accepts valid uncompressed stream text containing /Type /%s", async (kind) => {
    await runAsyncProperty({
      name: "uncompressed stream text markers are not treated as hidden streams",
      runs: 10,
      baseSeed: 0x0f1a_0094,
      generate: (rng) => ({ prefix: "x".repeat(rng.int(0, 64)), suffix: "y".repeat(rng.int(0, 64)) }),
      check: async ({ prefix, suffix }) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const body = encoder.encode(`${prefix}/Type /${kind}${suffix}`);
        doc.context.register(PDFRawStream.of(doc.context.obj({ Type: "EmbeddedFile", Length: body.byteLength }), body));
        const bytes = await doc.save({ useObjectStreams: false });
        expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
        await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
        const loaded = await PDFDocument.load(bytes);
        expect(loaded.getPageCount()).toBe(1);
      },
    });
  });

  it("accepts valid PDFs whose 1 MiB plain-text attachment contains standalone /Type /ObjStm text", async () => {
    await runAsyncProperty({
      name: "standalone attachment type markers keep dictionary lookups local",
      runs: 6,
      baseSeed: 0x0f1a_0098,
      generate: (rng) => ({ padLength: 1024 * 1024 - rng.int(0, 1024), gap: rng.int(1, 64) }),
      check: async ({ padLength, gap }) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const phrases = ["ObjStm text one", "ObjStm text two", "ObjStm text three"]
          .map((label) => `/Type /ObjStm ${label}`)
          .join(`\n${"B".repeat(gap)}\n`);
        const body = encoder.encode(`${"A".repeat(padLength)}\n${phrases}\n`);
        doc.context.register(PDFRawStream.of(doc.context.obj({ Type: "EmbeddedFile", Length: body.byteLength }), body));
        const bytes = await doc.save({ useObjectStreams: false });
        expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
        await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
        const loaded = await PDFDocument.load(bytes);
        expect(loaded.getPageCount()).toBe(1);
      },
    });
  });

  it("accepts valid PDFs whose 1 MiB plain-text attachment contains unmatched dictionary openers before /Type /ObjStm markers", async () => {
    await runAsyncProperty({
      name: "unmatched plain-text dictionary openers do not exhaust preflight budget",
      runs: 4,
      baseSeed: 0x0f1a_009b,
      generate: (rng) => ({
        lead: rng.int(0, 64),
        gap: rng.int(8, 256),
        padLength: 1024 * 1024 - rng.int(0, 2048),
        markerCount: rng.int(1, 3),
      }),
      check: async ({ lead, gap, padLength, markerCount }) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const markerText = Array.from({ length: markerCount }, (_, idx) => `/Type /ObjStm attachment line ${idx}`).join("\n");
        const body = encoder.encode(`${"P".repeat(lead)}<<\n${"Q".repeat(gap)}<<\n${"A".repeat(padLength)}\n${markerText}\n`);
        doc.context.register(PDFRawStream.of(doc.context.obj({ Type: "EmbeddedFile", Length: body.byteLength }), body));
        const bytes = await doc.save({ useObjectStreams: false });
        expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
        await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
        const loaded = await PDFDocument.load(bytes);
        expect(loaded.getPageCount()).toBe(1);
      },
    });
  });

  it.each([3, 6])("accepts an uncompressed stream whose long line begins with %i /Type comment prefixes", async (count) => {
    await runAsyncProperty({
      name: "stream body comment lookahead stays linear and bounded",
      runs: 6,
      baseSeed: 0x0f1a_0095 + count,
      generate: (rng) => ({
        markers: Array.from({ length: count }, (_, i) => `/Type %${i}`).join(""),
        padding: "A".repeat(rng.int(260_000, 360_000)),
        trailing: rng.pick(["\n", ""]),
      }),
      check: async ({ markers, padding, trailing }) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const body = encoder.encode(`${markers}${padding}${trailing}`);
        doc.context.register(PDFRawStream.of(doc.context.obj({ Length: body.byteLength }), body));
        const bytes = await doc.save({ useObjectStreams: false });
        expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: false });
        await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: false });
        const loaded = await PDFDocument.load(bytes);
        expect(loaded.getPageCount()).toBe(1);
      },
    });
  });
});

describe("parseTopLevelDict key-value pairing", () => {
  it("skips unknown key values including tracked names, refs, nested dicts, arrays, strings, and names over 64 bytes", () => {
    const longKey = `/${"K".repeat(80)}`;
    const longVal = `/${"V".repeat(80)}`;
    const dict = [
      "<<",
      "/A /Subtype",
      "/B /Type",
      "/C /Filter",
      "/Ref 12 0 R",
      "/Nested << /Filter /LZWDecode /Subtype /Image /Width 99999 >>",
      "/Arr [/Subtype /Image /Filter [/LZWDecode] << /Type /XRef >> (nested\\)text)]",
      "/Lit (\\( /Filter /LZWDecode \\))",
      "/Hex <48656c6c6f>",
      `${longKey} ${longVal}`,
      "/Scalar 3.14",
      "/Flag true",
      "/Filter [/FlateDecode /FlateDecode /FlateDecode]",
      "/Type /XObject",
      "/Subtype /Form",
      "/Length 42",
      ">>",
    ].join(" ");
    const bytes = encoder.encode(dict);
    const info = parseTopLevelDict(bytes, 0, bytes.length);
    expect(info.invalid).toBe(false);
    expect(info.filters).toEqual(["FlateDecode", "FlateDecode", "FlateDecode"]);
    expect(info.type).toBe("XObject");
    expect(info.subtype).toBe("Form");
    expect(info.length).toBe(42);
    expect(info.filterInvalid).toBe(false);
    expect(info.typeInvalid).toBe(false);
    expect(info.subtypeInvalid).toBe(false);
  });

  it.each(["/X /Subtype", "/X /Type", "/X /Filter", `/${"A".repeat(72)} /Subtype`])(
    "rejects a crafted 3-stage /FlateDecode inflation bomb hidden behind %s",
    async (decoyPair) => {
      const bomb = deflateStages(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 4 * 1024 * 1024), 3);
      const pdf = wrapStreamPdf(`${decoyPair} /Filter [/FlateDecode /FlateDecode /FlateDecode]`, bomb);
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
    },
  );

  it.each(["/X /Subtype", "/X /Type", "/X /Filter", "/Ref 9 0 R", `/${"B".repeat(72)} /Type`])(
    "rejects an oversized /Subtype /Image stream hidden behind %s",
    async (decoyPair) => {
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const pdf = wrapStreamPdf(
        `${decoyPair} /Type /XObject /Subtype /Image /Width ${INGEST_MAX_PDF_IMAGE_DIMENSION + 1} /Height 100 /Filter /DCTDecode`,
        fakeJpeg,
      );
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
      expect(() => preflightPdfStructure(pdf, 20_000_000)).toThrow("too_large");
    },
  );

  it("fails closed on malformed Stream, Image, XRef, and ObjStm dictionaries", async () => {
    const body = deflateStages(encoder.encode("ok"), 1);
    const wrapRaw = (dict: string) =>
      concatBytes([encoder.encode(`%PDF-1.5\n1 0 obj\n<< ${dict} >>\nstream\n`), body, encoder.encode("\nendstream\nendobj\n%%EOF\n")]);
    const malformedStreams = [
      `123 /Filter /FlateDecode /Length ${body.byteLength}`,
      `/Filter /FlateDecode /Length ${body.byteLength} /DanglingKey`,
      `/Arr [1 2 /Filter /FlateDecode /Length ${body.byteLength}`,
      `/Bad ] /Filter /FlateDecode /Length ${body.byteLength}`,
      `/Type /XObject /Subtype /Image /Width 10 /Height 10 /Filter /FlateDecode /Length ${body.byteLength} /Dangling`,
      `/Type /XRef /Size 10 /W [1 2 1] 999 /Filter /FlateDecode /Length ${body.byteLength}`,
    ];
    for (const dict of malformedStreams) {
      await expect(preflightPdfBytes(wrapRaw(dict), 20_000_000), dict).rejects.toMatchObject({ reason: "too_complex" });
    }
    const malformedObjStm = wrapRaw(`/Type /ObjStm /N 1 /First 0 999 /Filter /FlateDecode /Length ${body.byteLength}`);
    await expect(preflightPdfBytes(malformedObjStm, 20_000_000)).rejects.toMatchObject({ reason: "unreadable" });
  });

  it("keeps valid pdf-lib documents and unknown-key stream dictionaries passing all preflight entrypoints", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]).drawText("Key-value preflight check");
    const bytes = await doc.save({ useObjectStreams: true });
    expect(preflightPdfStructure(bytes, 20_000_000)).toEqual({ compressed: true });
    await expect(preflightEncryptedPdfStructure(bytes, 20_000_000)).resolves.toEqual({ compressed: true });
    await expect(preflightPdfBytes(bytes, 20_000_000)).resolves.toEqual({ compressed: true });

    const small = deflateStages(encoder.encode("BT (Hi) Tj ET"), 1);
    const benign = wrapStreamPdf(`/X /Subtype /Y /Type /Z 5 0 R /Long${"N".repeat(70)} /Val${"M".repeat(70)} /Filter /FlateDecode`, small);
    expect(preflightPdfStructure(benign, 20_000_000)).toEqual({ compressed: false });
    await expect(preflightPdfBytes(benign, 20_000_000)).resolves.toEqual({ compressed: false });
  });
});
