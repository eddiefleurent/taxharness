import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { countPdfPagesAsync, PdfPageCountError, preflightPdfBytes } from "../../src/security/limits.js";
import { preflightEncryptedPdfStructure } from "../../src/security/pdf-preflight.js";
import { ascii, concatBytes } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

function padOffset(offset: number): string {
  return String(offset).padStart(10, "0");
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

const BROKEN_XREF_MODES = ["no_startxref", "out_of_range_offset", "non_object_offset_bad_header", "non_object_offset_mid_obj"] as const;
const PADDING_KINDS = ["comment", "spaces", "nulls", "newlines"] as const;

type XrefBypassMode = "valid" | (typeof BROKEN_XREF_MODES)[number];
type PaddingKind = (typeof PADDING_KINDS)[number];

function trailingPadding(kind: PaddingKind, length: number): Uint8Array {
  if (kind === "comment") return ascii(`% ${"X".repeat(length)}\n`);
  return ascii({ spaces: " ", nulls: "\0", newlines: "\n" }[kind].repeat(length));
}

function withTrailingPadding(bytes: Uint8Array, kind: PaddingKind, length: number): Uint8Array<ArrayBuffer> {
  return concatBytes([bytes, trailingPadding(kind, length)]);
}

function buildCraftedPdf(options: {
  mode: XrefBypassMode;
  xrefKind: "plain" | "stream";
  outOfRangeDelta?: number;
  contentText?: string;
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
  push(ascii("%PDF-1.5\n"));
  const obj1Start = push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
  offsets.set(1, obj1Start);
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>\nendobj\n")));
  const compressed = new Uint8Array(deflateSync(ascii(`BT /F1 12 Tf (${options.contentText ?? "W-2"}) Tj ET`)));
  offsets.set(4, push(ascii(`4 0 obj\n<< /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`)));
  push(compressed);
  push(ascii("\nendstream\nendobj\n"));

  if (options.mode === "no_startxref") {
    push(ascii("trailer\n<< /Size 5 /Root 1 0 R >>\n%%EOF\n"));
    return concatBytes(chunks);
  }

  const rootOffset =
    options.mode === "out_of_range_offset"
      ? cursor + 4096 + (options.outOfRangeDelta ?? 0)
      : options.mode === "non_object_offset_bad_header"
        ? obj1Start + 2
        : options.mode === "non_object_offset_mid_obj"
          ? obj1Start + 8
          : obj1Start;
  offsets.set(1, rootOffset);

  const xrefOffset = cursor;
  if (options.xrefKind === "plain") {
    const rows = ["xref\n0 5\n", "0000000000 65535 f \n"];
    for (let id = 1; id <= 4; id++) rows.push(`${padOffset(offsets.get(id) ?? 0)} 00000 n \n`);
    push(ascii(rows.join("")));
    push(ascii(`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`));
  } else {
    offsets.set(5, xrefOffset);
    const rowWidth = 5;
    const table = new Uint8Array(6 * rowWidth);
    for (let id = 1; id <= 5; id++) {
      const off = offsets.get(id) ?? 0;
      const base = id * rowWidth;
      table[base] = 1;
      table[base + 1] = (off >>> 16) & 0xff;
      table[base + 2] = (off >>> 8) & 0xff;
      table[base + 3] = off & 0xff;
      table[base + 4] = 0;
    }
    const xrefBody = new Uint8Array(deflateSync(table));
    push(ascii(`5 0 obj\n<< /Type /XRef /Size 6 /Root 1 0 R /W [1 3 1] /Filter /FlateDecode /Length ${xrefBody.byteLength} >>\nstream\n`));
    push(xrefBody);
    push(ascii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`));
  }
  return concatBytes(chunks);
}

function buildIndirectImageFilterPdf(options: { mode: XrefBypassMode; filterObj: string; imageBody: Uint8Array }): Uint8Array<ArrayBuffer> {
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
  const obj1Start = push(
    ascii(
      `1 0 obj\n<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /Filter 9 0 R /Length ${options.imageBody.byteLength} >>\nstream\n`,
    ),
  );
  offsets.set(1, obj1Start);
  push(options.imageBody);
  push(ascii("\nendstream\nendobj\n"));
  offsets.set(9, push(ascii(`9 0 obj\n${options.filterObj}\nendobj\n`)));

  if (options.mode === "no_startxref") {
    push(ascii("%%EOF\n"));
    return concatBytes(chunks);
  }

  const obj1XrefOffset =
    options.mode === "out_of_range_offset"
      ? cursor + 2048
      : options.mode === "non_object_offset_bad_header"
        ? obj1Start + 2
        : options.mode === "non_object_offset_mid_obj"
          ? obj1Start + 8
          : obj1Start;
  const xrefOffset = cursor;
  push(
    ascii(
      `xref\n0 2\n0000000000 65535 f \n${padOffset(obj1XrefOffset)} 00000 n \n9 1\n${padOffset(offsets.get(9) ?? 0)} 00000 n \ntrailer\n<< /Size 10 >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

describe("PDF preflight fail-closed xref validation and ordering", { timeout: 120_000 }, () => {
  it("rejects no_startxref and broken_root_xref inputs that pdfjs-dist would otherwise recover", async () => {
    const clean = buildCraftedPdf({ mode: "valid", xrefKind: "plain" });
    expect(await pdfjsPageCount(clean)).toBe(1);
    await expect(preflightPdfBytes(clean, 20_000_000)).resolves.toEqual({ compressed: false });
    await expect(preflightEncryptedPdfStructure(clean, 20_000_000)).resolves.toEqual({ compressed: false });
    expect(await countPdfPagesAsync(clean)).toBe(1);
    expect((await openNativePdf(clean, 10)).pageCount).toBe(1);

    for (const mode of BROKEN_XREF_MODES) {
      const pdf = buildCraftedPdf({ mode, xrefKind: "plain" });
      expect(await pdfjsPageCount(pdf), mode).toBe(1);
      await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
      await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf), mode).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10), mode).rejects.toMatchObject({ reason: "too_complex" });
    }
  });

  it("property: rejects missing, out-of-range, and non-object live xref entries across plain and stream xref tables", async () => {
    await runAsyncProperty({
      name: "fail closed on missing or invalid xref tables",
      runs: 18,
      baseSeed: 0xfa11_c105,
      generate: (rng) => ({
        mode: rng.pick(BROKEN_XREF_MODES),
        xrefKind: rng.pick(["plain", "stream"] as const),
        outOfRangeDelta: rng.int(1, 50_000),
        useObjectStreams: rng.bool(),
      }),
      check: async ({ mode, xrefKind, outOfRangeDelta, useObjectStreams }) => {
        const crafted = buildCraftedPdf({ mode, xrefKind, outOfRangeDelta });
        await expect(preflightPdfBytes(crafted, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        await expect(preflightEncryptedPdfStructure(crafted, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });

        const doc = await PDFDocument.create();
        doc.addPage([200, 200]).drawText(`Valid ${outOfRangeDelta}`);
        const validBytes = await doc.save({ useObjectStreams });
        await expect(preflightPdfBytes(validBytes, 20_000_000)).resolves.toEqual({ compressed: useObjectStreams });
        await expect(preflightEncryptedPdfStructure(validBytes, 20_000_000)).resolves.toEqual({ compressed: useObjectStreams });
      },
    });
  });

  it("property: inspects the xref behind more than 64 KiB of trailing padding, accepting intact tables and rejecting broken ones", async () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(33 * 1024 * 1024)));
    await runAsyncProperty({
      name: "trailing padding does not change the preflight verdict",
      runs: 16,
      baseSeed: 0xfa11_c107,
      generate: (rng) => ({
        xrefKind: rng.pick(["plain", "stream"] as const),
        paddingKind: rng.pick(PADDING_KINDS),
        paddingBytes: rng.int(65_537, 200_000),
        mode: rng.pick(BROKEN_XREF_MODES.filter((candidate) => candidate !== "no_startxref")),
      }),
      check: async ({ xrefKind, paddingKind, paddingBytes, mode }) => {
        const intact = withTrailingPadding(buildCraftedPdf({ mode: "valid", xrefKind }), paddingKind, paddingBytes);
        expect(await pdfjsPageCount(intact)).toBe(1);
        const compressed = xrefKind === "stream";
        await expect(preflightPdfBytes(intact, 20_000_000)).resolves.toEqual({ compressed });
        await expect(preflightEncryptedPdfStructure(intact, 20_000_000)).resolves.toEqual({ compressed });
        expect(await countPdfPagesAsync(intact)).toBe(1);

        for (const broken of [mode, "no_startxref"] as const) {
          const pdf = withTrailingPadding(buildCraftedPdf({ mode: broken, xrefKind }), paddingKind, paddingBytes);
          await expect(preflightPdfBytes(pdf, 20_000_000), broken).rejects.toMatchObject({ reason: "too_complex" });
          await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), broken).rejects.toMatchObject({ reason: "too_complex" });
        }

        const oversized = buildIndirectImageFilterPdf({ mode: "valid", filterObj: "/FlateDecode", imageBody: bomb });
        await expect(preflightPdfBytes(withTrailingPadding(oversized, paddingKind, paddingBytes), 25_000_000)).rejects.toMatchObject({
          reason: "too_large",
        });
      },
    });
  });

  it("runs validateXref before inflateSpans so broken xref tables reject indirect Image /Filter streams before pdf-lib loads", async () => {
    const bomb33 = new Uint8Array(deflateSync(new Uint8Array(33 * 1024 * 1024)));
    const corruptFlate = ascii("not-valid-zlib");
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

    const validJpeg = buildIndirectImageFilterPdf({ mode: "valid", filterObj: "/DCTDecode", imageBody: fakeJpeg });
    await expect(preflightPdfBytes(validJpeg, 25_000_000)).resolves.toEqual({ compressed: false });

    const validBomb = buildIndirectImageFilterPdf({ mode: "valid", filterObj: "/FlateDecode", imageBody: bomb33 });
    await expect(preflightPdfBytes(validBomb, 25_000_000)).rejects.toMatchObject({ reason: "too_large" });

    const validCorrupt = buildIndirectImageFilterPdf({ mode: "valid", filterObj: "/FlateDecode", imageBody: corruptFlate });
    await expect(preflightPdfBytes(validCorrupt, 25_000_000)).rejects.toMatchObject({ reason: "unreadable" });

    await runAsyncProperty({
      name: "validateXref precedes inflateSpans for indirect image filter PDFs",
      runs: 12,
      baseSeed: 0xfa11_c106,
      generate: (rng) => ({ mode: rng.pick(BROKEN_XREF_MODES), payloadKind: rng.pick(["bomb", "corrupt", "jpeg"] as const) }),
      check: async ({ mode, payloadKind }) => {
        const filterObj = payloadKind === "jpeg" ? "/DCTDecode" : "/FlateDecode";
        const imageBody = payloadKind === "bomb" ? bomb33 : payloadKind === "corrupt" ? corruptFlate : fakeJpeg;
        const pdf = buildIndirectImageFilterPdf({ mode, filterObj, imageBody });
        const started = performance.now();
        await expect(preflightPdfBytes(pdf, 25_000_000), `${mode}/${payloadKind}`).rejects.toMatchObject({ reason: "too_complex" });
        expect(performance.now() - started).toBeLessThan(1_000);
      },
    });
  });

  it("runs validateXref before inflateSpans in preflightEncryptedPdfStructure", async () => {
    const corruptXrefStream = concatBytes([
      ascii(
        "%PDF-1.5\n1 0 obj\n<< /Type /XRef /Size 2 /W [1 2 1] /Filter /FlateDecode /Length 9 >>\nstream\nnot-zlib!\nendstream\nendobj\n",
      ),
      ascii("%%EOF\n"),
    ]);
    await expect(preflightEncryptedPdfStructure(corruptXrefStream, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });
});
