import { PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";
import { expect, it } from "vitest";
import { preflightPdfBytes } from "../../src/security/pdf-preflight.js";
import { HARDENED_PDFJS_OPTIONS, loadPdfJs } from "../../src/ui/upload/browser-pdf-loader.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const encode = (text: string) => new TextEncoder().encode(text);
const stream = (body: string, dict = "") => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
const row = (offset: number) => `${String(offset).padStart(10, "0")} 00000 n \n`;
const form = "/Type /XObject /Subtype /Form /BBox [0 0 10 10]";
const xobjects = "/XObject << /F 5 0 R >>";
function fixture(resources: string, extra: string, body: string, dict: string, duplicate = false, stray = false) {
  let pdf = "%PDF-1.7\n";
  let rows = "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << ${resources} >> ${extra} >>`,
    stream(body, dict),
    stream("q Q", form),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, value] of objects.entries()) {
    rows += row(pdf.length);
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
  }
  if (duplicate) pdf += `${stray ? "(stray\n" : ""}4 0 obj\n${stream("q Q")}\nendobj\n${stray ? ")\n" : ""}`;
  const prev = pdf.length;
  pdf += `xref\n0 7\n0000000000 65535 f \n${rows}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${prev}\n%%EOF\n`;
  return { pdf, prev };
}
const check = (pdf: string) => preflightPdfBytes(encode(pdf), 2000000);

it.each([false, true])(
  "rejects the last physical definition when pdf.js reads the earlier xref target (stray text %s)",
  async (stray) => {
    const { pdf } = fixture(
      `${xobjects} /Font << /H 6 0 R >>`,
      "/Contents 4 0 R",
      `BT /H 10 Tf (first) Tj ET\n${"/F Do ".repeat(4100)}`,
      "",
      true,
      stray,
    );
    const doc = await PDFDocument.load(encode(pdf));
    const last = doc.context.lookup(PDFRef.of(4));
    expect(last instanceof PDFRawStream && new TextDecoder().decode(last.contents)).toBe("q Q");
    const js = await loadPdfJs();
    const task = js.getDocument({ data: encode(pdf), ...HARDENED_PDFJS_OPTIONS });
    try {
      const page = await (await task.promise).getPage(1);
      expect((await page.getTextContent()).items.some((item) => "str" in item && item.str === "first")).toBe(true);
    } finally {
      await task.destroy();
    }
    await expect(check(pdf)).rejects.toMatchObject({ reason: "too_large" });
  },
  30000,
);

it("accepts a superseding incremental xref and rejects a stale one", async () => {
  const { pdf, prev } = fixture(xobjects, "/Contents 4 0 R", "/F Do ".repeat(4100), "");
  const updated = `${pdf}4 0 obj\n${stream("q Q")}\nendobj\n`;
  const revision = (offset: number) =>
    `${updated}xref\n4 1\n${row(offset)}trailer\n<< /Size 7 /Root 1 0 R /Prev ${prev} >>\nstartxref\n${updated.length}\n%%EOF\n`;
  await expect(check(revision(pdf.length))).resolves.toEqual({ compressed: false });
  await expect(check(revision(pdf.length - 1))).resolves.toEqual({ compressed: false });
  await expect(check(revision(pdf.indexOf("4 0 obj")))).rejects.toMatchObject({ reason: "too_large" });
});

it.each<[string, string, string]>([
  ...["N", "R", "D"].map<[string, string, string]>((key) => [
    "",
    `/Annots [<< /Subtype /Widget /AP << /${key} ${key === "N" ? "<< /On 4 0 R >>" : "4 0 R"} >> >>]`,
    form,
  ]),
  ["/Pattern << /P 4 0 R >>", "", "/Type /Pattern /PatternType 1"],
  [`/Font << /T << /Subtype /Type3 /Resources << ${xobjects} >> /CharProcs << /a 4 0 R >> >> >>`, "", ""],
  ["/ExtGState << /E << /SMask << /G 4 0 R >> >> >>", "", form],
])("charges nested calls through %s %s", async (resources, extra, dict) => {
  const build = (calls: number) =>
    fixture(resources, extra, "/F Do ".repeat(calls), dict ? `${dict} /Resources << ${xobjects} >>` : "").pdf;
  await expect(check(build(1))).resolves.toEqual({ compressed: false });
  await expect(check(build(4097))).rejects.toMatchObject({ reason: "too_large" });
});

it("shares the page budget between content and appearances with inherited resources", async () => {
  const build = (calls: number) =>
    fixture(xobjects, "/Contents 4 0 R /Annots [<< /AP << /N 4 0 R >> >>]", "/F Do ".repeat(calls), form).pdf;
  await expect(check(build(2048))).resolves.toEqual({ compressed: false });
  await expect(check(build(2049))).rejects.toMatchObject({ reason: "too_large" });
});

it("ignores header-like text in dictionary strings and comments", async () => {
  const extra = String.raw`/Title (see 1 0 obj) /V (nested (see 2 0 obj) \) 3 0 obj) /Hex <4142> % 1 0 obj
`;
  await expect(check(fixture("", extra, "q Q", "").pdf)).resolves.toEqual({ compressed: false });
});

it("indexes ordinary fonts once across 500 pages sharing resources", async () => {
  const doc = await PDFDocument.create();
  const font = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const fonts = Object.fromEntries(Array.from({ length: 140 }, (_, i) => [`F${i}`, font]));
  const resources = doc.context.register(doc.context.obj({ Font: fonts }));
  for (let i = 0; i < 500; i++) doc.addPage().node.set(PDFName.of("Resources"), resources);
  await expect(preflightPdfBytes(await doc.save({ useObjectStreams: false }), 2000000)).resolves.toEqual({ compressed: false });
});

it("charges shared pattern calls on every page against the document limit", async () => {
  const doc = await PDFDocument.create();
  const context = doc.context;
  const child = context.register(context.stream("q Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
  const pattern = context.register(
    context.stream("/F Do ".repeat(3500), { Type: "Pattern", PatternType: 1, Resources: { XObject: { F: child } } }),
  );
  const resources = context.register(context.obj({ Pattern: { P: pattern } }));
  const addPage = () => doc.addPage().node.set(PDFName.of("Resources"), resources);
  const preflight = async () => preflightPdfBytes(await doc.save({ useObjectStreams: false }), 2000000);
  for (let i = 0; i < 4; i++) addPage();
  await expect(preflight()).resolves.toEqual({ compressed: false });
  addPage();
  await expect(preflight()).rejects.toMatchObject({ reason: "too_large" });
});

it("checks late duplicates even when physical definitions outnumber the xref entry limit", async () => {
  const body = Array.from({ length: 100_001 }, (_, i) => `${i + 1} 0 obj 0 endobj\n`).join("");
  const checkBody = (tail: string) => preflightPdfBytes(appendMinimalXref([encode(`%PDF-1.4\n${body}${tail}`)]), 5_000_000);
  await expect(checkBody("")).resolves.toEqual({ compressed: false });
  await expect(checkBody("100001 0 obj 1 endobj\n")).rejects.toMatchObject({ reason: "too_large" });
});

function buildType3Pdf(opts: {
  pageContents: readonly string[];
  glyphStreams: Readonly<Record<string, string>>;
  encoding?: string;
  extraXObjects?: Readonly<Record<string, { body: string; resources?: string }>>;
  fontResources?: string;
  extraFonts?: string;
}): string {
  const objs: string[] = ["", ""];
  const add = (value: string) => {
    objs.push(value);
    return objs.length;
  };
  const leafId = add(stream("q Q", form));
  const xobjEntries = [`/F ${leafId} 0 R`];
  for (const [name, xf] of Object.entries(opts.extraXObjects ?? {})) {
    const res = xf.resources ? ` /Resources << ${xf.resources} >>` : "";
    xobjEntries.push(`/${name} ${add(stream(xf.body, `${form}${res}`))} 0 R`);
  }
  const xobjDict = `/XObject << ${xobjEntries.join(" ")} >>`;
  const charProcEntries = Object.entries(opts.glyphStreams).map(([name, body]) => `/${name} ${add(stream(body))} 0 R`);
  const encEntry = opts.encoding === undefined ? "" : ` /Encoding ${opts.encoding}`;
  const fontResEntry = opts.fontResources === undefined ? ` /Resources << ${xobjDict} >>` : opts.fontResources;
  const type3Id = add(
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 10 10] /FontMatrix [0.001 0 0 0.001 0 0]${encEntry}${fontResEntry} /CharProcs << ${charProcEntries.join(" ")} >> >>`,
  );
  const type1Id = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const extraFonts = opts.extraFonts ? ` ${opts.extraFonts}` : "";
  const resources = `<< ${xobjDict} /Font << /T3 ${type3Id} 0 R /T1 ${type1Id} 0 R${extraFonts} >> >>`;
  const pageIds = opts.pageContents.map((content) => {
    const cid = add(stream(content));
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${cid} 0 R >>`);
  });
  objs[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;
  let pdf = "%PDF-1.4\n";
  let rows = "";
  for (const [i, value] of objs.entries()) {
    rows += row(pdf.length);
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
  }
  const prev = pdf.length;
  return `${pdf}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${prev}\n%%EOF\n`;
}

function showTextOp(op: "Tj" | "TJ" | "'" | '"', token: string): string {
  if (op === "Tj") return `${token} Tj`;
  if (op === "'") return `${token} '`;
  if (op === '"') return `0 0 ${token} "`;
  return `[${token} -10 ${token}] TJ`;
}

it("rejects the bounded Type3 amplification reproducer shape (2000 glyph draws x 100 inner Do calls)", async () => {
  const pdf = buildType3Pdf({
    pageContents: [`BT /T3 10 Tf (${"a".repeat(2000)}) Tj ET`],
    glyphStreams: { a: "/F Do ".repeat(100) },
    encoding: "<< /Type /Encoding /Differences [97 /a] >>",
  });
  expect(pdf.length).toBeLessThan(10_000);
  await expect(check(pdf)).rejects.toMatchObject({ reason: "too_large" });
});

it("property: weights Type3 Do calls across Tj, TJ, ', \", escapes, hex strings, and multi-page totals", async () => {
  await runAsyncProperty({
    name: "type3 draw weighting across text-showing operators",
    runs: 16,
    baseSeed: 0x7303_0001,
    generate: (rng) => ({
      op: rng.pick<"Tj" | "TJ" | "'" | '"'>(["Tj", "TJ", "'", '"']),
      encodingKind: rng.pick<"literal" | "octal" | "continuation" | "hex">(["literal", "octal", "continuation", "hex"]),
      innerCalls: rng.int(10, 40),
    }),
    check: async ({ op, encodingKind, innerCalls }) => {
      const unitsPerOp = op === "TJ" ? 2 : 1;
      const underDraws = Math.floor(4096 / (innerCalls * unitsPerOp));
      const overDraws = underDraws + 1;
      const makeToken = (count: number) => {
        if (encodingKind === "literal") return `(${"a".repeat(count)})`;
        if (encodingKind === "octal") return `(${"\\141".repeat(count)})`;
        if (encodingKind === "continuation") return `(${"a\\\n".repeat(count)})`;
        return `<${"61".repeat(count)}>`;
      };
      const build = (count: number) =>
        buildType3Pdf({
          pageContents: [`BT /T3 10 Tf ${showTextOp(op, makeToken(count))} ET`],
          glyphStreams: { a: "/F Do ".repeat(innerCalls) },
          encoding: "/WinAnsiEncoding",
        });
      await expect(check(build(underDraws))).resolves.toEqual({ compressed: false });
      await expect(check(build(overDraws))).rejects.toMatchObject({ reason: "too_large" });
    },
  });

  const pageBody = `BT /T3 10 Tf (${"a".repeat(400)}) Tj ET`;
  const multiPage = (pages: number) =>
    buildType3Pdf({
      pageContents: Array.from({ length: pages }, () => pageBody),
      glyphStreams: { a: "/F Do ".repeat(10) },
      encoding: "/WinAnsiEncoding",
    });
  await expect(check(multiPage(4))).resolves.toEqual({ compressed: false });
  await expect(check(multiPage(5))).rejects.toMatchObject({ reason: "too_large" });
});

it("rejects Type3 vector-path effective-byte bombs per page and across pages while accepting benign Type3 text", async () => {
  const heavyGlyph = "0 0 m 10 10 l S\n".repeat(600);
  const pageBomb = buildType3Pdf({
    pageContents: [`BT /T3 10 Tf (${"a".repeat(2000)}) Tj ET`],
    glyphStreams: { a: heavyGlyph },
    encoding: "/WinAnsiEncoding",
  });
  await expect(check(pageBomb)).rejects.toMatchObject({ reason: "too_large" });

  const perPageOk = `BT /T3 10 Tf (${"a".repeat(1400)}) Tj ET`;
  const totalBomb = (pages: number) =>
    buildType3Pdf({
      pageContents: Array.from({ length: pages }, () => perPageOk),
      glyphStreams: { a: heavyGlyph },
      encoding: "/WinAnsiEncoding",
    });
  await expect(check(totalBomb(4))).resolves.toEqual({ compressed: false });
  await expect(check(totalBomb(5))).rejects.toMatchObject({ reason: "too_large" });

  const benign = buildType3Pdf({
    pageContents: [`BT /T3 10 Tf (${"abcde".repeat(800)}) Tj ET`],
    glyphStreams: {
      a: "500 0 d0 0 0 10 10 re f",
      b: "500 0 d0 1 1 8 8 re S",
      c: "500 0 d0 0 0 m 10 10 l S",
      d: "500 0 d0 2 2 6 6 re f",
      e: "500 0 d0 0 5 m 10 5 l S",
    },
    encoding: "/WinAnsiEncoding",
  });
  await expect(check(benign)).resolves.toEqual({ compressed: false });
});

it("charges Type3 draws inside Form XObjects and nested CharProcs streams and rejects cycles", async () => {
  const inFormWithTf = buildType3Pdf({
    pageContents: ["/Box Do ".repeat(50)],
    glyphStreams: { a: "/F Do ".repeat(10) },
    encoding: "/WinAnsiEncoding",
    extraXObjects: { Box: { body: `BT /T3 10 Tf (${"a".repeat(10)}) Tj ET` } },
  });
  await expect(check(inFormWithTf)).rejects.toMatchObject({ reason: "too_large" });

  const inFormInheritedFont = buildType3Pdf({
    pageContents: ["BT /T3 10 Tf /Box Do ET"],
    glyphStreams: { a: "/F Do ".repeat(100) },
    encoding: "/WinAnsiEncoding",
    extraXObjects: { Box: { body: `(${"a".repeat(50)}) Tj` } },
  });
  await expect(check(inFormInheritedFont)).rejects.toMatchObject({ reason: "too_large" });

  const nestedCharProc = buildType3Pdf({
    pageContents: [`BT /T3 10 Tf (${"a".repeat(50)}) Tj ET`],
    glyphStreams: { a: `BT /T3 10 Tf (${"b".repeat(10)}) Tj ET`, b: "/F Do ".repeat(10) },
    encoding: "/WinAnsiEncoding",
    fontResources: "",
  });
  await expect(check(nestedCharProc)).rejects.toMatchObject({ reason: "too_large" });

  const cyclicCharProc = buildType3Pdf({
    pageContents: ["BT /T3 10 Tf (a) Tj ET"],
    glyphStreams: { a: "BT /T3 10 Tf (a) Tj ET" },
    encoding: "/WinAnsiEncoding",
    fontResources: "",
  });
  await expect(check(cyclicCharProc)).rejects.toMatchObject({ reason: "too_complex" });
});

it("property: tracks q/Q font switching and falls back conservatively on unbalanced Q", async () => {
  await runAsyncProperty({
    name: "q/Q font stacking isolates Type3 from Type1 draws",
    runs: 12,
    baseSeed: 0x7303_0002,
    generate: (rng) => ({ depth: rng.int(1, 5), type1Draws: rng.int(200, 500), type3Draws: rng.int(1, 20) }),
    check: async ({ depth, type1Draws, type3Draws }) => {
      const open = "q ".repeat(depth);
      const close = "Q ".repeat(depth);
      const benign = buildType3Pdf({
        pageContents: [`BT /T1 10 Tf ${open}/T3 10 Tf (${"a".repeat(type3Draws)}) Tj ${close}(${"a".repeat(type1Draws)}) Tj ET`],
        glyphStreams: { a: "/F Do ".repeat(50) },
        encoding: "/WinAnsiEncoding",
      });
      await expect(check(benign)).resolves.toEqual({ compressed: false });

      const unbalanced = buildType3Pdf({
        pageContents: [`BT /T1 10 Tf ${open}/T3 10 Tf ${close}Q (${"a".repeat(100)}) Tj ET`],
        glyphStreams: { a: "/F Do ".repeat(50) },
        encoding: "/WinAnsiEncoding",
      });
      await expect(check(unbalanced)).rejects.toMatchObject({ reason: "too_large" });
    },
  });
});

it("property: resolves base encodings and /Differences arrays and falls back on ambiguous encoding or text operands", async () => {
  await runAsyncProperty({
    name: "base encodings and Differences map character codes to CharProcs",
    runs: 12,
    baseSeed: 0x7303_0003,
    generate: (rng) => ({ base: rng.pick(["/WinAnsiEncoding", "/MacRomanEncoding", "/StandardEncoding"]), code: rng.int(1, 250) }),
    check: async ({ base, code }) => {
      const hexByte = code.toString(16).padStart(2, "0");
      const pdf = buildType3Pdf({
        pageContents: [`BT /T3 10 Tf <${hexByte.repeat(50)}> Tj ET`],
        glyphStreams: { boom: "/F Do ".repeat(100), safe: "q Q" },
        encoding: `<< /Type /Encoding /BaseEncoding ${base} /Differences [${code} /boom] >>`,
      });
      await expect(check(pdf)).rejects.toMatchObject({ reason: "too_large" });
    },
  });

  const missingEncoding = buildType3Pdf({
    pageContents: [`BT /T3 10 Tf (${"x".repeat(50)}) Tj ET`],
    glyphStreams: { heavy: "/F Do ".repeat(100), light: "q Q" },
  });
  await expect(check(missingEncoding)).rejects.toMatchObject({ reason: "too_large" });

  for (const malformed of [
    "BT /T3 10 Tf 123 Tj ET",
    "BT /T3 10 Tf [(a) /bad] TJ ET",
    "BT /T3 10 Tf <zz> Tj ET",
    "BT /T3 10 Tf (a) TjQ ET",
  ]) {
    const pdf = buildType3Pdf({ pageContents: [malformed], glyphStreams: { a: "q Q" }, encoding: "/WinAnsiEncoding" });
    await expect(check(pdf), malformed).rejects.toMatchObject({ reason: "too_complex" });
  }
});

it("falls back conservatively after exceeding the q/Q save-stack limit instead of restoring a stale non-Type3 font", async () => {
  const deepSave = "q ".repeat(256);
  const deepRestore = "Q ".repeat(256);
  const singleOverflow = buildType3Pdf({
    pageContents: [`BT /T1 10 Tf ${deepSave}/T3 10 Tf q Q (${"a".repeat(100)}) Tj ${deepRestore}ET`],
    glyphStreams: { a: "/F Do ".repeat(50) },
    encoding: "/WinAnsiEncoding",
  });
  await expect(check(singleOverflow)).rejects.toMatchObject({ reason: "too_large" });

  const nestedOverflow = buildType3Pdf({
    pageContents: [`BT /T1 10 Tf ${deepSave}/T3 10 Tf q q Q /T1 10 Tf Q (${"a".repeat(100)}) Tj ${deepRestore}ET`],
    glyphStreams: { a: "/F Do ".repeat(50) },
    encoding: "/WinAnsiEncoding",
  });
  await expect(check(nestedOverflow)).rejects.toMatchObject({ reason: "too_large" });

  const restoredBaseFrame = buildType3Pdf({
    pageContents: [`BT /T1 10 Tf ${deepSave}/T3 10 Tf q Q Q (${"a".repeat(200)}) Tj ${"Q ".repeat(255)}ET`],
    glyphStreams: { a: "/F Do ".repeat(50) },
    encoding: "/WinAnsiEncoding",
  });
  await expect(check(restoredBaseFrame)).resolves.toEqual({ compressed: false });
});

it("completes in linear time on 2,000-entry shared /Annots and /ExtGState dictionaries while preserving multiplicity accounting", async () => {
  const buildSharedAnnots = async (entries: number, keys: number, body?: string) => {
    const doc = await PDFDocument.create();
    const child = doc.context.register(doc.context.stream("q Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
    const apExtra = body
      ? {
          N: doc.context.register(
            doc.context.stream(body, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10], Resources: { XObject: { F: child } } }),
          ),
        }
      : {};
    const apRef = doc.context.register(
      doc.context.obj({ ...apExtra, ...Object.fromEntries(Array.from({ length: keys }, (_, i) => [`K${i}`, i])) }),
    );
    const annotRef = doc.context.register(
      doc.context.obj({ Subtype: "Widget", AP: apRef, ...Object.fromEntries(Array.from({ length: keys }, (_, i) => [`A${i}`, i])) }),
    );
    doc.addPage().node.set(PDFName.of("Annots"), doc.context.obj(Array.from({ length: entries }, () => annotRef)));
    return doc.save({ useObjectStreams: false });
  };

  const buildSharedExtGState = async (entries: number, keys: number) => {
    const doc = await PDFDocument.create();
    const smaskRef = doc.context.register(doc.context.obj(Object.fromEntries(Array.from({ length: keys }, (_, i) => [`M${i}`, i]))));
    const gsRef = doc.context.register(
      doc.context.obj({ SMask: smaskRef, ...Object.fromEntries(Array.from({ length: keys }, (_, i) => [`G${i}`, i])) }),
    );
    const extGState = doc.context.obj(Object.fromEntries(Array.from({ length: entries }, (_, i) => [`E${i}`, gsRef])));
    const resources = doc.context.register(doc.context.obj({ ExtGState: extGState }));
    doc.addPage().node.set(PDFName.of("Resources"), resources);
    return doc.save({ useObjectStreams: false });
  };

  const annotsBytes = await buildSharedAnnots(2_000, 2_000);
  const annotsStats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
  await expect(preflightPdfBytes(annotsBytes, 5_000_000, { budgetStats: annotsStats })).resolves.toEqual({ compressed: false });
  expect(annotsStats.visitedNodes).toBe(2);

  const gsBytes = await buildSharedExtGState(2_000, 2_000);
  const gsStats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
  await expect(preflightPdfBytes(gsBytes, 5_000_000, { budgetStats: gsStats })).resolves.toEqual({ compressed: false });
  expect(gsStats.visitedNodes).toBe(2);

  const distinctDoc = await PDFDocument.create();
  const distinctAnnots = Array.from({ length: 50 }, (_, d) =>
    distinctDoc.context.register(
      distinctDoc.context.obj({ Subtype: "Widget", ...Object.fromEntries(Array.from({ length: 5_100 }, (_, i) => [`K${d}_${i}`, i])) }),
    ),
  );
  distinctDoc.addPage().node.set(PDFName.of("Annots"), distinctDoc.context.obj(distinctAnnots));
  await expect(preflightPdfBytes(await distinctDoc.save({ useObjectStreams: false }), 5_000_000)).rejects.toMatchObject({
    reason: "too_complex",
  });

  await expect(preflightPdfBytes(await buildSharedAnnots(40, 20, "/F Do ".repeat(100)), 5_000_000)).resolves.toEqual({ compressed: false });
  await expect(preflightPdfBytes(await buildSharedAnnots(41, 20, "/F Do ".repeat(100)), 5_000_000)).rejects.toMatchObject({
    reason: "too_large",
  });
});

it("property: rejects hex-escaped alias keys on checked PDF dictionaries with too_complex", async () => {
  const buildPdf = (objects: readonly string[]) => {
    let pdf = "%PDF-1.7\n";
    let rows = "";
    for (const [i, value] of objects.entries()) {
      rows += row(pdf.length);
      pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
    }
    const prev = pdf.length;
    return `${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${prev}\n%%EOF\n`;
  };
  const base = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << ${xobjects} >> /Contents 4 0 R >>`,
    stream("q Q"),
    stream("q Q", form),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const withObj = (index: number, value: string) => buildPdf(base.map((obj, i) => (i === index ? value : obj)));
  const cases = [
    { name: "Catalog/Pages", build: () => withObj(0, "<< /Type /Catalog /P#2361ges 2 0 R >>") },
    { name: "Pages/Kids", build: () => withObj(1, "<< /Type /Pages /Count 1 /#4bids [3 0 R] >>") },
    {
      name: "Page/Resources",
      build: () => withObj(2, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Res#6furces << ${xobjects} >> >>`),
    },
    { name: "Page/Contents", build: () => fixture("", "/C#6fntents 4 0 R", "q Q", "").pdf },
    { name: "Page/Annots", build: () => fixture("", "/Ann#6fts [<< /Subtype /Widget >>]", "q Q", "").pdf },
    { name: "Resources/XObject", build: () => fixture("/X#4fbject << /F 5 0 R >>", "", "q Q", "").pdf },
    { name: "Resources/Font", build: () => fixture("/F#6fnt << /H 6 0 R >>", "", "q Q", "").pdf },
    { name: "Stream/Filter", build: () => fixture("", "/Contents 4 0 R", "712051>", "/Fi#6cter /ASCIIHexDecode").pdf },
    { name: "Form/Subtype", build: () => withObj(4, stream("q Q", "/Type /XObject /S#2375btype /Form /BBox [0 0 10 10]")) },
    { name: "ExtGState/SMask", build: () => fixture("/ExtGState << /E << /S#4dask << /G 4 0 R >> >> >>", "", "q Q", form).pdf },
  ];
  await runAsyncProperty({
    name: "hex-escaped checked dictionary keys fail closed with too_complex",
    runs: 20,
    baseSeed: 0x7303_0004,
    generate: (rng) => rng.pick(cases),
    check: async ({ name, build }) => {
      await expect(check(build()), name).rejects.toMatchObject({ reason: "too_complex" });
    },
  });
  for (const item of cases) {
    await expect(check(item.build()), item.name).rejects.toMatchObject({ reason: "too_complex" });
  }
});

it("property: accepts benign custom hex-escaped dictionary keys when not queried", async () => {
  await runAsyncProperty({
    name: "benign custom hex-escaped keys do not trigger false too_complex",
    runs: 12,
    baseSeed: 0x7303_0005,
    generate: (rng) => ({
      customKey: rng.pick(["/Custom#20Key", "/Custom#2aKey", "/Meta#6fData", "/Vendor#4fTag"]),
      target: rng.pick(["page", "resources", "annot", "extgstate", "stream"] as const),
    }),
    check: async ({ customKey, target }) => {
      const resources =
        target === "resources"
          ? `${xobjects} ${customKey} 1`
          : target === "extgstate"
            ? `/ExtGState << /E << ${customKey} 1 >> >>`
            : xobjects;
      const extra =
        target === "page"
          ? `/Contents 4 0 R ${customKey} 1`
          : target === "annot"
            ? `/Contents 4 0 R /Annots [<< /Subtype /Widget ${customKey} 1 >>]`
            : "/Contents 4 0 R";
      const dict = target === "stream" ? `${customKey} 1` : "";
      await expect(check(fixture(resources, extra, "q Q", dict).pdf)).resolves.toEqual({ compressed: false });
    },
  });
});

it("rejects oversized /XObject dictionaries that exceed MAX_MEMO_VISITS with too_complex", async () => {
  const entries = Array.from({ length: 250_001 }, (_, i) => `/X${i} 5 0 R`).join(" ");
  const pdf = fixture(`/XObject << ${entries} >>`, "/Contents 4 0 R", "q Q", "").pdf;
  await expect(preflightPdfBytes(encode(pdf), 5_000_000)).rejects.toMatchObject({ reason: "too_complex" });
});

it("accepts 2,000 pages whose distinct resource dictionaries share fonts and forms", async () => {
  const doc = await PDFDocument.create();
  const font = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const xobject = doc.context.register(doc.context.stream("q Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
  const entries = (prefix: string, length: number, value: unknown) =>
    Object.fromEntries(Array.from({ length }, (_, i) => [`${prefix}${i}`, value])) as Record<string, number>;
  for (let page = 0; page < 2_000; page++) {
    const resources = doc.context.obj({ ...entries("K", 10, 0), Font: entries("H", 15, font), XObject: entries("X", 10, xobject) });
    doc.addPage().node.set(PDFName.of("Resources"), resources);
  }
  const stats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
  await expect(preflightPdfBytes(await doc.save({ useObjectStreams: false }), 5_000_000, { budgetStats: stats })).resolves.toEqual({
    compressed: false,
  });
  expect(stats.visitedNodes).toBe(2_001);
});
