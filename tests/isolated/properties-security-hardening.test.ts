import { createDeflate, deflateSync, constants as zlibConstants } from "node:zlib";
import { PDF } from "@libpdf/core";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODEL_PRICING,
  estimateCostUsd,
  FALLBACK_CALL_COST_USD,
  FALLBACK_MODEL_PRICE,
  parseUsage,
} from "../../src/ai/telemetry.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { IngestPageLimitError } from "../../src/pipeline/types.js";
import { PAGE_BREAK_PATTERN } from "../../src/security/document-format.js";
import {
  countPdfPagesAsync,
  countTextPages,
  estimatePagesAsync,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_XREF_ENTRIES,
  INGEST_MAX_PDF_XREF_WIDTH,
  PdfPageCountError,
  preflightPdfBytes,
} from "../../src/security/limits.js";
import {
  INGEST_MAX_PDF_IMAGE_DIMENSION,
  INGEST_MAX_PDF_IMAGE_PIXELS,
  INGEST_MAX_PDF_STREAMS,
  INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS,
} from "../../src/security/pdf-preflight.js";
import { unlockLocalPdf } from "../../src/security/pdf-unlock.js";
import { photoPage } from "../../src/ui/upload/photo-page.js";
import { appendMinimalXref, ascii, concatBytes, decoyPreflightCase, encodeAscii85, encodeAsciiHex } from "../helpers/hardening-harness.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

describe("PDF preflight XRef, stream, header, and page size bounds", () => {
  it("Property H2: crafted XRef Size, Index, W, and escaped XRef names fail closed before pdf-lib parses", async () => {
    await runAsyncProperty({
      name: "pdf xref structural bounds",
      runs: 12,
      baseSeed: 0x5ec0_0003,
      generate: (rng) => ({
        kind: rng.pick(["huge_size", "huge_index", "huge_w", "zero_w", "escaped_xref"] as const),
        extra: rng.int(1, 50_000),
      }),
      check: async ({ kind, extra }) => {
        const stream = deflateSync(new Uint8Array(8));
        const dict =
          kind === "huge_size"
            ? `<< /Type /XRef /Size ${INGEST_MAX_PDF_XREF_ENTRIES + extra} /W [0 0 0] /Filter /FlateDecode /Length ${stream.length} >>`
            : kind === "huge_index"
              ? `<< /Type /XRef /Size 10 /Index [0 ${INGEST_MAX_PDF_XREF_ENTRIES + extra}] /W [0 0 0] /Filter /FlateDecode /Length ${stream.length} >>`
              : kind === "huge_w"
                ? `<< /Type /XRef /Size 10 /W [1 ${INGEST_MAX_PDF_XREF_WIDTH + 1 + (extra % 8)} 1] /Filter /FlateDecode /Length ${stream.length} >>`
                : kind === "zero_w"
                  ? `<< /Type /XRef /Size 50 /W [0 0 0] /Filter /FlateDecode /Length ${stream.length} >>`
                  : `<< /Type /#58Ref /Size ${INGEST_MAX_PDF_XREF_ENTRIES + extra} /W [1 2 1] /Filter /FlateDecode /Length ${stream.length} >>`;
        const pdf = concatBytes([ascii(`%PDF-1.5\n1 0 obj\n${dict}\nstream\n`), stream, ascii("\nendstream\nendobj\n%%EOF\n")]);

        await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_complex" });
        await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
      },
    });
  });

  it("Property H2b: unmeasurable compressed streams and shifted PDF headers fail closed", async () => {
    await runAsyncProperty({
      name: "pdf unmeasurable stream and header offset",
      runs: 8,
      baseSeed: 0x5ec0_0004,
      generate: (rng) => ({ escaped: rng.bool(), padding: 1025 + rng.int(0, 512) }),
      check: async ({ escaped, padding }) => {
        const typeName = escaped ? "/Obj#53tm" : "/ObjStm";
        const corruptStreamPdf = appendMinimalXref([
          `%PDF-1.5\n1 0 obj\n<< /Type ${typeName} /N 1 /First 0 /Filter /FlateDecode /Length 9 >>\nstream\nnot-zlib!\nendstream\nendobj\n`,
        ]);
        await expect(countPdfPagesAsync(corruptStreamPdf)).rejects.toBeInstanceOf(PdfPageCountError);
        await expect(countPdfPagesAsync(corruptStreamPdf)).rejects.toMatchObject({ reason: "unreadable" });
        await expect(openNativePdf(corruptStreamPdf, 10)).rejects.toMatchObject({ reason: "unreadable" });

        const doc = await PDFDocument.create();
        doc.addPage([200, 200]);
        const validBytes = await doc.save();
        const shifted = concatBytes([new Uint8Array(padding).fill(0x20), validBytes]);
        await expect(countPdfPagesAsync(shifted)).rejects.toMatchObject({ reason: "unreadable" });
        await expect(openNativePdf(shifted, 10)).rejects.toMatchObject({ reason: "unreadable" });
      },
    });
  });

  it("Property H2c: openNativePdf bounds copied single-page PDF byte size before base64 encoding", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 600]);
    page.drawText("Form W-2 Wage and Tax Statement");
    const bytes = await doc.save();

    const okDoc = await openNativePdf(bytes, 10, bytes.byteLength + 4096);
    const dataUrl = await okDoc.pageUrl(0);
    expect(dataUrl.startsWith("data:application/pdf;base64,")).toBe(true);

    const cappedDoc = await openNativePdf(bytes, 10, 64);
    await expect(cappedDoc.pageUrl(0)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("Property H2d: string literals with (>>), nested parens, or decoy << cannot hide /Filter or /Size from preflight", async () => {
    const bomb = deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024));
    const cases = [
      `<< /Note (>>) /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>`,
      `<< /Type /ObjStm /Note (a \\( (>>) \\) \\\\) /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>`,
      `<< /Filter /FlateDecode /Note (decoy <<) /Type /ObjStm /N 1 /First 0 /Length ${bomb.length} >>`,
      `<< /Type /ObjStm % >>\n /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>`,
    ];
    for (const dict of cases) {
      const pdf = appendMinimalXref([ascii(`%PDF-1.5\n1 0 obj\n${dict}\nstream\n`), bomb, ascii("\nendstream\nendobj\n")]);
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_large" });
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_large" });
    }

    const small = deflateSync(new Uint8Array(8));
    const xrefWithLiteral = concatBytes([
      ascii(
        `%PDF-1.5\n1 0 obj\n<< /Type /XRef /Note (>>) /Size ${INGEST_MAX_PDF_XREF_ENTRIES + 5} /W [1 2 1] /Filter /FlateDecode /Length ${small.length} >>\nstream\n`,
      ),
      small,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    await expect(countPdfPagesAsync(xrefWithLiteral)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(openNativePdf(xrefWithLiteral, 10)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("Property H2e: decoy % stream comments, invalid stream EOLs, and malformed ObjStm dicts fail closed", async () => {
    const bomb = deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024));
    const decoyCommentBomb = appendMinimalXref([
      ascii(
        `%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>\n% stream\n% decoy\n% endstream\nstream\n`,
      ),
      bomb,
      ascii("\nendstream\nendobj\n"),
    ]);
    await expect(countPdfPagesAsync(decoyCommentBomb)).rejects.toMatchObject({ reason: "too_large" });
    await expect(openNativePdf(decoyCommentBomb, 10)).rejects.toMatchObject({ reason: "too_large" });

    const invalidCases = [
      `%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 >>\nstream\rabc\nendstream\nendobj\n%%EOF\n`,
      `%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 >>\nstream abc\nendstream\nendobj\n%%EOF\n`,
      `%PDF-1.5\n1 0 obj\n/Type /ObjStm\nstream\nabc\nendstream\nendobj\n%%EOF\n`,
      `%PDF-1.5\n1 0 obj\n<< /Note (unterminated /Type /ObjStm >>\nstream\nabc\nendstream\nendobj\n%%EOF\n`,
    ];
    for (const raw of invalidCases) {
      const pdf = ascii(raw);
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "unreadable" });
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "unreadable" });
    }
  });

  it("Property H2f: chained deflate bombs and indirect, unsupported, or overly deep /Filter values fail closed", async () => {
    const doubleBomb = deflateSync(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
    for (const filterExpr of ["[/FlateDecode /FlateDecode]", "[/Fl /FlateDecode]"]) {
      const pdf = appendMinimalXref([
        ascii(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter ${filterExpr} /Length ${doubleBomb.length} >>\nstream\n`),
        doubleBomb,
        ascii("\nendstream\nendobj\n"),
      ]);
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_large" });
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_large" });
    }

    const small = deflateSync(new Uint8Array(16));
    const rejectedFilters = [
      "/Filter 9 0 R",
      "/Filter [/FlateDecode 9 0 R]",
      "/Filter /ASCIIHexDecode",
      "/Filter [/FlateDecode /ASCII85Decode]",
      "/Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode]",
      "/Filter /FlateDecode /Filter /FlateDecode",
    ];
    for (const filterClause of rejectedFilters) {
      const pdf = concatBytes([
        ascii(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 ${filterClause} /Length ${small.length} >>\nstream\n`),
        small,
        ascii("\nendstream\nendobj\n%%EOF\n"),
      ]);
      await expect(countPdfPagesAsync(pdf), filterClause).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10), filterClause).rejects.toMatchObject({ reason: "too_complex" });
    }
  });

  it("Property H2g: valid multi-stage deflate, /Fl, /Filter [], hex strings, and escaped-paren metadata pass preflight", async () => {
    const doubleSmall = deflateSync(deflateSync(ascii("1 0 << /Type /Catalog >>")));
    const validPreflightCases = [
      appendMinimalXref([
        ascii(
          `%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /Note (a \\( (>>) \\) \\\\) /ID <ABCD>/Filter [/FlateDecode /Fl] /Length ${doubleSmall.length} >>\r\nstream\r\n`,
        ),
        doubleSmall,
        ascii("\r\nendstream\r\nendobj\n"),
      ]),
      appendMinimalXref([`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /Filter [] /ID <ABCD>>>\nstream\n1 0 << >>\nendstream\nendobj\n`]),
    ];
    for (const pdf of validPreflightCases) {
      await expect(preflightPdfBytes(pdf, 1_000_000)).resolves.toEqual({ compressed: true });
    }

    const doc = await PDFDocument.create();
    doc.setTitle("Report (a (>>) \\) <<)");
    doc.addPage([300, 400]).drawText("Valid escaped title");
    const validBytes = await doc.save();
    expect(await countPdfPagesAsync(validBytes)).toBe(1);
    const opened = await openNativePdf(validBytes, 10);
    expect(opened.pageCount).toBe(1);
  });

  it("Property H2h: indirect /Type streams, indirect /Length resolution, and embedded literal endstream bombs fail closed", async () => {
    const bomb = deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024));
    const small = deflateSync(new Uint8Array(16));
    const indirectObjStmBomb = concatBytes([
      ascii(
        `%PDF-1.5\n1 0 obj\n/ObjStm\nendobj\n2 0 obj\n<< /Type 1 0 R /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`,
      ),
      bomb,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    const indirectXRef = concatBytes([
      ascii(
        `%PDF-1.5\n1 0 obj\n/XRef\nendobj\n2 0 obj\n<< /Type 1 0 R /Size 10 /W [1 2 1] /Filter /FlateDecode /Length ${small.length} >>\nstream\n`,
      ),
      small,
      ascii("\nendstream\nendobj\n%%EOF\n"),
    ]);
    const indirectLengthObjStm = appendMinimalXref([
      ascii(
        `%PDF-1.5\n9 0 obj\n${small.length}\nendobj\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length 9 0 R >>\nstream\n`,
      ),
      small,
      ascii("\nendstream\nendobj\n"),
    ]);
    for (const pdf of [indirectObjStmBomb, indirectXRef]) {
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
    }
    await expect(preflightPdfBytes(indirectLengthObjStm, 20_000_000)).resolves.toEqual({ compressed: true });
    await expect(countPdfPagesAsync(indirectLengthObjStm)).rejects.toBeInstanceOf(PdfPageCountError);
    await expect(openNativePdf(indirectLengthObjStm, 10)).rejects.toBeInstanceOf(PdfPageCountError);

    const embeddedEndstreamBomb = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      const def = createDeflate({ level: 0 });
      const chunks: Uint8Array[] = [];
      def.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      def.on("error", reject);
      def.on("end", () => resolve(concatBytes(chunks)));
      def.write(ascii("endstream"));
      def.flush(zlibConstants.Z_SYNC_FLUSH, () => {
        def.params(9, zlibConstants.Z_DEFAULT_STRATEGY, () => def.end(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
      });
    });
    expect(Buffer.from(embeddedEndstreamBomb).includes(ascii("endstream"))).toBe(true);
    const embeddedEndstreamPdf = appendMinimalXref([
      ascii(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${embeddedEndstreamBomb.length} >>\nstream\n`),
      embeddedEndstreamBomb,
      ascii("\nendstream\nendobj\n"),
    ]);
    await expect(countPdfPagesAsync(embeddedEndstreamPdf)).rejects.toMatchObject({ reason: "too_large" });
    await expect(openNativePdf(embeddedEndstreamPdf, 10)).rejects.toMatchObject({ reason: "too_large" });

    const benignIndirectTypeMeta = appendMinimalXref(
      [
        "%PDF-1.4\n% /Type 1 0 R\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Note (/Type 1 0 R) /Extra << /Type 1 0 R >> >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      ],
      "/Root 1 0 R",
    );
    expect(await countPdfPagesAsync(benignIndirectTypeMeta)).toBe(1);
    expect((await openNativePdf(benignIndirectTypeMeta, 10)).pageCount).toBe(1);
  });

  it("Property H2i: openNativePdf rejects cyclic /Kids, shared-node DAG page trees, and over-limit page counts before getPages()", async () => {
    const cyclicPdf = ascii(
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R] /Count 1 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
    );
    const dagPdf = ascii(
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R 3 0 R] /Count 2 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
    );
    for (const pdf of [cyclicPdf, dagPdf]) {
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_complex" });
    }
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.addPage([200, 200]);
    await expect(openNativePdf(await doc.save(), 1)).rejects.toBeInstanceOf(IngestPageLimitError);
  });

  it("Property H2j: decoy comment /ObjStm spans and literal-string dicts cannot hide compressed bombs or invalid structures", async () => {
    const bomb = deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024));
    const small = deflateSync(new Uint8Array(16));
    let run = 0;
    await runAsyncProperty({
      name: "pdf decoy span fail closed",
      runs: 10,
      baseSeed: 0x5ec0_000a,
      generate: (rng) => ({ run: run++, extra: rng.int(1, 50_000) }),
      check: async ({ run: idx, extra }) => {
        const { kind, pdf, reason } = decoyPreflightCase(idx, bomb, small, INGEST_MAX_PDF_XREF_ENTRIES + extra);
        await expect(preflightPdfBytes(pdf, 20_000_000), kind).rejects.toMatchObject({ reason });
        await expect(countPdfPagesAsync(pdf), kind).rejects.toMatchObject({ reason });
        await expect(openNativePdf(pdf, 10), kind).rejects.toMatchObject({ reason });
      },
    });
    const compressedDoc = await PDFDocument.create();
    compressedDoc.addPage([300, 400]).drawText("Valid compressed object stream PDF");
    const compressedBytes = await compressedDoc.save({ useObjectStreams: true });
    await expect(preflightPdfBytes(compressedBytes, 20_000_000)).resolves.toEqual({ compressed: true });
    expect(await countPdfPagesAsync(compressedBytes)).toBe(1);
    expect((await openNativePdf(compressedBytes, 10)).pageCount).toBe(1);
  });

  it("Property H2k: /Contents, Form /XObject, font, and stacked ASCII85/ASCIIHex + FlateDecode stream bombs fail closed", async () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
    const small = new Uint8Array(deflateSync(ascii("BT (W-2) Tj ET")));
    const fiveStage = (() => {
      let cur: Uint8Array = ascii("BT (Hi) Tj ET");
      for (let i = 0; i < 5; i++) cur = new Uint8Array(deflateSync(cur));
      return cur;
    })();
    const wrapStream = (dict: string, body: Uint8Array) =>
      appendMinimalXref([
        ascii(`%PDF-1.4\n1 0 obj\n<< ${dict} /Length ${body.byteLength} >>\nstream\n`),
        body,
        ascii("\nendstream\nendobj\n"),
      ]);

    const sampled = wrapStream("/FunctionType 0 /Size [255] /Filter /FlateDecode", concatBytes([small, ascii("\n")]));
    await expect(preflightPdfBytes(sampled, 20_000_000)).resolves.toEqual({ compressed: false });
    const corrupt = wrapStream("/Filter /FlateDecode", ascii("invalid"));
    await expect(preflightPdfBytes(corrupt, 20_000_000)).rejects.toMatchObject({ reason: "unreadable" });
    const tooComplexCases = [
      wrapStream("/Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode]", fiveStage),
      wrapStream("/Filter /LZWDecode", small),
      wrapStream("/Filter /RunLengthDecode", small),
      wrapStream("/Subtype 9 0 R /Filter /FlateDecode", small),
    ];
    for (const pdf of tooComplexCases) {
      await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    }

    const tooLargeCases = [
      wrapStream("/Filter /FlateDecode", bomb),
      wrapStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode", bomb),
      wrapStream("/Length1 100 /Filter /FlateDecode", bomb),
      wrapStream("/Filter [/ASCII85Decode /FlateDecode]", encodeAscii85(bomb)),
      wrapStream("/Filter [/A85 /Fl]", encodeAscii85(bomb)),
      wrapStream("/Filter [/ASCIIHexDecode /FlateDecode]", encodeAsciiHex(bomb)),
      wrapStream("/Filter [/AHx /FlateDecode]", encodeAsciiHex(bomb)),
      wrapStream("/Filter /ASCII85Decode", concatBytes([new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES / 4 + 64).fill(0x7a), ascii("~>")])),
    ];
    for (const pdf of tooLargeCases) {
      await expect(preflightPdfBytes(pdf, 25_000_000)).rejects.toMatchObject({ reason: "too_large" });
    }

    const validStacked = wrapStream("/Filter [/ASCII85Decode /FlateDecode]", encodeAscii85(small));
    await expect(preflightPdfBytes(validStacked, 20_000_000)).resolves.toEqual({ compressed: false });
    const validHex = wrapStream("/Filter [/ASCIIHexDecode /FlateDecode]", encodeAsciiHex(small));
    await expect(preflightPdfBytes(validHex, 20_000_000)).resolves.toEqual({ compressed: false });

    const manyStreams = ascii(
      `%PDF-1.4\n${Array.from({ length: INGEST_MAX_PDF_STREAMS + 1 }, (_, i) => `${i + 1} 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n`).join("")}%%EOF\n`,
    );
    await expect(preflightPdfBytes(manyStreams, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("Property H2l: /Subtype /Image dimension bounds, valid DCTDecode scans, and encrypted unlock preflight", async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const imagePdf = (dict: string, body: Uint8Array = fakeJpeg, extraObjs = "") =>
      appendMinimalXref([
        ascii(`%PDF-1.4\n${extraObjs}1 0 obj\n<< /Type /XObject /Subtype /Image ${dict} /Length ${body.byteLength} >>\nstream\n`),
        body,
        ascii("\nendstream\nendobj\n"),
      ]);

    const bomb33 = new Uint8Array(deflateSync(new Uint8Array(33 * 1024 * 1024)));
    for (const [body, filterObj] of [
      [bomb33, "/FlateDecode"],
      [encodeAscii85(bomb33), "[/ASCII85Decode /FlateDecode]"],
    ] as const) {
      await expect(
        preflightPdfBytes(imagePdf("/Width 1 /Height 1 /Filter 9 0 R", body, `9 0 obj\n${filterObj}\nendobj\n`), 25_000_000),
      ).rejects.toMatchObject({ reason: "too_large" });
    }
    for (const [body, filterObj] of [
      [fakeJpeg, "/DCTDecode"],
      [encodeAscii85(fakeJpeg), "[/ASCII85Decode /DCTDecode]"],
    ] as const) {
      await expect(
        preflightPdfBytes(imagePdf("/Width 1600 /Height 1200 /Filter 9 0 R", body, `9 0 obj\n${filterObj}\nendobj\n`), 25_000_000),
      ).resolves.toEqual({ compressed: false });
    }
    for (const f of ["/LZWDecode", "[/DCTDecode /FlateDecode]", "[/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode]"]) {
      await expect(
        preflightPdfBytes(imagePdf("/Width 100 /Height 100 /Filter 9 0 R", fakeJpeg, `9 0 obj\n${f}\nendobj\n`), 25_000_000),
        f,
      ).rejects.toMatchObject({ reason: "too_complex" });
    }
    const overAxis = imagePdf(`/Width ${INGEST_MAX_PDF_IMAGE_DIMENSION + 1} /Height 100 /Filter /DCTDecode`);
    const overPixels = imagePdf(`/Width 10000 /Height ${Math.ceil(INGEST_MAX_PDF_IMAGE_PIXELS / 10000) + 1} /Filter /DCTDecode`);
    const indirectOverAxis = imagePdf(
      "/Width 9 0 R /Height 100 /Filter /DCTDecode",
      fakeJpeg,
      `9 0 obj\n${INGEST_MAX_PDF_IMAGE_DIMENSION + 1}\nendobj\n`,
    );
    const multiImagePdf = (dims: ReadonlyArray<readonly [number, number]>) =>
      appendMinimalXref([
        ascii("%PDF-1.4\n"),
        ...dims.flatMap(([w, h], i) => [
          ascii(
            `${i + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /Filter /DCTDecode /Length ${fakeJpeg.byteLength} >>\nstream\n`,
          ),
          fakeJpeg,
          ascii("\nendstream\nendobj\n"),
        ]),
      ]);
    const maxTiles = Math.floor(INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS / 4_000_000);
    const tiles = Array.from({ length: maxTiles }, () => [2000, 2000] as const);
    await expect(preflightPdfBytes(multiImagePdf(tiles), 25_000_000)).resolves.toEqual({ compressed: false });
    for (const pdf of [overAxis, overPixels, indirectOverAxis, multiImagePdf([...tiles, [1, 1]])]) {
      await expect(preflightPdfBytes(pdf, 25_000_000)).rejects.toMatchObject({ reason: "too_large" });
    }
    for (const badDict of [
      "/Width 0 /Height 100 /Filter /DCTDecode",
      "/Width 100 /Width 200 /Height 100 /Filter /DCTDecode",
      "/Width 100 /Height /Bad /Filter /DCTDecode",
      "/Width 100 /Height 100 /Filter [/DCTDecode /FlateDecode]",
    ]) {
      await expect(preflightPdfBytes(imagePdf(badDict), 25_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    }

    const photoBytes = new Uint8Array(await photoPage(fakeJpeg, 1600, 1200).arrayBuffer());
    await expect(preflightPdfBytes(photoBytes, 25_000_000)).resolves.toEqual({ compressed: false });
    const largeScanBody = new Uint8Array(17 * 1024 * 1024);
    largeScanBody[0] = 0xff;
    largeScanBody[1] = 0xd8;
    const largeScanPdf = imagePdf("/Width 4000 /Height 5000 /Filter /DCTDecode", largeScanBody);
    await expect(preflightPdfBytes(largeScanPdf, 25 * 1024 * 1024)).resolves.toEqual({ compressed: false });

    const bomb = new Uint8Array(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
    const bombDoc = await PDFDocument.create();
    const page = bombDoc.addPage([200, 200]);
    const rawBomb = bombDoc.context.stream(bomb, { Filter: bombDoc.context.obj("FlateDecode"), Length: bomb.byteLength });
    page.node.set(bombDoc.context.obj("Contents"), bombDoc.context.register(rawBomb));
    const plainBombBytes = await bombDoc.save({ useObjectStreams: false });
    const encBomb = await PDF.load(plainBombBytes);
    encBomb.setProtection({ userPassword: "pw", ownerPassword: "ow" });
    const lockedBomb = await encBomb.save();
    expect(await unlockLocalPdf(lockedBomb, async () => "pw", 20_000_000)).toEqual({ kind: "unsupported" });

    const cleanDoc = await PDFDocument.create();
    cleanDoc.addPage([200, 200]).drawText("Clean W-2");
    const encClean = await PDF.load(await cleanDoc.save({ useObjectStreams: false }));
    encClean.setProtection({ userPassword: "pw", ownerPassword: "ow" });
    const unlocked = await unlockLocalPdf(await encClean.save(), async () => "pw", 20_000_000);
    expect(unlocked.kind).toBe("unlocked");
  });
});

describe("AI telemetry fail-safe spend reserve", () => {
  it("Property H4: missing pricing or missing usage never records $0 for a model call", () => {
    runProperty({
      name: "telemetry fail-safe cost reserve",
      runs: 80,
      baseSeed: 0x5ec0_0007,
      generate: (rng) => ({
        unknownModel: `vendor/unpriced-${rng.int(1, 999)}`,
        knownModel: rng.pick(Object.keys(DEFAULT_MODEL_PRICING)),
        promptTokens: rng.int(0, 100_000),
        completionTokens: rng.int(0, 20_000),
      }),
      check: ({ unknownModel, knownModel, promptTokens, completionTokens }) => {
        const missingUsage = parseUsage({});
        const unknownNoUsage = estimateCostUsd(unknownModel, missingUsage);
        expect(unknownNoUsage).toEqual({ costUsd: FALLBACK_CALL_COST_USD, reported: false });
        expect(unknownNoUsage.costUsd).toBeGreaterThan(0);

        const knownNoUsage = estimateCostUsd(knownModel, missingUsage);
        expect(knownNoUsage).toEqual({ costUsd: FALLBACK_CALL_COST_USD, reported: false });
        expect(knownNoUsage.costUsd).toBeGreaterThan(0);

        const unknownWithTokens = estimateCostUsd(
          unknownModel,
          parseUsage({ prompt_tokens: promptTokens, completion_tokens: completionTokens }),
        );
        const expectedTokenCost =
          (promptTokens * FALLBACK_MODEL_PRICE.inputPerMTok + completionTokens * FALLBACK_MODEL_PRICE.outputPerMTok) / 1_000_000;
        expect(unknownWithTokens.reported).toBe(false);
        expect(unknownWithTokens.costUsd).toBe(Math.max(expectedTokenCost, FALLBACK_CALL_COST_USD));
        expect(unknownWithTokens.costUsd).toBeGreaterThan(0);

        const reported = estimateCostUsd(unknownModel, parseUsage({ cost: 0.0123 }));
        expect(reported).toEqual({ costUsd: 0.0123, reported: true });
      },
    });
  });
});

const EXPECTED_PAGE_BREAK_PATTERN = String.raw`\f|(?:\r?\n){2}---[ \t]*(?:Page[ \t]*\d+[ \t]*)?---(?:\r?\n){2,}`;

describe("Text page counting linear scanner and parity", () => {
  it("Property H5: countTextPages matches PAGE_BREAK_PATTERN across form-feeds, LF/CRLF delimiters, trailing newlines, and standalone CR", () => {
    const encoder = new TextEncoder();
    expect(PAGE_BREAK_PATTERN).toBe(EXPECTED_PAGE_BREAK_PATTERN);
    const regex = new RegExp(EXPECTED_PAGE_BREAK_PATTERN);

    expect(countTextPages(encoder.encode(""))).toBe(1);
    expect(countTextPages(encoder.encode("one page\nstill one page\r\nand more"))).toBe(1);
    expect(countTextPages(encoder.encode("p1\fp2\fp3"))).toBe(3);
    expect(countTextPages(encoder.encode("p1\n\n--- Page 2 ---\n\np2\r\n\r\n---\tPage 3\t---\r\n\r\np3"))).toBe(3);
    expect(countTextPages(encoder.encode("p1\n\n---\n\n\n\n--- ---\n\np2"))).toBe(2);
    expect(countTextPages(encoder.encode("p1\n\n--- ---\n\n\n\n--- ---\n\np2"))).toBe(2);
    expect(countTextPages(encoder.encode("p1\r\r--- Page 2 ---\r\rp2"))).toBe(1);
    expect(countTextPages(encoder.encode("p1\n\r--- Page 2 ---\n\np2"))).toBe(1);
    expect(countTextPages(encoder.encode("p1\n\n--- Page ---\n\np2"))).toBe(1);
    expect(countTextPages(encoder.encode("p1\n\n--- Page 2\n---\n\np2"))).toBe(1);
    expect(countTextPages(encoder.encode("p1\n\n---   \fp2"))).toBe(2);

    const fragments = [
      "hello",
      "world",
      "\f",
      "\n",
      "\r\n",
      "\r",
      "---",
      "--- ---",
      "--- Page 1 ---",
      "---\tPage 42\t---",
      "--- Page ---",
      "---   ",
      "   ",
      "\t",
      "café",
    ] as const;

    runProperty({
      name: "text page break scanner parity",
      runs: 120,
      baseSeed: 0x5ec0_0008,
      generate: (rng) => {
        const count = rng.int(1, 24);
        return Array.from({ length: count }, () => rng.pick(fragments)).join("");
      },
      check: (text) => {
        const expected = text.split(regex).length;
        expect(countTextPages(encoder.encode(text))).toBe(expected);
      },
    });
  });

  it("Property H5b: countTextPages and estimatePagesAsync stop early when maxPages is exceeded", async () => {
    const encoder = new TextEncoder();
    const formFeedDoc = encoder.encode(`page${"\fpage".repeat(500)}`);
    expect(countTextPages(formFeedDoc, 5)).toBe(6);
    expect(countTextPages(formFeedDoc, 0)).toBe(1);
    expect(await estimatePagesAsync("prior.txt", formFeedDoc, 5)).toBe(6);
    expect(await estimatePagesAsync("prior.md", formFeedDoc, 10)).toBe(11);

    const delimiterDoc = encoder.encode(`p1${"\n\n--- Page 2 ---\n\np".repeat(100)}`);
    expect(countTextPages(delimiterDoc, 3)).toBe(4);
    expect(await estimatePagesAsync("notes.md", delimiterDoc, 3)).toBe(4);
  });

  it("Property H5c: countTextPages performs bounded linear reads on adversarial consecutive newlines and partial delimiters", () => {
    const encoder = new TextEncoder();
    const cases: ReadonlyArray<{ label: string; build: (n: number) => Uint8Array }> = [
      { label: "consecutive LF newlines", build: (n) => encoder.encode("\n".repeat(n)) },
      { label: "consecutive CRLF newlines", build: (n) => encoder.encode("\r\n".repeat(n)) },
      { label: "partial delimiter with trailing spaces", build: (n) => encoder.encode(`\n\n---${" ".repeat(n)}x`) },
    ];

    const countReads = (bytes: Uint8Array) => {
      let reads = 0;
      const counted = new Proxy(bytes, {
        get(target, prop) {
          if (typeof prop === "string" && /^[0-9]+$/.test(prop)) reads += 1;
          return Reflect.get(target, prop);
        },
      });
      const pages = countTextPages(counted);
      return { pages, reads };
    };

    for (const testCase of cases) {
      const small = testCase.build(50_000);
      const large = testCase.build(200_000);
      const smallRun = countReads(small);
      const largeRun = countReads(large);

      expect(smallRun.pages, testCase.label).toBe(1);
      expect(largeRun.pages, testCase.label).toBe(1);
      expect(largeRun.reads, testCase.label).toBeLessThanOrEqual(smallRun.reads * 8 + 64);
      expect(largeRun.reads, testCase.label).toBeLessThanOrEqual(large.length * 16 + 64);
    }
  });
});
