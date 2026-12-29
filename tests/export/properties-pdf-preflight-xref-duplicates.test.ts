import { deflateSync } from "node:zlib";
import { PDF } from "@libpdf/core";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { PdfPageCountError, preflightEncryptedPdfStructure, preflightPdfBytes } from "../../src/security/pdf-preflight.js";
import { ascii, concatBytes } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

function padOffset(offset: number): string {
  return String(offset).padStart(10, "0");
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

async function quietLibpdfLoad(bytes: Uint8Array) {
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("XRef: corrected subsection start")) return;
    origWarn(...args);
  };
  try {
    return await PDF.load(bytes.slice());
  } finally {
    console.warn = origWarn;
  }
}

async function extractLibpdfText(bytes: Uint8Array): Promise<string> {
  const doc = await quietLibpdfLoad(bytes);
  return doc.getPage(0)?.extractText({ includeChars: false }).text ?? "";
}

async function extractPdfjsText(bytes: Uint8Array): Promise<string> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    return content.items.map((item) => ("str" in item ? item.str : "")).join("");
  } finally {
    await task.destroy();
  }
}

async function pdfLibPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true });
  return doc.getPageCount();
}

interface XrefRow {
  type: 0 | 1 | 2;
  field1: number;
  field2: number;
}

function encodeXrefStream(
  xrefObjNum: number,
  size: number,
  index: readonly number[],
  rows: readonly XrefRow[],
  options?: { rootObjNum?: number; prevOffset?: number },
): Uint8Array<ArrayBuffer> {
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
  const compressed = new Uint8Array(deflateSync(table));
  const rootPart = options?.rootObjNum !== undefined ? ` /Root ${options.rootObjNum} 0 R` : "";
  const prevPart = options?.prevOffset !== undefined ? ` /Prev ${options.prevOffset}` : "";
  return concatBytes([
    ascii(
      `${xrefObjNum} 0 obj\n<< /Type /XRef /Size ${size} /Index [${index.join(" ")}]${rootPart}${prevPart} /W [1 3 2] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function buildDuplicateSubsectionReproducer(hiddenText = "HIDDEN_BYPASS"): Uint8Array<ArrayBuffer> {
  const b = makeBuilder();
  b.push(ascii("%PDF-1.4\n"));
  const off1 = b.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
  const off2 = b.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"));
  const off3 = b.push(
    ascii(
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    ),
  );
  const off4 = b.push(ascii("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"));
  const hiddenStream = `BT /F1 12 Tf (${hiddenText}) Tj ET`;
  const off5 = b.push(ascii("5 0 obj\n("));
  const hiddenObjOff = b.push(ascii(`5 0 obj\n<< /Length ${hiddenStream.length} >>\nstream\n${hiddenStream}\nendstream\nendobj\n`));
  b.push(ascii(")\nendobj\n"));
  const xrefOff = b.pos();
  b.push(
    ascii(
      [
        "xref",
        "0 6",
        "0000000000 65535 f ",
        `${padOffset(off1)} 00000 n `,
        `${padOffset(off2)} 00000 n `,
        `${padOffset(off3)} 00000 n `,
        `${padOffset(off4)} 00000 n `,
        `${padOffset(off5)} 00000 n `,
        "5 1",
        `${padOffset(hiddenObjOff)} 00000 n `,
        "trailer",
        "<< /Size 6 /Root 1 0 R >>",
        "startxref",
        String(xrefOff),
        "%%EOF",
        "",
      ].join("\n"),
    ),
  );
  return b.finish();
}

function buildBaseObjects(text: string) {
  const b = makeBuilder();
  b.push(ascii("%PDF-1.5\n"));
  const off1 = b.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
  const off2 = b.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"));
  const off3 = b.push(
    ascii(
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    ),
  );
  const off4 = b.push(ascii("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"));
  const body = `BT /F1 12 Tf (${text}) Tj ET`;
  const off5 = b.push(ascii(`5 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`));
  return { b, offsets: [0, off1, off2, off3, off4, off5] as const };
}

function buildPlainXrefTable(subsections: readonly { firstObj: number; rows: readonly string[] }[]): string {
  const lines = ["xref"];
  for (const sub of subsections) {
    lines.push(`${sub.firstObj} ${sub.rows.length}`);
    for (const row of sub.rows) lines.push(row);
  }
  return `${lines.join("\n")}\n`;
}

function buildObjStm(objNum: number, entries: readonly { objNum: number; body: string }[]): Uint8Array<ArrayBuffer> {
  const headers: string[] = [];
  const bodies: string[] = [];
  let rel = 0;
  for (const entry of entries) {
    headers.push(`${entry.objNum} ${rel}`);
    bodies.push(entry.body);
    rel += entry.body.length + 1;
  }
  const headerText = `${headers.join(" ")}\n`;
  const compressed = new Uint8Array(deflateSync(ascii(`${headerText}${bodies.join("\n")}`)));
  return concatBytes([
    ascii(
      `${objNum} 0 obj\n<< /Type /ObjStm /N ${entries.length} /First ${headerText.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

describe("PDF preflight duplicate within-section xref and shifted free-head rejection", { timeout: 120_000 }, () => {
  it("rejects the duplicate-subsection reproducer PDF that @libpdf/core would decode from inside a literal string", async () => {
    const pdf = buildDuplicateSubsectionReproducer("HIDDEN_BYPASS");
    expect(pdf.byteLength).toBeLessThan(1024);
    expect(await extractLibpdfText(pdf)).toContain("HIDDEN_BYPASS");
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toBeInstanceOf(PdfPageCountError);
    await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(preflightEncryptedPdfStructure(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("property: rejects duplicate object numbers within a plain xref section across single-revision and /Prev chains", async () => {
    const modes = ["live_live", "free_live", "live_free", "dup_obj0", "overlap_range", "dup_in_prev"] as const;
    await runAsyncProperty({
      name: "plain xref within-section duplicate object rejection",
      runs: 18,
      baseSeed: 0x2026_0101,
      generate: (rng) => ({ mode: rng.pick(modes), dupObj: rng.int(1, 5), tag: `P${rng.int(100, 999)}` }),
      check: async ({ mode, dupObj, tag }) => {
        const { b, offsets } = buildBaseObjects(tag);
        const liveRow = (id: number) => `${padOffset(offsets[id] ?? 0)} 00000 n `;
        const freeRow = "0000000000 65535 f ";
        const fullRows = [freeRow, liveRow(1), liveRow(2), liveRow(3), liveRow(4), liveRow(5)];

        let subsections: { firstObj: number; rows: string[] }[];
        if (mode === "live_live") {
          subsections = [
            { firstObj: 0, rows: fullRows },
            { firstObj: dupObj, rows: [liveRow(dupObj)] },
          ];
        } else if (mode === "free_live") {
          const withFree = [...fullRows];
          withFree[dupObj] = freeRow;
          subsections = [
            { firstObj: 0, rows: withFree },
            { firstObj: dupObj, rows: [liveRow(dupObj)] },
          ];
        } else if (mode === "live_free") {
          subsections = [
            { firstObj: 0, rows: fullRows },
            { firstObj: dupObj, rows: [freeRow] },
          ];
        } else if (mode === "dup_obj0") {
          subsections = [
            { firstObj: 0, rows: fullRows },
            { firstObj: 0, rows: [freeRow] },
          ];
        } else if (mode === "overlap_range") {
          const start = Math.min(dupObj, 4);
          subsections = [
            { firstObj: 0, rows: fullRows.slice(0, start + 2) },
            { firstObj: start + 1, rows: fullRows.slice(start + 1) },
          ];
        } else {
          const prevXrefOff = b.pos();
          b.push(
            ascii(
              buildPlainXrefTable([
                { firstObj: 0, rows: fullRows },
                { firstObj: dupObj, rows: [liveRow(dupObj)] },
              ]),
            ),
          );
          b.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${prevXrefOff}\n%%EOF\n`));
          const body2 = `BT /F1 12 Tf (${tag}-V2) Tj ET`;
          const off5Rev2 = b.push(ascii(`5 0 obj\n<< /Length ${body2.length} >>\nstream\n${body2}\nendstream\nendobj\n`));
          const rev2XrefOff = b.pos();
          b.push(ascii(buildPlainXrefTable([{ firstObj: 5, rows: [`${padOffset(off5Rev2)} 00000 n `] }])));
          b.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R /Prev ${prevXrefOff} >>\nstartxref\n${rev2XrefOff}\n%%EOF\n`));
          const pdf = b.finish();
          await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
          await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
          return;
        }

        const xrefOff = b.pos();
        b.push(ascii(buildPlainXrefTable(subsections)));
        b.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
        const pdf = b.finish();
        await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
        await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
      },
    });
  });

  it("property: rejects duplicate object numbers across /Index pairs in XRef streams including /XRefStm and /Prev chains", async () => {
    const modes = ["repeat_single", "overlap_pair", "dup_in_hybrid_xrefstm", "dup_in_prev_stream"] as const;
    await runAsyncProperty({
      name: "XRef stream /Index duplicate object rejection",
      runs: 18,
      baseSeed: 0x2026_0202,
      generate: (rng) => ({ mode: rng.pick(modes), dupObj: rng.int(1, 5), tag: `X${rng.int(100, 999)}` }),
      check: async ({ mode, dupObj, tag }) => {
        const { b, offsets } = buildBaseObjects(tag);
        const liveRow = (id: number): XrefRow => ({ type: 1, field1: offsets[id] ?? 0, field2: 0 });
        const freeRow: XrefRow = { type: 0, field1: 0, field2: 65535 };

        if (mode === "dup_in_hybrid_xrefstm") {
          const objStmOff = b.push(buildObjStm(6, [{ objNum: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" }]));
          const xrefStmOff = b.pos();
          const stmRows: XrefRow[] = [
            { type: 2, field1: 6, field2: 0 },
            { type: 1, field1: objStmOff, field2: 0 },
            { type: 1, field1: xrefStmOff, field2: 0 },
            { type: 2, field1: 6, field2: 0 },
          ];
          b.push(encodeXrefStream(7, 8, [3, 1, 6, 2, 3, 1], stmRows));
          const plainOff = b.pos();
          b.push(
            ascii(
              buildPlainXrefTable([
                {
                  firstObj: 0,
                  rows: [
                    "0000000000 65535 f ",
                    `${padOffset(offsets[1])} 00000 n `,
                    `${padOffset(offsets[2])} 00000 n `,
                    "0000000000 65535 f ",
                    `${padOffset(offsets[4])} 00000 n `,
                    `${padOffset(offsets[5])} 00000 n `,
                    "0000000000 65535 f ",
                    "0000000000 65535 f ",
                  ],
                },
              ]),
            ),
          );
          b.push(ascii(`trailer\n<< /Size 8 /Root 1 0 R /XRefStm ${xrefStmOff} >>\nstartxref\n${plainOff}\n%%EOF\n`));
          const pdf = b.finish();
          await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
          await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
          return;
        }

        const xref1Off = b.pos();
        const baseRows: XrefRow[] = [
          freeRow,
          liveRow(1),
          liveRow(2),
          liveRow(3),
          liveRow(4),
          liveRow(5),
          { type: 1, field1: xref1Off, field2: 0 },
        ];
        const index = mode === "overlap_pair" ? [0, 4, 3, 4] : [0, 7, dupObj, 1];
        const rows = mode === "overlap_pair" ? [...baseRows.slice(0, 4), ...baseRows.slice(3)] : [...baseRows, liveRow(dupObj)];
        b.push(encodeXrefStream(6, 7, index, rows, { rootObjNum: 1 }));
        b.push(ascii(`startxref\n${xref1Off}\n%%EOF\n`));

        if (mode === "dup_in_prev_stream") {
          const body2 = `BT /F1 12 Tf (${tag}-NEW) Tj ET`;
          const off5Rev2 = b.push(ascii(`5 0 obj\n<< /Length ${body2.length} >>\nstream\n${body2}\nendstream\nendobj\n`));
          const xref2Off = b.pos();
          b.push(
            encodeXrefStream(
              7,
              8,
              [5, 1, 7, 1],
              [
                { type: 1, field1: off5Rev2, field2: 0 },
                { type: 1, field1: xref2Off, field2: 0 },
              ],
              { rootObjNum: 1, prevOffset: xref1Off },
            ),
          );
          b.push(ascii(`startxref\n${xref2Off}\n%%EOF\n`));
        }

        const pdf = b.finish();
        await expect(preflightPdfBytes(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
        await expect(preflightEncryptedPdfStructure(pdf, 20_000_000), mode).rejects.toMatchObject({ reason: "too_complex" });
      },
    });
  });

  it("property: rejects shifted object-1 free-head plain xref subsections while allowing valid non-shifted subsections", async () => {
    await runAsyncProperty({
      name: "shifted object-1 free-head subsection rejection",
      runs: 16,
      baseSeed: 0x2026_0303,
      generate: (rng) => ({ nextFree: rng.pick([0, 1, 5, 42]), tag: `F${rng.int(100, 999)}`, withObj0Prefix: rng.bool() }),
      check: async ({ nextFree, tag, withObj0Prefix }) => {
        const { b, offsets } = buildBaseObjects(tag);
        const shiftedRows = [
          `${padOffset(nextFree)} 65535 f `,
          `${padOffset(offsets[1])} 00000 n `,
          `${padOffset(offsets[2])} 00000 n `,
          `${padOffset(offsets[3])} 00000 n `,
          `${padOffset(offsets[4])} 00000 n `,
          `${padOffset(offsets[5])} 00000 n `,
        ];
        const subsections = withObj0Prefix
          ? [
              { firstObj: 0, rows: ["0000000000 65535 f "] },
              { firstObj: 1, rows: shiftedRows },
            ]
          : [{ firstObj: 1, rows: shiftedRows }];
        const xrefOff = b.pos();
        b.push(ascii(buildPlainXrefTable(subsections)));
        b.push(ascii(`trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
        const shiftedPdf = b.finish();

        expect(await extractLibpdfText(shiftedPdf)).toContain(tag);
        await expect(preflightPdfBytes(shiftedPdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        await expect(preflightEncryptedPdfStructure(shiftedPdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });

        const ok = buildBaseObjects(tag);
        const okXrefOff = ok.b.pos();
        ok.b.push(
          ascii(
            buildPlainXrefTable([
              { firstObj: 0, rows: ["0000000000 65535 f "] },
              {
                firstObj: 1,
                rows: [
                  `${padOffset(ok.offsets[1])} 00000 n `,
                  `${padOffset(ok.offsets[2])} 00000 n `,
                  `${padOffset(ok.offsets[3])} 00000 n `,
                  `${padOffset(ok.offsets[4])} 00000 n `,
                  `${padOffset(ok.offsets[5])} 00000 n `,
                ],
              },
            ]),
          ),
        );
        ok.b.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${okXrefOff}\n%%EOF\n`));
        const validPdf = ok.b.finish();
        await expect(preflightPdfBytes(validPdf, 20_000_000)).resolves.toEqual({ compressed: false });
        await expect(preflightEncryptedPdfStructure(validPdf, 20_000_000)).resolves.toEqual({ compressed: false });
      },
    });
  });

  it("accepts valid single-revision, multi-revision /Prev, and hybrid /XRefStm PDFs identically across all three parsers", async () => {
    const single = buildBaseObjects("SINGLE_REV");
    const singleXrefOff = single.b.pos();
    single.b.push(
      ascii(
        buildPlainXrefTable([
          {
            firstObj: 0,
            rows: [
              "0000000000 65535 f ",
              `${padOffset(single.offsets[1])} 00000 n `,
              `${padOffset(single.offsets[2])} 00000 n `,
              `${padOffset(single.offsets[3])} 00000 n `,
              `${padOffset(single.offsets[4])} 00000 n `,
              `${padOffset(single.offsets[5])} 00000 n `,
            ],
          },
        ]),
      ),
    );
    single.b.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${singleXrefOff}\n%%EOF\n`));
    const singleBytes = single.b.finish();

    const multi = makeBuilder(singleBytes);
    const updatedBody = "BT /F1 12 Tf (UPDATED_REV) Tj ET";
    const off5Rev2 = multi.push(ascii(`5 0 obj\n<< /Length ${updatedBody.length} >>\nstream\n${updatedBody}\nendstream\nendobj\n`));
    const rev2XrefOff = multi.pos();
    multi.push(ascii(buildPlainXrefTable([{ firstObj: 5, rows: [`${padOffset(off5Rev2)} 00000 n `] }])));
    multi.push(ascii(`trailer\n<< /Size 6 /Root 1 0 R /Prev ${singleXrefOff} >>\nstartxref\n${rev2XrefOff}\n%%EOF\n`));
    const multiBytes = multi.finish();

    const hyb = makeBuilder();
    hyb.push(ascii("%PDF-1.5\n"));
    const hybOff1 = hyb.push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"));
    const hybOff2 = hyb.push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"));
    const hybOff4 = hyb.push(ascii("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"));
    const hybBody = "BT /F1 12 Tf (HYBRID_OK) Tj ET";
    const hybOff5 = hyb.push(ascii(`5 0 obj\n<< /Length ${hybBody.length} >>\nstream\n${hybBody}\nendstream\nendobj\n`));
    const objStmOff = hyb.push(
      buildObjStm(6, [
        {
          objNum: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        },
      ]),
    );
    const xrefStmOff = hyb.pos();
    hyb.push(
      encodeXrefStream(
        7,
        8,
        [3, 1, 6, 2],
        [
          { type: 2, field1: 6, field2: 0 },
          { type: 1, field1: objStmOff, field2: 0 },
          { type: 1, field1: xrefStmOff, field2: 0 },
        ],
      ),
    );
    const hybPlainOff = hyb.pos();
    hyb.push(
      ascii(
        buildPlainXrefTable([
          { firstObj: 0, rows: ["0000000000 65535 f ", `${padOffset(hybOff1)} 00000 n `, `${padOffset(hybOff2)} 00000 n `] },
          { firstObj: 4, rows: [`${padOffset(hybOff4)} 00000 n `, `${padOffset(hybOff5)} 00000 n `] },
        ]),
      ),
    );
    hyb.push(ascii(`trailer\n<< /Size 8 /Root 1 0 R /XRefStm ${xrefStmOff} >>\nstartxref\n${hybPlainOff}\n%%EOF\n`));
    const hybridBytes = hyb.finish();

    for (const [label, bytes, compressed, expectedText] of [
      ["single", singleBytes, false, "SINGLE_REV"],
      ["multi_prev", multiBytes, false, "UPDATED_REV"],
      ["hybrid_xrefstm", hybridBytes, true, "HYBRID_OK"],
    ] as const) {
      await expect(preflightPdfBytes(bytes, 20_000_000), label).resolves.toEqual({ compressed });
      await expect(preflightEncryptedPdfStructure(bytes, 20_000_000), label).resolves.toEqual({ compressed });
      expect(await pdfLibPageCount(bytes), label).toBe(1);
      expect(await extractLibpdfText(bytes), label).toContain(expectedText);
      expect(await extractPdfjsText(bytes), label).toContain(expectedText);
    }
  });
});
