import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PDFDocument, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ingestPdfPages } from "../../src/mcp/ingest/pages.js";
import { ingestLimitsFor, PdfPageCountError, preflightPdfBytes } from "../../src/security/limits.js";
import { HARDENED_PDFJS_OPTIONS, loadPdfJs } from "../../src/ui/upload/browser-pdf-loader.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const encoder = new TextEncoder();

interface RawPdfObj {
  id: number;
  body: string | Uint8Array;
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

function makeStreamObj(id: number, dictEntries: string, rawContent: Uint8Array, compress = false): RawPdfObj {
  const payload = compress ? new Uint8Array(deflateSync(rawContent)) : rawContent;
  const filter = compress ? " /Filter /FlateDecode" : "";
  const extra = dictEntries ? ` ${dictEntries}` : "";
  const head = encoder.encode(`<<${extra}${filter} /Length ${payload.byteLength} >>\nstream\n`);
  const tail = encoder.encode("\nendstream");
  return { id, body: concatBytes([head, payload, tail]) };
}

function assemblePdf(objects: readonly RawPdfObj[], rootId: number, trailerExtra = ""): Uint8Array<ArrayBuffer> {
  const sorted = [...objects].sort((a, b) => a.id - b.id);
  const maxId = sorted.reduce((m, obj) => Math.max(m, obj.id), 0);
  const parts: Uint8Array[] = [encoder.encode("%PDF-1.5\n")];
  let offset = parts[0]?.byteLength ?? 0;
  const offsets = new Map<number, number>();
  for (const obj of sorted) {
    offsets.set(obj.id, offset);
    const open = encoder.encode(`${obj.id} 0 obj\n`);
    const body = typeof obj.body === "string" ? encoder.encode(obj.body) : obj.body;
    const close = encoder.encode("\nendobj\n");
    parts.push(open, body, close);
    offset += open.byteLength + body.byteLength + close.byteLength;
  }
  const xrefOffset = offset;
  const xrefLines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id);
    xrefLines.push(off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`);
  }
  xrefLines.push(`trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  parts.push(encoder.encode(xrefLines.join("")));
  return concatBytes(parts);
}

function buildContentsReplayPdf(options: {
  repeats: number;
  payloadBytes: number;
  compress?: boolean;
  pages?: number;
}): Uint8Array<ArrayBuffer> {
  const pages = options.pages ?? 1;
  const unit = "BT /F1 10 Tf 72 720 Td (FORM 1099-B PROCEEDS 100.00) Tj ET\n";
  const count = Math.max(1, Math.ceil(options.payloadBytes / unit.length));
  const streamText = unit.repeat(count).slice(0, Math.max(unit.length, options.payloadBytes));
  const streamId = 4 + pages;
  const fontId = streamId + 1;
  const objects: RawPdfObj[] = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>` },
    makeStreamObj(streamId, "", encoder.encode(streamText), options.compress ?? true),
    { id: fontId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
  ];
  const contentsArray = `[${Array.from({ length: options.repeats }, () => `${streamId} 0 R`).join(" ")}]`;
  for (let i = 0; i < pages; i++) {
    objects.push({
      id: 3 + i,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentsArray} >>`,
    });
  }
  return assemblePdf(objects, 1);
}

function buildFormXObjectDagPdf(options: {
  depth: number;
  fanout: number;
  inheritedResources?: boolean;
  splitPageDo?: boolean;
  hexEscapeName?: boolean;
  omitInnerResources?: boolean;
}): Uint8Array<ArrayBuffer> {
  const fontId = 5;
  const firstFormId = 6;
  const formIds = Array.from({ length: options.depth + 1 }, (_, i) => firstFormId + i);
  const allXObjectEntries = formIds.map((id, i) => `/X${i} ${id} 0 R`).join(" ");
  const sharedResources = `<< /Font << /F1 ${fontId} 0 R >> /XObject << ${allXObjectEntries} >> >>`;

  const objects: RawPdfObj[] = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    {
      id: 2,
      body: options.inheritedResources
        ? `<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources ${sharedResources} >>`
        : "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    },
    { id: fontId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
  ];

  const firstInvokeName = options.hexEscapeName ? "/X#30" : "/X0";
  if (options.splitPageDo) {
    const partA = firstFormId + formIds.length;
    const partB = partA + 1;
    objects.push(makeStreamObj(partA, "", encoder.encode(`q ${firstInvokeName}`)));
    objects.push(makeStreamObj(partB, "", encoder.encode(" Do Q")));
    objects.push({
      id: 3,
      body: options.inheritedResources
        ? `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${partA} 0 R ${partB} 0 R] >>`
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${sharedResources} /Contents [${partA} 0 R ${partB} 0 R] >>`,
    });
  } else {
    objects.push(makeStreamObj(4, "", encoder.encode(`q ${firstInvokeName} Do Q`)));
    objects.push({
      id: 3,
      body: options.inheritedResources
        ? "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>"
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${sharedResources} /Contents 4 0 R >>`,
    });
  }

  for (let level = 0; level <= options.depth; level++) {
    const id = formIds[level] ?? firstFormId;
    const isLeaf = level === options.depth;
    const bodyText = isLeaf
      ? "BT /F1 10 Tf 10 10 Td (Leaf text) Tj ET"
      : Array.from({ length: options.fanout }, () => `/X${level + 1} Do`).join(" ");
    const resDict = options.omitInnerResources
      ? ""
      : isLeaf
        ? ` /Resources << /Font << /F1 ${fontId} 0 R >> >>`
        : ` /Resources << /XObject << /X${level + 1} ${formIds[level + 1]} 0 R >> >>`;
    objects.push(makeStreamObj(id, `/Type /XObject /Subtype /Form /BBox [0 0 100 100]${resDict}`, encoder.encode(bodyText), true));
  }
  return assemblePdf(objects, 1);
}

function buildFormXObjectCyclePdf(cycleLen: number, omitInnerResources = false): Uint8Array<ArrayBuffer> {
  const firstFormId = 5;
  const formIds = Array.from({ length: cycleLen }, (_, i) => firstFormId + i);
  const allEntries = formIds.map((id, i) => `/C${i} ${id} 0 R`).join(" ");
  const objects: RawPdfObj[] = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    {
      id: 3,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << ${allEntries} >> >> /Contents 4 0 R >>`,
    },
    makeStreamObj(4, "", encoder.encode("/C0 Do")),
  ];
  for (let i = 0; i < cycleLen; i++) {
    const nextIdx = (i + 1) % cycleLen;
    const res = omitInnerResources ? "" : ` /Resources << /XObject << /C${nextIdx} ${formIds[nextIdx]} 0 R >> >>`;
    objects.push(
      makeStreamObj(
        formIds[i] ?? firstFormId,
        `/Type /XObject /Subtype /Form /BBox [0 0 100 100]${res}`,
        encoder.encode(`/C${nextIdx} Do`),
      ),
    );
  }
  return assemblePdf(objects, 1);
}

function buildBenignReusePdf(options: { pages: number; checkboxesPerPage: number; inheritedResources?: boolean }): Uint8Array<ArrayBuffer> {
  const fontId = 3;
  const headerId = 4;
  const checkboxId = 5;
  const firstPageId = 6;
  const sharedRes = `<< /Font << /F1 ${fontId} 0 R >> /XObject << /Header ${headerId} 0 R /Check ${checkboxId} 0 R >> >>`;
  const pageIds = Array.from({ length: options.pages }, (_, i) => firstPageId + i * 2);
  const objects: RawPdfObj[] = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    {
      id: 2,
      body: options.inheritedResources
        ? `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${options.pages} /Resources ${sharedRes} >>`
        : `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${options.pages} >>`,
    },
    { id: fontId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    makeStreamObj(
      headerId,
      `/Type /XObject /Subtype /Form /BBox [0 0 400 40] /Resources << /Font << /F1 ${fontId} 0 R >> >>`,
      encoder.encode("BT /F1 12 Tf 0 20 Td (BROKERAGE STATEMENT 1099-B) Tj ET"),
      true,
    ),
    makeStreamObj(checkboxId, "/Type /XObject /Subtype /Form /BBox [0 0 10 10]", encoder.encode("0 0 10 10 re S"), true),
  ];
  for (let i = 0; i < options.pages; i++) {
    const pageId = firstPageId + i * 2;
    const contentId = pageId + 1;
    const checks = Array.from({ length: options.checkboxesPerPage }, () => "q /Check Do Q").join("\n");
    const pageText = `q /Header Do Q\n${checks}\nBT /F1 10 Tf 72 680 Td (Page ${i + 1} Proceeds 1250.00 Cost Basis 1000.00) Tj ET\n`;
    objects.push({
      id: pageId,
      body: options.inheritedResources
        ? `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R >>`
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${sharedRes} /Contents ${contentId} 0 R >>`,
    });
    objects.push(makeStreamObj(contentId, "", encoder.encode(pageText), true));
  }
  return assemblePdf(objects, 1);
}

const FORM_MARKER = "FORMREACHED";

interface InvocationCase {
  contents: readonly string[];
  xObjectKey?: string;
  formSubtype?: string;
  pageType?: string;
  trailerExtra?: string;
}

function buildInvocationPdf(options: InvocationCase, cyclic: boolean): Uint8Array<ArrayBuffer> {
  const key = options.xObjectKey ?? "/X0";
  const contentIds = options.contents.map((_, i) => 6 + i);
  const formBody = `BT /F1 10 Tf 10 10 Td (${FORM_MARKER}) Tj ET${cyclic ? " /Loop Do" : ""}`;
  return assemblePdf(
    [
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        id: 3,
        body: `<< ${options.pageType ?? "/Type /Page"} /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /XObject << ${key} 4 0 R >> >> /Contents [${contentIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
      },
      makeStreamObj(
        4,
        `/Type /XObject /Subtype ${options.formSubtype ?? "/Form"} /BBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> /XObject << /Loop 4 0 R >> >>`,
        encoder.encode(formBody),
      ),
      { id: 5, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
      ...options.contents.map((content, i) => makeStreamObj(contentIds[i] ?? 6, "", new Uint8Array(Buffer.from(content, "latin1")))),
    ],
    1,
    options.trailerExtra,
  );
}

async function pdfJsReachesForm(options: InvocationCase): Promise<boolean> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: buildInvocationPdf(options, false), ...HARDENED_PDFJS_OPTIONS });
  try {
    const page = await (await task.promise).getPage(1);
    const { items } = await page.getTextContent();
    return items.some((item) => "str" in item && item.str.includes(FORM_MARKER));
  } catch {
    return false;
  } finally {
    await task.destroy();
  }
}

async function expectBypassClosed(options: InvocationCase): Promise<void> {
  const label = JSON.stringify(options);
  expect(await pdfJsReachesForm(options), label).toBe(true);
  await expect(preflightPdfBytes(buildInvocationPdf(options, true), 20_000_000), label).rejects.toBeInstanceOf(PdfPageCountError);
}

describe("PDF preflight content replay and Form XObject budget guard", { timeout: 60_000 }, () => {
  it("property: rejects /Contents stream replay bombs with bounded budget stats and PdfPageCountError(too_large)", async () => {
    await runAsyncProperty({
      name: "contents replay bombs rejected with bounded work",
      runs: 10,
      baseSeed: 0xc017_0001,
      generate: (rng) => ({ repeats: rng.int(5, 25), payloadBytes: rng.pick([1024, 64 * 1024, 2 * 1024 * 1024]), compress: rng.bool() }),
      check: async ({ repeats, payloadBytes, compress }) => {
        const pdf = buildContentsReplayPdf({ repeats, payloadBytes, compress });
        const budgetStats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
        await expect(preflightPdfBytes(pdf, 20_000_000, { budgetStats })).rejects.toMatchObject({ reason: "too_large" });
        expect(budgetStats.visitedNodes).toBeGreaterThan(0);
        expect(budgetStats.visitedNodes).toBeLessThanOrEqual(3);
        expect(budgetStats.formEvaluations).toBe(0);
        expect(budgetStats.inflatedBytes).toBeLessThanOrEqual(payloadBytes);
      },
    });
  });

  it("rejects cross-page effective content byte amplification and excessive /Contents array entries", async () => {
    const crossPage = buildContentsReplayPdf({ repeats: 1, payloadBytes: 4 * 1024 * 1024, compress: true, pages: 20 });
    await expect(preflightPdfBytes(crossPage, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });

    const objects: RawPdfObj[] = [
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    ];
    const refs: string[] = [];
    for (let i = 0; i < 300; i++) {
      const id = 4 + i;
      refs.push(`${id} 0 R`);
      objects.push(makeStreamObj(id, "", encoder.encode("q Q")));
    }
    objects.push({ id: 3, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents [${refs.join(" ")}] >>` });
    const tooManyEntries = assemblePdf(objects, 1);
    await expect(preflightPdfBytes(tooManyEntries, 20_000_000)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("property: rejects exponential Form XObject /Do DAGs including inherited /Resources, split /Contents, and hex-escaped names", async () => {
    await runAsyncProperty({
      name: "form xobject dag bombs rejected with bounded work",
      runs: 12,
      baseSeed: 0xc017_0002,
      generate: (rng) => ({
        depth: rng.int(15, 20),
        fanout: rng.int(2, 3),
        inheritedResources: rng.bool(),
        splitPageDo: rng.bool(),
        hexEscapeName: rng.bool(),
        omitInnerResources: rng.bool(),
      }),
      check: async (params) => {
        const pdf = buildFormXObjectDagPdf(params);
        const budgetStats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
        let caught: unknown;
        try {
          await preflightPdfBytes(pdf, 20_000_000, { budgetStats });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(PdfPageCountError);
        expect(["too_large", "too_complex"]).toContain((caught as PdfPageCountError).reason);
        expect(budgetStats.visitedNodes).toBeGreaterThan(0);
        expect(budgetStats.visitedNodes).toBeLessThanOrEqual(3);
        expect(budgetStats.formEvaluations).toBeGreaterThan(0);
        expect(budgetStats.formEvaluations).toBeLessThanOrEqual(params.depth * 4);
        expect(budgetStats.inflatedBytes).toBeLessThanOrEqual(64 * 1024);
      },
    });
  });

  it("property: rejects Form XObject cycles and excessive linear nesting depth with too_complex", async () => {
    await runAsyncProperty({
      name: "form xobject cycles rejected with too_complex",
      runs: 8,
      baseSeed: 0xc017_0003,
      generate: (rng) => ({ cycleLen: rng.int(1, 5), omitInnerResources: rng.bool() }),
      check: async ({ cycleLen, omitInnerResources }) => {
        const pdf = buildFormXObjectCyclePdf(cycleLen, omitInnerResources);
        const budgetStats = { visitedNodes: 0, formEvaluations: 0, inflatedBytes: 0 };
        await expect(preflightPdfBytes(pdf, 20_000_000, { budgetStats })).rejects.toMatchObject({ reason: "too_complex" });
        expect(budgetStats.visitedNodes).toBeGreaterThan(0);
        expect(budgetStats.visitedNodes).toBeLessThanOrEqual(3);
        expect(budgetStats.formEvaluations).toBeGreaterThan(0);
        expect(budgetStats.formEvaluations).toBeLessThanOrEqual(cycleLen + 2);
        expect(budgetStats.inflatedBytes).toBeLessThanOrEqual(64 * 1024);
      },
    });

    const deepLinear = buildFormXObjectDagPdf({ depth: 18, fanout: 1 });
    await expect(preflightPdfBytes(deepLinear, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("rejects cyclic and overly deep page trees fail closed with too_complex", async () => {
    const cyclicTree = assemblePdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>" },
      ],
      1,
    );
    await expect(preflightPdfBytes(cyclicTree, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });

    const depth = 70;
    const objects: RawPdfObj[] = [{ id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" }];
    for (let i = 0; i < depth; i++) {
      const id = 2 + i;
      const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
      objects.push({ id, body: `<< /Type /Pages${parent} /Kids [${id + 1} 0 R] /Count 1 >>` });
    }
    objects.push({ id: 2 + depth, body: `<< /Type /Page /Parent ${1 + depth} 0 R /MediaBox [0 0 100 100] >>` });
    const deepTree = assemblePdf(objects, 1);
    await expect(preflightPdfBytes(deepTree, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("property: allows benign Form XObject reuse across pages and ignores /Name Do inside strings and comments", async () => {
    await runAsyncProperty({
      name: "benign form xobject reuse passes preflight",
      runs: 8,
      baseSeed: 0xc017_0004,
      generate: (rng) => ({ pages: rng.int(1, 25), checkboxesPerPage: rng.int(1, 20), inheritedResources: rng.bool() }),
      check: async (params) => {
        const pdf = buildBenignReusePdf(params);
        await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: false });
      },
    });

    const decoyStream = "BT /F1 10 Tf 72 720 Td (/C0 Do) Tj <2F433020446F> Tj ET\n% /C0 Do\n";
    const decoyPdf = assemblePdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          id: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> /XObject << /C0 5 0 R >> >> /Contents 4 0 R >>",
        },
        makeStreamObj(4, "", encoder.encode(decoyStream)),
        makeStreamObj(
          5,
          "/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /C0 5 0 R >> >>",
          encoder.encode("/C0 Do"),
        ),
        { id: 6, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
      ],
      1,
    );
    await expect(preflightPdfBytes(decoyPdf, 20_000_000)).resolves.toEqual({ compressed: false });

    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    page.drawText("Standard single page tax statement");
    const benignRaw = doc.context.register(PDFRawStream.of(doc.context.obj({ Length: 4 }), encoder.encode("q Q ")));
    page.node.addContentStream(benignRaw);
    const saved = await doc.save({ useObjectStreams: true });
    await expect(preflightPdfBytes(saved, 20_000_000)).resolves.toEqual({ compressed: true });
  });

  it("rejects /Contents replay and Form XObject DAG bombs in MCP ingestPdfPages triage and read modes while reading legitimate PDFs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-content-budget-"));
    const limits = ingestLimitsFor(true);
    try {
      const replayPath = join(dir, "replay-bomb.pdf");
      const dagPath = join(dir, "dag-bomb.pdf");
      const benignPath = join(dir, "benign-statement.pdf");

      writeFileSync(replayPath, buildContentsReplayPdf({ repeats: 10, payloadBytes: 2 * 1024 * 1024, compress: true }));
      writeFileSync(dagPath, buildFormXObjectDagPdf({ depth: 15, fanout: 2 }));
      writeFileSync(benignPath, buildBenignReusePdf({ pages: 3, checkboxesPerPage: 4, inheritedResources: true }));

      const expectedError = { error: "PDF could not be inspected locally. Review it manually." };

      for (const bombPath of [replayPath, dagPath]) {
        const triageRes = await ingestPdfPages({ paths: [bombPath], pdfPages: { mode: "triage" } }, limits);
        expect(triageRes).toEqual(expectedError);

        const readRes = await ingestPdfPages(
          { paths: [bombPath], pdfPages: { mode: "read", documentId: "taxharness-pdf-v1:1:0000", firstPage: 1, lastPage: 1 } },
          limits,
        );
        expect(readRes).toEqual(expectedError);
      }

      const benignTriage = await ingestPdfPages({ paths: [benignPath], pdfPages: { mode: "triage" } }, limits);
      expect("pageCount" in benignTriage && benignTriage.pageCount).toBe(3);
      if (!("documentId" in benignTriage)) throw new Error("expected triage success");
      const benignRead = await ingestPdfPages(
        { paths: [benignPath], pdfPages: { mode: "read", documentId: benignTriage.documentId, firstPage: 1, lastPage: 3 } },
        limits,
      );
      expect("pages" in benignRead && benignRead.pages.length).toBe(3);
      if (!("pages" in benignRead)) throw new Error("expected read success");
      const firstPage = benignRead.pages[0] as { text?: string };
      expect(firstPage.text).toContain("Page 1 Proceeds 1250.00");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("property: rejects every form invocation pdf.js performs despite junk tokens, detached operands, or malformed strings", async () => {
    await runAsyncProperty({
      name: "junk before Do cannot hide a form",
      runs: 24,
      baseSeed: 0xc017_0005,
      generate: (rng) => ({
        lead: rng.pick(["", "q ", "/Other ", "(text) Tj "]),
        invoke: rng.pick(["/X0 zz Do", "/X0 null Do", "/X0 zz null zz Do", "/X0 q Do", "/X0 DoQ", "<( > /X0 Do", "/X0 /F1 10 Tf Do"]),
        split: rng.bool(),
      }),
      check: async ({ lead, invoke, split }) => {
        const content = lead + invoke;
        const cut = content.lastIndexOf(" ");
        await expectBypassClosed({ contents: split ? [content.slice(0, cut), content.slice(cut)] : [content] });
      },
    });
  });

  it("property: inline image data cannot hide a following form invocation, while unambiguous inline images pass", async () => {
    const image = "BI /W 1 /H 1 /BPC 8 /CS /G";
    await runAsyncProperty({
      name: "inline image data cannot hide a form",
      runs: 16,
      baseSeed: 0xc017_0006,
      generate: (rng) => ({ data: rng.pick(["(", "<", "%", "<<", "[", "BI", "("]), gap: rng.pick([" ", "\n", "\r\n"]) }),
      check: async ({ data, gap }) => {
        await expectBypassClosed({ contents: [`${image} ID ${data}${gap}EI /X0 Do`] });
        await expectBypassClosed({ contents: [`${image} /F /AHx ID 00>${gap}EI /X0 Do ${data}`] });
        const benign = `q ${image} ID ${data}${gap}EI\nQ\n${image} ID x${gap}EI Q`;
        await expect(preflightPdfBytes(buildInvocationPdf({ contents: [benign] }, true), 20_000_000)).resolves.toEqual({
          compressed: false,
        });
      },
    });
    for (const content of [`${image} ID ( EI zz ( EI /X0 Do`, `${image} ID/ EIX0 Do`, "<< BI ID ( >> EI /X0 Do", `${image} ID (`]) {
      await expect(preflightPdfBytes(buildInvocationPdf({ contents: [content] }, true), 20_000_000), content).rejects.toMatchObject({
        reason: "too_complex",
      });
    }
  });

  it("matches hash-escaped and overlong XObject names and escaped form subtypes the way pdf.js does", async () => {
    const long = `/${"N".repeat(90)}`;
    for (const name of ["/X#2330", "/X#2a", "/X##30", "/X#4#30", long]) {
      await expectBypassClosed({ contents: [`${name} Do`], xObjectKey: name });
    }
    await expectBypassClosed({ contents: ["/X0 Do"], formSubtype: "/F#6frm" });
    const unrelated = buildInvocationPdf({ contents: ["/X1 Do"], xObjectKey: "/X#2330" }, true);
    await expect(preflightPdfBytes(unrelated, 20_000_000)).resolves.toEqual({ compressed: false });
  });

  it("fails closed on dangling /Encrypt, reports real encryption, and rejects files whose page tree is unreachable", async () => {
    await expectBypassClosed({ contents: ["/X0 Do"], trailerExtra: " /Encrypt 99 0 R" });
    const encrypted = buildInvocationPdf({ contents: ["q Q"], trailerExtra: " /Encrypt 5 0 R" }, false);
    await expect(preflightPdfBytes(encrypted, 20_000_000)).rejects.toMatchObject({ reason: "encrypted" });
    const orphanedPages = [
      { id: 1, body: "<< /Type /Catalog >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R >>" },
    ];
    for (const rootId of [1, 3, 9]) {
      await expect(preflightPdfBytes(assemblePdf(orphanedPages, rootId), 20_000_000)).rejects.toMatchObject({ reason: "unreadable" });
    }
  });

  it("treats a page-tree node without /Kids as a leaf page", async () => {
    for (const pageType of ["", "/Type /Pages", "/Type /Other"]) {
      const benign = { contents: ["q /X0 Do Q"], pageType };
      await expect(preflightPdfBytes(buildInvocationPdf(benign, false), 20_000_000), pageType).resolves.toEqual({ compressed: false });
      await expectBypassClosed(benign);
    }
  });
});
