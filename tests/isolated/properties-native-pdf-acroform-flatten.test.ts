import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodePDFRawStream,
  PDFArray,
  PDFBool,
  PDFCheckBox,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFTextField,
} from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { flattenPdfAcroForm } from "../../src/pipeline/native-pdf/native-pdf-flatten.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import {
  INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS,
  INGEST_MAX_PDF_ACROFORM_VALUE_CHARS,
  PdfPageCountError,
} from "../../src/security/index.js";
import { ingestErrorResponse } from "../../src/server/ingest/ingest-form.js";
import { formatIngestError } from "../../src/ui/upload/ingest-errors.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import {
  adversarialAcroFormPdfs,
  adversarialParentPageTreePdfs,
  buildAcroFormDeepChainPdf,
  buildAcroFormOversizedFieldsPdf,
} from "../helpers/pdf-hardening-fixtures.js";

function walkPdfs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkPdfs(full));
    else if (entry.name.endsWith(".pdf")) out.push(full);
  }
  return out.sort();
}

function decodeBase64PdfUrl(url: string): Uint8Array {
  const comma = url.indexOf(",");
  return Buffer.from(comma >= 0 ? url.slice(comma + 1) : "", "base64");
}

function extractPageXObjectText(pageDoc: PDFDocument): string {
  const page = pageDoc.getPage(0);
  const resources = page.node.Resources();
  const xobjects = resources?.lookup(PDFName.of("XObject"));
  if (!(xobjects instanceof PDFDict)) return "";
  const chunks: string[] = [];
  for (const key of xobjects.keys()) {
    const ref = xobjects.get(key);
    const stream = ref instanceof PDFRef ? pageDoc.context.lookup(ref) : ref;
    if (stream instanceof PDFRawStream) {
      const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      chunks.push(raw);
      for (const match of raw.matchAll(/<([0-9A-Fa-f]{2,})>/g)) {
        const hex = match[1];
        if (hex && hex.length % 2 === 0) chunks.push(Buffer.from(hex, "hex").toString("latin1"));
      }
    }
  }
  return chunks.join("\n");
}

function extractPageContentText(pageDoc: PDFDocument): string {
  const page = pageDoc.getPage(0);
  const contents = page.node.lookup(PDFName.of("Contents"));
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFRawStream) {
    streams.push(contents);
  } else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const entry = contents.lookup(i);
      if (entry instanceof PDFRawStream) streams.push(entry);
    }
  }
  return streams.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")).join("\n");
}

function parseWidgetDrawCommands(
  content: string,
): Array<{ clipRect: [number, number, number, number]; cm: [number, number, number, number, number, number]; xObject: string }> {
  const num = "(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)";
  const pattern = new RegExp(
    `q\\s+${num}\\s+${num}\\s+${num}\\s+${num}\\s+re\\s+W\\s+n\\s+${num}\\s+${num}\\s+${num}\\s+${num}\\s+${num}\\s+${num}\\s+cm\\s+/(FlatWidget\\d+)\\s+Do\\s+Q`,
    "g",
  );
  const out: Array<{ clipRect: [number, number, number, number]; cm: [number, number, number, number, number, number]; xObject: string }> =
    [];
  for (const match of content.matchAll(pattern)) {
    out.push({
      clipRect: [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])],
      cm: [Number(match[5]), Number(match[6]), Number(match[7]), Number(match[8]), Number(match[9]), Number(match[10])],
      xObject: match[11] ?? "",
    });
  }
  return out;
}

function applyAffineBox(
  bbox: readonly [number, number, number, number],
  formMatrix: readonly [number, number, number, number, number, number],
  ctm: readonly [number, number, number, number, number, number],
): [number, number, number, number] {
  const [bx1, by1, bx2, by2] = bbox;
  const [fa, fb, fc, fd, fe, ff] = formMatrix;
  const [ca, cb, cc, cd, ce, cf] = ctm;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [bx1, by1],
    [bx2, by1],
    [bx1, by2],
    [bx2, by2],
  ];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of corners) {
    const fx = fa * x + fc * y + fe;
    const fy = fb * x + fd * y + ff;
    const px = ca * fx + cc * fy + ce;
    const py = cb * fx + cd * fy + cf;
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  return [minX, minY, maxX, maxY];
}

function buildWidgetAppearancePdf(options: {
  rect: readonly [number, number, number, number];
  bbox?: readonly [number, number, number, number];
  matrix?: readonly number[];
  value?: string;
}): Uint8Array<ArrayBuffer> {
  const value = options.value ?? "FIELD_VAL";
  const body = `BT (${value}) Tj ET`;
  const bboxEntry = options.bbox ? `/BBox [${options.bbox.join(" ")}]` : "";
  const matrixEntry = options.matrix ? `/Matrix [${options.matrix.join(" ")}]` : "";
  return appendMinimalXref(
    [
      [
        "%PDF-1.4",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] >> >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] >>\nendobj",
        `5 0 obj\n<< /FT /Tx /T (f1) /Subtype /Widget /Rect [${options.rect.join(" ")}] /V (${value}) /AP << /N 6 0 R >> >>\nendobj`,
        `6 0 obj\n<< /Type /XObject /Subtype /Form ${bboxEntry} ${matrixEntry} /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
      ].join("\n"),
    ],
    "/Root 1 0 R",
  );
}

function buildXfaPdf(mode: "empty-fields" | "missing-fields" | "orphan-widget" | "hybrid"): Uint8Array<ArrayBuffer> {
  const xfaStream = "<xdp:xdp xmlns:xdp='http://ns.adobe.com/xdp/'/>";
  const body = "BT (HYBRID_OK) Tj ET";
  if (mode === "empty-fields" || mode === "missing-fields") {
    const fieldsEntry = mode === "empty-fields" ? "/Fields []" : "";
    return appendMinimalXref(
      [
        [
          "%PDF-1.4",
          `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << ${fieldsEntry} /XFA 4 0 R >> >>\nendobj`,
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj",
          `4 0 obj\n<< /Length ${xfaStream.length} >>\nstream\n${xfaStream}\nendstream\nendobj\n`,
        ].join("\n"),
      ],
      "/Root 1 0 R",
    );
  }
  const pageAnnots = mode === "hybrid" ? "/Annots [5 0 R]" : "";
  return appendMinimalXref(
    [
      [
        "%PDF-1.4",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] /XFA 4 0 R >> >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${pageAnnots} >>\nendobj`,
        `4 0 obj\n<< /Length ${xfaStream.length} >>\nstream\n${xfaStream}\nendstream\nendobj`,
        "5 0 obj\n<< /FT /Tx /T (hybrid_field) /Subtype /Widget /Rect [200 500 350 520] /V (HYBRID_OK) /AP << /N 6 0 R >> >>\nendobj",
        `6 0 obj\n<< /Type /XObject /Subtype /Form /BBox [200 500 350 520] /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`,
      ].join("\n"),
    ],
    "/Root 1 0 R",
  );
}

function buildDirectStreamAndCheckboxSubDictPdf(): Uint8Array<ArrayBuffer> {
  return appendMinimalXref(
    [
      [
        "%PDF-1.4",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R 6 0 R] >>\nendobj",
        "4 0 obj\n<< /Fields [5 0 R 6 0 R 7 0 R 8 0 R] >>\nendobj",
        "5 0 obj\n<< /FT /Btn /T (cb_no_off) /Subtype /Widget /Rect [10 10 26 26] /V /Off /AS /Off /AP << /N << /Yes 9 0 R >> >> >>\nendobj",
        "6 0 obj\n<< /FT /Tx /T (direct_stream) /Subtype /Widget /Rect [10 40 120 60] /V (DIRECT_OK) /AP << /N << /Type /XObject /Subtype /Form /BBox [0 0 110 20] /Length 22 >>\nstream\nBT (DIRECT_OK) Tj ET\n\nendstream >> >>\nendobj",
        "7 0 obj\n<< /FT /Tx /T (orphan_widget) /Subtype /Widget /Rect [10 80 120 100] /V (ORPHAN) >>\nendobj",
        "8 0 obj\n<< /FT /Tx /T (rich_blank) /Ff 33554432 /Subtype /Widget /Rect [10 110 120 130] >>\nendobj",
        "9 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 16 16] /Length 0 >>\nstream\n\nendstream\nendobj\n",
      ].join("\n"),
    ],
    "/Root 1 0 R",
  );
}

function buildCollidingXObjectKeysPdf(widgetCount: number, existingKeys: number): Uint8Array<ArrayBuffer> {
  const apRef = widgetCount + 5;
  const widgets: string[] = [];
  const refs: string[] = [];
  for (let i = 0; i < widgetCount; i++) {
    widgets.push(
      `${i + 5} 0 obj\n<< /FT /Tx /T (w${i}) /Subtype /Widget /Rect [${i % 200} 10 ${(i % 200) + 1} 11] /AP << /N ${apRef} 0 R >> >>\nendobj`,
    );
    refs.push(`${i + 5} 0 R`);
  }
  const keys: string[] = [];
  for (let i = 0; i < existingKeys; i++) keys.push(`/FlatWidget${i} 4 0 R`);
  return appendMinimalXref(
    [
      [
        "%PDF-1.4",
        `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${refs.join(" ")}] >> >>\nendobj`,
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /XObject << ${keys.join(" ")} >> >> /Annots [${refs.join(" ")}] >>\nendobj`,
        "4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 15 >>\nstream\nBT (KEEP) Tj ET\nendstream\nendobj",
        ...widgets,
        `${apRef} 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 17 >>\nstream\nBT (WIDGET) Tj ET\nendstream\nendobj\n`,
      ].join("\n"),
    ],
    "/Root 1 0 R",
  );
}

describe("openNativePdf safe AcroForm flattening", () => {
  describe("opens every unencrypted 2025 IRS and state PDF template cleanly without unreadable errors", () => {
    const batches = Array.from({ length: 6 }, (_, batch) => batch);
    const outcomes = new Map<number, Promise<{ opened: number; encrypted: number }>>();

    async function openBatch(batch: number) {
      const files = walkPdfs(join(process.cwd(), "assets/forms/2025")).filter((_, index) => index % batches.length === batch);
      let opened = 0;
      let encrypted = 0;
      for (const file of files) {
        const bytes = readFileSync(file);
        try {
          const doc = await openNativePdf(bytes, 100);
          expect(doc.pageCount, file).toBeGreaterThanOrEqual(1);
          const firstPageUrl = await doc.pageUrl(0);
          expect(firstPageUrl.startsWith("data:application/pdf;base64,"), file).toBe(true);
          opened += 1;
        } catch (error) {
          expect(error, file).toBeInstanceOf(PdfPageCountError);
          expect(error, file).toMatchObject({ reason: "encrypted" });
          encrypted += 1;
        }
      }
      return { opened, encrypted };
    }

    function outcomeOf(batch: number) {
      const outcome = outcomes.get(batch) ?? openBatch(batch);
      outcomes.set(batch, outcome);
      return outcome;
    }

    test.each(batches)(
      "batch %i",
      async (batch) => {
        const { opened, encrypted } = await outcomeOf(batch);
        expect(opened + encrypted).toBeGreaterThan(0);
      },
      60_000,
    );

    test("covers every template across the batches", async () => {
      const files = walkPdfs(join(process.cwd(), "assets/forms/2025"));
      expect(files.length).toBeGreaterThanOrEqual(105);
      let opened = 0;
      let encrypted = 0;
      for (const batch of batches) {
        const outcome = await outcomeOf(batch);
        opened += outcome.opened;
        encrypted += outcome.encrypted;
      }
      expect(opened).toBeGreaterThanOrEqual(105);
      expect(opened + encrypted).toBe(files.length);
    }, 360_000);
  });

  test("preserves filled text and checkbox values on real IRS and state templates with and without pre-rendered appearances", async () => {
    const templates = [
      join(process.cwd(), "assets/forms/2025/f1040.pdf"),
      join(process.cwd(), "assets/forms/2025/states/ga_500.pdf"),
      join(process.cwd(), "assets/forms/2025/states/oh_it1040.pdf"),
    ];

    for (const templatePath of templates) {
      for (const updateAppearancesOnSave of [true, false]) {
        const doc = await PDFDocument.load(readFileSync(templatePath), { updateMetadata: false });
        const form = doc.getForm();
        const firstPageRef = doc.getPage(0).ref;
        const fields = form.getFields();

        const textField = fields.find(
          (field): field is PDFTextField =>
            field instanceof PDFTextField &&
            field.acroField.getWidgets().some((widget) => {
              const p = widget.P();
              return p === undefined || p === firstPageRef;
            }),
        );
        const checkBox = fields.find(
          (field): field is PDFCheckBox =>
            field instanceof PDFCheckBox &&
            field.acroField.getWidgets().some((widget) => {
              const p = widget.P();
              return p === undefined || p === firstPageRef;
            }),
        );

        expect(textField instanceof PDFTextField, templatePath).toBe(true);
        const marker = "ADA98765";
        if (textField) {
          textField.setText(marker);
          if (!updateAppearancesOnSave) {
            for (const widget of textField.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
          }
        }
        if (checkBox) checkBox.check();
        if (!updateAppearancesOnSave) {
          const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
          if (acroForm instanceof PDFDict) acroForm.set(PDFName.of("NeedAppearances"), PDFBool.True);
        }

        const saved = await doc.save({ updateFieldAppearances: updateAppearancesOnSave });
        const opened = await openNativePdf(saved, 50);
        const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
        expect(pageDoc.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
        expect(pageDoc.getPage(0).node.get(PDFName.of("Annots"))).toBeUndefined();

        const xobjectText = extractPageXObjectText(pageDoc);
        expect(xobjectText, `${templatePath} (updateAppearances=${String(updateAppearancesOnSave)})`).toContain(marker);
      }
    }
  }, 30_000);

  it("handles missing /Off checkbox sub-dicts, direct /AP/N streams, orphaned widgets, and rich blank fields without getObjectRef scans", async () => {
    const spy = vi.spyOn(PDFContext.prototype, "getObjectRef");
    try {
      const opened = await openNativePdf(buildDirectStreamAndCheckboxSubDictPdf(), 10);
      expect(spy).not.toHaveBeenCalled();
      expect(opened.pageCount).toBe(1);
      const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
      expect(extractPageXObjectText(pageDoc)).toContain("DIRECT_OK");
    } finally {
      spy.mockRestore();
    }
  });

  it("sanitizes non-WinAnsi text when synthesizing missing appearances so filled values are preserved", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const form = doc.getForm();
    const text = form.createTextField("unicode.field");
    text.addToPage(page, { x: 20, y: 300, width: 200, height: 24 });
    text.setText("WAGES 12345 ✓");
    for (const widget of text.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
    const saved = await doc.save({ updateFieldAppearances: false });

    const opened = await openNativePdf(saved, 10);
    const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
    expect(extractPageXObjectText(pageDoc)).toContain("WAGES 12345 ?");
  });

  it("names flattened widget XObjects without linear key scans and never overwrites existing page XObjects", async () => {
    const spy = vi.spyOn(PDFDict.prototype, "uniqueKey");
    try {
      const opened = await openNativePdf(buildCollidingXObjectKeysPdf(500, 2_000), 10);
      expect(spy).not.toHaveBeenCalled();
      const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
      const xobjects = pageDoc.getPage(0).node.Resources()?.lookup(PDFName.of("XObject"));
      expect(xobjects).toBeInstanceOf(PDFDict);
      if (!(xobjects instanceof PDFDict)) return;
      expect(xobjects.keys()).toHaveLength(2_500);
      const text = extractPageXObjectText(pageDoc);
      expect(text).toContain("KEEP");
      expect(text).toContain("WIDGET");
    } finally {
      spy.mockRestore();
    }
  }, 30_000);

  it("still fails closed on adversarial AcroForm graphs, page-tree cycles, and field bounds", async () => {
    for (const pdf of [...adversarialAcroFormPdfs(), ...adversarialParentPageTreePdfs()]) {
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
    }
    await expect(openNativePdf(buildAcroFormDeepChainPdf(33), 10)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(openNativePdf(buildAcroFormOversizedFieldsPdf(10_001), 10)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("sanitizes large multiline non-WinAnsi values via set lookup without per-character encodeText calls", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const form = doc.getForm();
    const text = form.createTextField("unicode.multiline");
    text.enableMultiline();
    text.addToPage(page, { x: 20, y: 100, width: 300, height: 200 });
    text.setText(`FIRST ✓\nSECOND ★\r\n${"✓".repeat(3_500)}`);
    for (const widget of text.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
    const saved = await doc.save({ updateFieldAppearances: false });

    const encodeSpy = vi.spyOn(PDFFont.prototype, "encodeText");
    try {
      const opened = await openNativePdf(saved, 10);
      expect(encodeSpy.mock.calls.length).toBeLessThan(200);
      const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
      const xobjectText = extractPageXObjectText(pageDoc);
      expect(xobjectText).toContain("FIRST ?");
      expect(xobjectText).toContain("SECOND ?");
      expect(xobjectText).toContain("????");
    } finally {
      encodeSpy.mockRestore();
    }
  });

  it("enforces value length and widget-weighted text synthesis budgets directly in flattenPdfAcroForm", async () => {
    const oversizedDoc = await PDFDocument.create();
    const oversizedPage = oversizedDoc.addPage([400, 400]);
    const oversizedField = oversizedDoc.getForm().createTextField("oversized");
    oversizedField.addToPage(oversizedPage, { x: 20, y: 300, width: 200, height: 24 });
    oversizedField.setText("A".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS + 1));
    await expect(flattenPdfAcroForm(oversizedDoc, oversizedDoc.getPages())).rejects.toMatchObject({ reason: "too_large" });

    const amplifiedDoc = await PDFDocument.create();
    const amplifiedPage = amplifiedDoc.addPage([400, 400]);
    const amplifiedField = amplifiedDoc.getForm().createTextField("amplified");
    const valueLen = 4_000;
    const widgetsOverCap = Math.floor(INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS / valueLen) + 1;
    for (let i = 0; i < widgetsOverCap; i++) {
      amplifiedField.addToPage(amplifiedPage, { x: 10, y: 10, width: 50, height: 12 });
    }
    amplifiedField.setText("B".repeat(valueLen));
    await expect(flattenPdfAcroForm(amplifiedDoc, amplifiedDoc.getPages())).rejects.toMatchObject({ reason: "too_large" });

    const multiSelectDoc = await PDFDocument.create();
    const multiSelectPage = multiSelectDoc.addPage([400, 400]);
    const optionList = multiSelectDoc.getForm().createOptionList("choices");
    optionList.enableMultiselect();
    const optA = "A".repeat(2_049);
    const optB = "B".repeat(2_048);
    optionList.setOptions([optA, optB]);
    optionList.select([optA, optB]);
    optionList.addToPage(multiSelectPage, { x: 20, y: 200, width: 200, height: 80 });
    await expect(flattenPdfAcroForm(multiSelectDoc, multiSelectDoc.getPages())).rejects.toMatchObject({ reason: "too_large" });
  });

  it("maps page-space non-zero /BBox appearances into exact /Rect bounds without double translation", async () => {
    const pdf = buildWidgetAppearancePdf({ rect: [200, 500, 350, 520], bbox: [200, 500, 350, 520], value: "NONZERO_BBOX" });
    const opened = await openNativePdf(pdf, 10);
    const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
    const draws = parseWidgetDrawCommands(extractPageContentText(pageDoc));
    expect(draws).toHaveLength(1);
    const draw = draws[0];
    expect(draw?.clipRect).toEqual([200, 500, 150, 20]);
    expect(draw?.cm).toEqual([1, 0, 0, 1, 0, 0]);
    const effective = applyAffineBox([200, 500, 350, 520], [1, 0, 0, 1, 0, 0], draw?.cm ?? [0, 0, 0, 0, 0, 0]);
    expect(effective).toEqual([200, 500, 350, 520]);
    expect(extractPageXObjectText(pageDoc)).toContain("NONZERO_BBOX");
  });

  it("scales non-unit /BBox appearances accurately into /Rect", async () => {
    const pdf = buildWidgetAppearancePdf({ rect: [100, 400, 250, 420], bbox: [0, 0, 300, 40], value: "SCALED_BBOX" });
    const opened = await openNativePdf(pdf, 10);
    const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
    const draws = parseWidgetDrawCommands(extractPageContentText(pageDoc));
    expect(draws).toHaveLength(1);
    const draw = draws[0];
    expect(draw?.clipRect).toEqual([100, 400, 150, 20]);
    expect(draw?.cm[0]).toBeCloseTo(0.5, 6);
    expect(draw?.cm[3]).toBeCloseTo(0.5, 6);
    expect(draw?.cm[4]).toBeCloseTo(100, 6);
    expect(draw?.cm[5]).toBeCloseTo(400, 6);
    const effective = applyAffineBox([0, 0, 300, 40], [1, 0, 0, 1, 0, 0], draw?.cm ?? [0, 0, 0, 0, 0, 0]);
    expect(effective[0]).toBeCloseTo(100, 6);
    expect(effective[1]).toBeCloseTo(400, 6);
    expect(effective[2]).toBeCloseTo(250, 6);
    expect(effective[3]).toBeCloseTo(420, 6);
    expect(effective[2] - effective[0]).toBeCloseTo(150, 6);
    expect(effective[3] - effective[1]).toBeCloseTo(20, 6);
  });

  it("maps appearances with non-identity /Matrix translation and rotation into /Rect", async () => {
    const translated = buildWidgetAppearancePdf({
      rect: [200, 300, 300, 320],
      bbox: [0, 0, 100, 20],
      matrix: [1, 0, 0, 1, 50, -30],
      value: "TRANSLATED_MATRIX",
    });
    const openedTranslated = await openNativePdf(translated, 10);
    const translatedPage = await PDFDocument.load(decodeBase64PdfUrl(await openedTranslated.pageUrl(0)), { updateMetadata: false });
    const translatedDraws = parseWidgetDrawCommands(extractPageContentText(translatedPage));
    expect(translatedDraws).toHaveLength(1);
    const translatedEffective = applyAffineBox([0, 0, 100, 20], [1, 0, 0, 1, 50, -30], translatedDraws[0]?.cm ?? [0, 0, 0, 0, 0, 0]);
    expect(translatedEffective).toEqual([200, 300, 300, 320]);

    const rotated = buildWidgetAppearancePdf({
      rect: [50, 100, 90, 300],
      bbox: [0, 0, 100, 20],
      matrix: [0, 1, -1, 0, 20, 0],
      value: "ROTATED_MATRIX",
    });
    const openedRotated = await openNativePdf(rotated, 10);
    const rotatedPage = await PDFDocument.load(decodeBase64PdfUrl(await openedRotated.pageUrl(0)), { updateMetadata: false });
    const rotatedDraws = parseWidgetDrawCommands(extractPageContentText(rotatedPage));
    expect(rotatedDraws).toHaveLength(1);
    const rotatedEffective = applyAffineBox([0, 0, 100, 20], [0, 1, -1, 0, 20, 0], rotatedDraws[0]?.cm ?? [0, 0, 0, 0, 0, 0]);
    expect(rotatedEffective).toEqual([50, 100, 90, 300]);
  });

  it("skips degenerate or malformed /BBox, /Rect, and /Matrix geometry without emitting NaN or Infinity", async () => {
    const cases: Uint8Array[] = [
      buildWidgetAppearancePdf({ rect: [10, 20, 110, 40], bbox: [10, 10, 10, 20] }),
      buildWidgetAppearancePdf({ rect: [10, 20, 110, 40] }),
      buildWidgetAppearancePdf({ rect: [10, 20, 10, 40], bbox: [0, 0, 100, 20] }),
      buildWidgetAppearancePdf({ rect: [10, 20, 110, 40], bbox: [0, 0, 100, 20], matrix: [1, 0, 0] }),
    ];
    for (const pdf of cases) {
      const opened = await openNativePdf(pdf, 10);
      const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
      const content = extractPageContentText(pageDoc);
      expect(content).not.toMatch(/NaN|Infinity/);
      expect(parseWidgetDrawCommands(content)).toHaveLength(0);
    }
  });

  it("rejects XFA-only PDFs explicitly with unsupported_xfa and maps to HTTP 400 with print-to-PDF guidance", async () => {
    for (const mode of ["empty-fields", "missing-fields", "orphan-widget"] as const) {
      await expect(openNativePdf(buildXfaPdf(mode), 10), mode).rejects.toMatchObject({ reason: "unsupported_xfa" });
    }

    const response = ingestErrorResponse(new PdfPageCountError("unsupported_xfa"));
    expect(response?.status).toBe(400);
    const payload: unknown = await response?.json();
    expect(payload).toMatchObject({ error: "unsupported_xfa_pdf" });
    expect(String(JSON.stringify(payload))).toMatch(/print|save/i);
    expect(String(JSON.stringify(payload))).toMatch(/static PDF/i);

    const uiMessage = formatIngestError("unsupported_xfa_pdf", 400, { filename: "dynamic-tax.pdf" });
    expect(uiMessage).toContain("dynamic-tax.pdf");
    expect(uiMessage).toMatch(/print or save it as a static PDF/i);
  });

  it("accepts hybrid XFA and AcroForm PDFs with page-bound widgets and flattens them accurately", async () => {
    const opened = await openNativePdf(buildXfaPdf("hybrid"), 10);
    expect(opened.pageCount).toBe(1);
    const pageDoc = await PDFDocument.load(decodeBase64PdfUrl(await opened.pageUrl(0)), { updateMetadata: false });
    expect(pageDoc.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
    expect(extractPageXObjectText(pageDoc)).toContain("HYBRID_OK");
    const draws = parseWidgetDrawCommands(extractPageContentText(pageDoc));
    expect(draws).toHaveLength(1);
    expect(draws[0]?.clipRect).toEqual([200, 500, 150, 20]);
    expect(draws[0]?.cm).toEqual([1, 0, 0, 1, 0, 0]);
  });
});
