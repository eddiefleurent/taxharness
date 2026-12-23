import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import * as fc from "fast-check";
import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { FORM_SOURCES } from "../../src/export/acroform-packet-sources.js";
import {
  acroformToFiledPacket,
  MAX_ACROFORM_DEPTH,
  MAX_ACROFORM_FIELDS,
  MAX_ACROFORM_NAME_LENGTH,
  MAX_ACROFORM_TOTAL_TEXT_CHARS,
  MAX_ACROFORM_VALUE_LENGTH,
  MAX_SECOND_OPINION_PDF_BYTES,
} from "../../src/export/acroform-to-filed-packet.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { lazyPacketSourceLoaders } from "../../src/export/states/acroform-packet-lazy-sources.js";
import { AZ_140_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { INGEST_MAX_PDF_IMAGE_PIXELS, INGEST_MAX_PDF_STREAM_BYTES } from "../../src/security/pdf-preflight.js";
import { base, extract, filedPdf, realTemplates, wage } from "../helpers/filed-pdf-fixtures.js";

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function singleTextFieldPdf(t: PDFString | PDFHexString, v: PDFString | PDFHexString): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const leaf = doc.context.register(doc.context.obj({ FT: PDFName.of("Tx"), T: t, V: v }));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: [leaf] })));
  return doc.save();
}

const ACROFORM_PDF_HEADER = [
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
  "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
  "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
];

const rawAcroFormPdf = (...objects: string[]): Uint8Array =>
  ascii([...ACROFORM_PDF_HEADER, ...objects, "trailer << /Root 1 0 R >>", "%%EOF"].join("\n"));

const officialForms = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => name.endsWith(".pdf"))
        .map((name) => resolve(folder, name))
    : [];

describe("Second Opinion PDF preflight, bounds, and cycle safety", { timeout: 120_000 }, () => {
  it("rejects oversized PDFs exceeding MAX_SECOND_OPINION_PDF_BYTES before parsing", async () => {
    const header = ascii("%PDF-1.7\n");
    const oversized = new Uint8Array(MAX_SECOND_OPINION_PDF_BYTES + 1);
    oversized.set(header, 0);
    expect(await acroformToFiledPacket(oversized)).toEqual({ ok: false, error: "too_large" });
  });

  it("rejects FlateDecode decompression bombs and unsupported filter chains in preflight", async () => {
    const bomb = deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024));
    const bombPdf = concatBytes([
      ascii(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`),
      bomb,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    expect(await acroformToFiledPacket(bombPdf)).toEqual({ ok: false, error: "too_large" });

    const small = deflateSync(new Uint8Array(16));
    const complexPdf = concatBytes([
      ascii(
        `%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode] /Length ${small.length} >>\nstream\n`,
      ),
      small,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    expect(await acroformToFiledPacket(complexPdf)).toEqual({ ok: false, error: "too_complex" });
  });

  it("rejects cyclic /Kids, shared-node DAGs, and cyclic /Pages without hanging", async () => {
    const selfCycle = rawAcroFormPdf("4 0 obj << /Fields [5 0 R] >> endobj", "5 0 obj << /T (f1040) /Kids [5 0 R] >> endobj");
    expect(await acroformToFiledPacket(selfCycle)).toEqual({ ok: false, error: "too_complex" });

    const twoNodeCycle = rawAcroFormPdf(
      "4 0 obj << /Fields [5 0 R] >> endobj",
      "5 0 obj << /T (a) /Kids [6 0 R] >> endobj",
      "6 0 obj << /T (b) /Kids [5 0 R] >> endobj",
    );
    expect(await acroformToFiledPacket(twoNodeCycle)).toEqual({ ok: false, error: "too_complex" });

    const sharedDag = rawAcroFormPdf("4 0 obj << /Fields [5 0 R 5 0 R] >> endobj", "5 0 obj << /FT /Tx /T (f1040.foo) /V (100) >> endobj");
    expect(await acroformToFiledPacket(sharedDag)).toEqual({ ok: false, error: "too_complex" });

    const cyclicPages = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [2 0 R] /Count 1 >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(cyclicPages)).toEqual({ ok: false, error: "too_complex" });
  });

  it("handles cyclic /Parent pointers without recursing infinitely", async () => {
    const parentCycle = rawAcroFormPdf(
      "4 0 obj << /Fields [5 0 R] >> endobj",
      "5 0 obj << /FT /Tx /T (notes) /Parent 5 0 R /V (100) >> endobj",
    );
    expect(await acroformToFiledPacket(parentCycle)).toEqual({ ok: false, error: "no_recognized_fields" });
  });

  it("rejects AcroForm trees exceeding MAX_ACROFORM_DEPTH", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    let childRef = doc.context.register(doc.context.obj({ FT: PDFName.of("Tx"), T: "leaf", V: "100" }));
    for (let depth = 0; depth < MAX_ACROFORM_DEPTH; depth++) {
      childRef = doc.context.register(doc.context.obj({ T: `n${depth}`, Kids: [childRef] }));
    }
    const acroForm = doc.context.register(doc.context.obj({ Fields: [childRef] }));
    doc.catalog.set(PDFName.of("AcroForm"), acroForm);
    const bytes = await doc.save();
    expect(await acroformToFiledPacket(bytes)).toEqual({ ok: false, error: "too_complex" });
  });

  it("rejects AcroForm trees exceeding MAX_ACROFORM_FIELDS", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const leaf = doc.context.register(doc.context.obj({ FT: PDFName.of("Tx"), T: "x", V: "1" }));
    const refs = Array.from({ length: MAX_ACROFORM_FIELDS + 1 }, () => leaf);
    const acroForm = doc.context.register(doc.context.obj({ Fields: refs }));
    doc.catalog.set(PDFName.of("AcroForm"), acroForm);
    const bytes = await doc.save();
    expect(await acroformToFiledPacket(bytes)).toEqual({ ok: false, error: "too_large" });
  });

  it("rejects oversized /T names and allows valid UTF-16BE PDFHexString /T at the limit", async () => {
    expect(
      await acroformToFiledPacket(await singleTextFieldPdf(PDFString.of("a".repeat(MAX_ACROFORM_NAME_LENGTH + 1)), PDFString.of("100"))),
    ).toEqual({ ok: false, error: "too_large" });

    expect(
      await acroformToFiledPacket(
        await singleTextFieldPdf(PDFHexString.fromText("a".repeat(MAX_ACROFORM_NAME_LENGTH + 1)), PDFString.of("100")),
      ),
    ).toEqual({ ok: false, error: "too_large" });

    expect(
      await acroformToFiledPacket(
        await singleTextFieldPdf(PDFHexString.fromText("a".repeat(MAX_ACROFORM_NAME_LENGTH)), PDFString.of("100")),
      ),
    ).toEqual({ ok: false, error: "no_recognized_fields" });
  });

  it("rejects oversized /V values and allows valid UTF-16BE PDFHexString /V and whitespace-only /V", async () => {
    expect(
      await acroformToFiledPacket(await singleTextFieldPdf(PDFString.of("notes"), PDFString.of("v".repeat(MAX_ACROFORM_VALUE_LENGTH + 1)))),
    ).toEqual({ ok: false, error: "too_large" });

    expect(
      await acroformToFiledPacket(
        await singleTextFieldPdf(PDFString.of("notes"), PDFHexString.fromText("v".repeat(MAX_ACROFORM_VALUE_LENGTH + 1))),
      ),
    ).toEqual({ ok: false, error: "too_large" });

    expect(
      await acroformToFiledPacket(
        await singleTextFieldPdf(PDFString.of("notes"), PDFHexString.fromText("v".repeat(MAX_ACROFORM_VALUE_LENGTH))),
      ),
    ).toEqual({ ok: false, error: "no_recognized_fields" });

    expect(await acroformToFiledPacket(await singleTextFieldPdf(PDFString.of("notes"), PDFString.of("   \t\n  ")))).toEqual({
      ok: false,
      error: "flat_or_non_acroform",
    });
  });

  it("rejects inherited /T amplification across concatenated names and cumulative text budget", async () => {
    const concatOver = await PDFDocument.create();
    concatOver.addPage([200, 200]);
    const half = Math.floor(MAX_ACROFORM_NAME_LENGTH / 2) + 1;
    const child = concatOver.context.register(
      concatOver.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of("c".repeat(half)), V: PDFString.of("1") }),
    );
    const parent = concatOver.context.register(concatOver.context.obj({ T: PDFString.of("p".repeat(half)), Kids: [child] }));
    concatOver.catalog.set(PDFName.of("AcroForm"), concatOver.context.register(concatOver.context.obj({ Fields: [parent] })));
    expect(await acroformToFiledPacket(await concatOver.save())).toEqual({ ok: false, error: "too_large" });

    const largeInheritedT = await PDFDocument.create();
    largeInheritedT.addPage([200, 200]);
    const leaves2k = Array.from({ length: 2_000 }, (_, i) =>
      largeInheritedT.context.register(
        largeInheritedT.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of(`k${i}`), V: PDFString.of("1") }),
      ),
    );
    const hugeParent = largeInheritedT.context.register(
      largeInheritedT.context.obj({ T: PDFString.of("x".repeat(100_000)), Kids: leaves2k }),
    );
    largeInheritedT.catalog.set(
      PDFName.of("AcroForm"),
      largeInheritedT.context.register(largeInheritedT.context.obj({ Fields: [hugeParent] })),
    );
    expect(await acroformToFiledPacket(await largeInheritedT.save())).toEqual({ ok: false, error: "too_large" });

    const cumulativeT = await PDFDocument.create();
    cumulativeT.addPage([200, 200]);
    const prefixLen = MAX_ACROFORM_NAME_LENGTH - 16;
    const leafCount = Math.ceil(MAX_ACROFORM_TOTAL_TEXT_CHARS / prefixLen) + 1;
    const cumulativeLeaves = Array.from({ length: leafCount }, (_, i) =>
      cumulativeT.context.register(cumulativeT.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of(`f${i}`), V: PDFString.of("1") })),
    );
    const cumulativeParent = cumulativeT.context.register(
      cumulativeT.context.obj({ T: PDFString.of("p".repeat(prefixLen)), Kids: cumulativeLeaves }),
    );
    cumulativeT.catalog.set(PDFName.of("AcroForm"), cumulativeT.context.register(cumulativeT.context.obj({ Fields: [cumulativeParent] })));
    expect(await acroformToFiledPacket(await cumulativeT.save())).toEqual({ ok: false, error: "too_large" });
  });

  it("rejects inherited /V amplification across huge and cumulative text budgets", async () => {
    const hugeInheritedV = await PDFDocument.create();
    hugeInheritedV.addPage([200, 200]);
    const leaves500 = Array.from({ length: 500 }, (_, i) =>
      hugeInheritedV.context.register(hugeInheritedV.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of(`v${i}`) })),
    );
    const hugeVParent = hugeInheritedV.context.register(
      hugeInheritedV.context.obj({ T: PDFString.of("root"), V: PDFString.of("y".repeat(100_000)), Kids: leaves500 }),
    );
    hugeInheritedV.catalog.set(
      PDFName.of("AcroForm"),
      hugeInheritedV.context.register(hugeInheritedV.context.obj({ Fields: [hugeVParent] })),
    );
    expect(await acroformToFiledPacket(await hugeInheritedV.save())).toEqual({ ok: false, error: "too_large" });

    const cumulativeV = await PDFDocument.create();
    cumulativeV.addPage([200, 200]);
    const valueLen = MAX_ACROFORM_VALUE_LENGTH;
    const leafCount = Math.ceil(MAX_ACROFORM_TOTAL_TEXT_CHARS / valueLen) + 1;
    const cumulativeLeaves = Array.from({ length: leafCount }, (_, i) =>
      cumulativeV.context.register(cumulativeV.context.obj({ FT: PDFName.of("Tx"), T: PDFString.of(`c${i}`) })),
    );
    const cumulativeVParent = cumulativeV.context.register(
      cumulativeV.context.obj({ T: PDFString.of("root"), V: PDFString.of("z".repeat(valueLen)), Kids: cumulativeLeaves }),
    );
    cumulativeV.catalog.set(PDFName.of("AcroForm"), cumulativeV.context.register(cumulativeV.context.obj({ Fields: [cumulativeVParent] })));
    expect(await acroformToFiledPacket(await cumulativeV.save())).toEqual({ ok: false, error: "too_large" });
  });

  it("reads nested non-terminal AcroForm hierarchies and valid filled returns cleanly", async () => {
    const { pdf } = await filedPdf({ ...base, w2s: [wage(6_500_000)] });
    const extracted = await extract(pdf);
    expect(extracted.packet.lines.length).toBeGreaterThan(0);

    const f1040 = FORM_SOURCES.find((source) => source.key === "f1040");
    if (!f1040) throw new Error("f1040");
    const requiredFields = [...new Set(f1040.lines.flatMap((line) => [line.field, ...line.addends]))];

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 500_000 }), async (dollars) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const leafRefs = requiredFields.map((name) =>
          doc.context.register(
            doc.context.obj({
              FT: PDFName.of("Tx"),
              T: PDFString.of(name),
              V: PDFString.of(name === FORM_1040_FIELDS.line9TotalIncome ? String(dollars) : "0"),
            }),
          ),
        );
        const parentRef = doc.context.register(doc.context.obj({ T: PDFString.of("f1040"), Kids: leafRefs }));
        doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: [parentRef] })));
        const result = await acroformToFiledPacket(await doc.save());
        expect(result.ok).toBe(true);
        if (result.ok) {
          const line9 = result.packet.lines.find((line) => line.form === "Form 1040" && line.line === "9");
          expect(line9?.amountCents).toBe(dollars * 100);
        }
      }),
      { numRuns: 5 },
    );
  });

  it("does not load state or residency field maps when extracting a federal-only PDF", async () => {
    const { pdf } = await filedPdf({ ...base, w2s: [wage(6_500_000)] });
    const stateSpy = vi.spyOn(lazyPacketSourceLoaders, "loadStateFullYear");
    const residencySpy = vi.spyOn(lazyPacketSourceLoaders, "loadResidency");
    try {
      const result = await acroformToFiledPacket(pdf);
      expect(result.ok).toBe(true);
      expect(stateSpy).not.toHaveBeenCalled();
      expect(residencySpy).not.toHaveBeenCalled();
    } finally {
      stateSpy.mockRestore();
      residencySpy.mockRestore();
    }
  });

  it("destroys the pdf.js loading task when AbortSignal cancels an in-flight read", async () => {
    const { pdf } = await filedPdf({ ...base, w2s: [wage(6_500_000)] });
    const controller = new AbortController();
    let rejectPromise: ((err: Error) => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let destroyCalls = 0;

    let seenParams: unknown;
    const readPromise = acroformToFiledPacket(pdf, {
      signal: controller.signal,
      loadPdfJs: async () => ({
        getDocument: (params) => {
          seenParams = params;
          markStarted?.();
          return {
            promise: new Promise((_resolve, reject) => {
              rejectPromise = reject;
            }),
            destroy: async () => {
              destroyCalls++;
              rejectPromise?.(new Error("cancelled"));
            },
          };
        },
      }),
    });

    await started;
    controller.abort();
    const result = await readPromise;
    expect(result).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(destroyCalls).toBeGreaterThanOrEqual(1);
    expect(seenParams).toEqual({
      data: expect.any(Uint8Array),
      verbosity: 0,
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useWorkerFetch: false,
      disableFontFace: true,
      useSystemFonts: true,
      useWasm: false,
    });
  });

  it("handles indirect stream /Length refs and indirect /T and /V field strings without swallowing objects", async () => {
    const f1040 = FORM_SOURCES.find((source) => source.key === "f1040");
    if (!f1040) throw new Error("f1040");
    const requiredFields = [...new Set(f1040.lines.flatMap((line) => [line.field, ...line.addends]))];

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 500_000 }), async (dollars) => {
        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const lengthRef = doc.context.register(doc.context.obj(2));
        const stream = doc.context.stream(new Uint8Array([0x20, 0x20]), { Length: lengthRef });
        doc.context.register(stream);
        const leafRefs = requiredFields.map((name) => {
          const tRef = doc.context.register(PDFString.of(name));
          const vRef = doc.context.register(PDFString.of(name === FORM_1040_FIELDS.line9TotalIncome ? String(dollars) : "0"));
          return doc.context.register(doc.context.obj({ FT: PDFName.of("Tx"), T: tRef, V: vRef }));
        });
        const parentRef = doc.context.register(doc.context.obj({ T: PDFString.of("f1040"), Kids: leafRefs }));
        doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: [parentRef] })));
        const result = await acroformToFiledPacket(await doc.save({ useObjectStreams: false }));
        expect(result.ok).toBe(true);
        if (result.ok) {
          const line9 = result.packet.lines.find((line) => line.form === "Form 1040" && line.line === "9");
          expect(line9?.amountCents).toBe(dollars * 100);
        }
      }),
      { numRuns: 5 },
    );
  });

  it("decodes multi-stage FlateDecode /ObjStm streams and indirect /N and /First before pdf.js", async () => {
    const buildObjStmPdf = (
      entries: ReadonlyArray<readonly [number, string]>,
      opts: { filter?: string; stages?: number; indirectMeta?: boolean; corrupt?: boolean } = {},
    ) => {
      let header = "";
      let body = "";
      for (const [num, obj] of entries) {
        header += `${num} ${body.length} `;
        body += `${obj}\n`;
      }
      let streamBytes = ascii(`${header}${body}`);
      for (let s = 0; s < (opts.stages ?? 1); s++) streamBytes = new Uint8Array(deflateSync(streamBytes));
      if (opts.corrupt) streamBytes = new Uint8Array([0x78, 0x9c, 0xff, 0x00, 0xde, 0xad]);
      const meta = opts.indirectMeta ? "/N 20 0 R /First 21 0 R" : `/N ${entries.length} /First ${header.length}`;
      const extraObjs = opts.indirectMeta ? `20 0 obj ${entries.length} endobj\n21 0 obj ${header.length} endobj\n` : "";
      const filter = opts.filter ?? "/FlateDecode";
      return concatBytes([
        ascii(
          [
            "%PDF-1.5",
            "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
            "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
            "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
            `${extraObjs}10 0 obj << /Type /ObjStm ${meta} /Filter ${filter} /Length ${streamBytes.length} >>\nstream\n`,
          ].join("\n"),
        ),
        streamBytes,
        ascii("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"),
      ]);
    };

    const cyclicEntries: ReadonlyArray<readonly [number, string]> = [
      [4, "<< /Fields [5 0 R] >>"],
      [5, "<< /T (a) /Kids [5 0 R] >>"],
    ];

    const loadPdfJs = vi.fn();
    const multiStagePdf = buildObjStmPdf(cyclicEntries, { filter: "[/FlateDecode /Fl]", stages: 2 });
    expect(await acroformToFiledPacket(multiStagePdf, { loadPdfJs })).toEqual({ ok: false, error: "too_complex" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const indirectMetaPdf = buildObjStmPdf(cyclicEntries, { filter: "/FlateDecode", stages: 1, indirectMeta: true });
    expect(await acroformToFiledPacket(indirectMetaPdf, { loadPdfJs })).toEqual({ ok: false, error: "too_complex" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const corruptObjStmPdf = buildObjStmPdf(cyclicEntries, { filter: "/FlateDecode", corrupt: true });
    expect(await acroformToFiledPacket(corruptObjStmPdf, { loadPdfJs })).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(loadPdfJs).not.toHaveBeenCalled();
  });

  it("fails closed on unresolvable /Root or /AcroForm while keeping flat PDFs as flat_or_non_acroform", async () => {
    const loadPdfJs = vi.fn();
    const danglingRoot = ascii(
      [
        "%PDF-1.4",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "trailer << /Root 99 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(danglingRoot, { loadPdfJs })).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const missingTrailerRoot = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(missingTrailerRoot, { loadPdfJs })).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const danglingAcroForm = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 99 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(danglingAcroForm, { loadPdfJs })).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const flatDoc = await PDFDocument.create();
    flatDoc.addPage([200, 200]);
    expect(await acroformToFiledPacket(await flatDoc.save())).toEqual({ ok: false, error: "flat_or_non_acroform" });
  });

  it("traverses unnamed intermediate /Kids subtrees and preserves multi-widget terminal fields", async () => {
    const loadPdfJs = vi.fn();
    const unnamedCycle = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "4 0 obj << /Fields [5 0 R] >> endobj",
        "5 0 obj << /Kids [6 0 R] >> endobj",
        "6 0 obj << /Kids [5 0 R] >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(unnamedCycle, { loadPdfJs })).toEqual({ ok: false, error: "too_complex" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const deepUnnamed = await PDFDocument.create();
    deepUnnamed.addPage([200, 200]);
    let nodeRef = deepUnnamed.context.register(deepUnnamed.context.obj({ FT: PDFName.of("Tx"), T: "leaf", V: "100" }));
    for (let depth = 0; depth < MAX_ACROFORM_DEPTH; depth++) {
      nodeRef = deepUnnamed.context.register(deepUnnamed.context.obj({ Kids: [nodeRef] }));
    }
    deepUnnamed.catalog.set(PDFName.of("AcroForm"), deepUnnamed.context.register(deepUnnamed.context.obj({ Fields: [nodeRef] })));
    expect(await acroformToFiledPacket(await deepUnnamed.save(), { loadPdfJs })).toEqual({ ok: false, error: "too_complex" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const multiWidget = await PDFDocument.create();
    multiWidget.addPage([200, 200]);
    const widgets = Array.from({ length: 300 }, () =>
      multiWidget.context.register(multiWidget.context.obj({ Type: PDFName.of("Annot"), Subtype: PDFName.of("Widget") })),
    );
    const parentField = multiWidget.context.register(
      multiWidget.context.obj({
        FT: PDFName.of("Tx"),
        T: PDFString.of("notes"),
        V: PDFString.of("v".repeat(MAX_ACROFORM_VALUE_LENGTH)),
        Kids: widgets,
      }),
    );
    multiWidget.catalog.set(PDFName.of("AcroForm"), multiWidget.context.register(multiWidget.context.obj({ Fields: [parentField] })));
    expect(await acroformToFiledPacket(await multiWidget.save())).toEqual({ ok: false, error: "no_recognized_fields" });
  });

  it("enforces depth, count, and string-length bounds on inline field dictionaries", async () => {
    const loadPdfJs = vi.fn();
    const baseHeader = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
    ];
    const inlineOverValue = ascii(
      [
        ...baseHeader,
        `4 0 obj << /Fields [ << /FT /Tx /T (notes) /V (${"v".repeat(MAX_ACROFORM_VALUE_LENGTH + 1)}) >> ] >> endobj`,
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await acroformToFiledPacket(inlineOverValue, { loadPdfJs })).toEqual({ ok: false, error: "too_large" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    let nestedInline = "<< /FT /Tx /T (leaf) /V (1) >>";
    for (let depth = 0; depth < MAX_ACROFORM_DEPTH; depth++) nestedInline = `<< /Kids [ ${nestedInline} ] >>`;
    const inlineOverDepth = ascii(
      [...baseHeader, `4 0 obj << /Fields [ ${nestedInline} ] >> endobj`, "trailer << /Root 1 0 R >>", "%%EOF"].join("\n"),
    );
    expect(await acroformToFiledPacket(inlineOverDepth, { loadPdfJs })).toEqual({ ok: false, error: "too_complex" });
    expect(loadPdfJs).not.toHaveBeenCalled();

    const manyInline = Array.from({ length: MAX_ACROFORM_FIELDS + 1 }, () => "<< /FT /Tx /T (x) /V (1) >>").join(" ");
    const inlineOverCount = ascii(
      [...baseHeader, `4 0 obj << /Fields [ ${manyInline} ] >> endobj`, "trailer << /Root 1 0 R >>", "%%EOF"].join("\n"),
    );
    expect(await acroformToFiledPacket(inlineOverCount, { loadPdfJs })).toEqual({ ok: false, error: "too_large" });
    expect(loadPdfJs).not.toHaveBeenCalled();
  });

  const az140Path = resolve("assets/forms/2025/states/az_140.pdf");
  it.skipIf(!realTemplates || !existsSync(az140Path))(
    "reads pinned 2025 Arizona Form 140 PDFs within MAX_ACROFORM_NAME_LENGTH",
    async () => {
      const doc = await PDFDocument.load(new Uint8Array(readFileSync(az140Path)), { ignoreEncryption: true });
      const form = doc.getForm();
      form.getTextField(AZ_140_FIELDS.federalAgi).setText("85000");
      form.getTextField(AZ_140_FIELDS.taxableIncome).setText("70000");
      form.getTextField(AZ_140_FIELDS.tax).setText("1750");
      const result = await acroformToFiledPacket(await doc.save());
      expect(result.ok).toBe(true);
      if (result.ok) {
        const azLines = new Map(result.packet.lines.filter((line) => line.state === "AZ").map((line) => [line.line, line.amountCents]));
        expect(azLines.get("1")).toBe(8_500_000);
        expect(azLines.get("3")).toBe(7_000_000);
        expect(azLines.get("4")).toBe(175_000);
      }
    },
  );

  it.skipIf(!realTemplates)("keeps every field name across pinned 2025 templates within MAX_ACROFORM_NAME_LENGTH", async () => {
    const pdfPaths = [...officialForms(resolve("assets/forms/2025")), ...officialForms(resolve("assets/forms/2025/states"))];
    expect(pdfPaths.length).toBeGreaterThan(0);
    const oversized: string[] = [];
    for (const path of pdfPaths) {
      const doc = await PDFDocument.load(new Uint8Array(readFileSync(path)), { ignoreEncryption: true });
      for (const field of doc.getForm().getFields()) {
        const name = field.getName();
        if (name.length > MAX_ACROFORM_NAME_LENGTH) {
          oversized.push(`${path.slice(path.lastIndexOf("/") + 1)}: ${name.length} chars`);
        }
      }
    }
    expect(oversized).toEqual([]);
  });
});
