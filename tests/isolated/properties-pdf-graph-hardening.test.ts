import { PDFContext, PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { validatePdfPageTreeBounded } from "../../src/export/pdf/pdf-page-tree-bounded.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import {
  countPdfPagesAsync,
  INGEST_MAX_PDF_ACROFORM_DEPTH,
  INGEST_MAX_PDF_ACROFORM_FIELDS,
  INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS,
  INGEST_MAX_PDF_ACROFORM_VALUE_CHARS,
  INGEST_MAX_PDF_ANNOTATIONS,
  INGEST_MAX_PDF_PAGE_TREE_DEPTH,
  INGEST_MAX_PDF_PAGE_TREE_NODES,
  PdfPageCountError,
  validatePdfAcroForm,
} from "../../src/security/index.js";
import { ascii } from "../helpers/hardening-harness.js";
import {
  adversarialAcroFormPdfs,
  adversarialParentPageTreePdfs,
  buildAcroFormDeepChainPdf,
  buildAcroFormOversizedFieldsPdf,
  buildDeepPageTreePdf,
  buildEmptyAcroFormPdf,
  buildOmittedParentPagePdf,
  buildUnboundWidgetsPdf,
  buildValidAcroFormPdf,
} from "../helpers/pdf-hardening-fixtures.js";

describe("AcroForm graph and page tree /Parent validation", () => {
  it("openNativePdf rejects AcroForm DAGs, /Kids cycles, and /Parent cycles while flattening valid AcroForms", async () => {
    for (const pdf of adversarialAcroFormPdfs()) {
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
    }
    const valid = await openNativePdf(await buildValidAcroFormPdf(), 10);
    expect(valid.pageCount).toBe(1);
    expect((await valid.pageUrl(0)).startsWith("data:application/pdf;base64,")).toBe(true);
  });

  it("page tree validators reject self-parent roots, two-node /Parent cycles, and mismatched /Parent links", async () => {
    const loadOpts = { ignoreEncryption: true, updateMetadata: false, capNumbers: true };
    for (const pdf of adversarialParentPageTreePdfs()) {
      await expect(openNativePdf(pdf, 10)).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf)).rejects.toMatchObject({ reason: "too_complex" });
      expect(validatePdfPageTreeBounded(await PDFDocument.load(pdf, loadOpts), 10, 100)).toBe("too_complex");
    }
    const omitted = buildOmittedParentPagePdf();
    expect(await countPdfPagesAsync(omitted)).toBe(1);
    expect((await openNativePdf(omitted, 10)).pageCount).toBe(1);
    expect(validatePdfPageTreeBounded(await PDFDocument.load(omitted, loadOpts), 10, 100)).toBeNull();
  });
});

describe("AcroForm depth/field bounds and pageUrl error mapping", () => {
  it("rejects AcroForm field hierarchies deeper than the depth cap with too_complex", async () => {
    const tooDeep = buildAcroFormDeepChainPdf(INGEST_MAX_PDF_ACROFORM_DEPTH + 1);
    await expect(openNativePdf(tooDeep, 10)).rejects.toMatchObject({ reason: "too_complex" });
    const doc = await PDFDocument.load(tooDeep, { updateMetadata: false, capNumbers: true });
    await expect(validatePdfAcroForm(doc)).rejects.toMatchObject({ reason: "too_complex" });
  });

  it("rejects AcroForms exceeding the field count cap with too_large", async () => {
    const oversized = buildAcroFormOversizedFieldsPdf(INGEST_MAX_PDF_ACROFORM_FIELDS + 1);
    await expect(openNativePdf(oversized, 10)).rejects.toMatchObject({ reason: "too_large" });
    const doc = await PDFDocument.load(oversized, { updateMetadata: false, capNumbers: true });
    await expect(validatePdfAcroForm(doc)).rejects.toMatchObject({ reason: "too_large" });
  });

  it("allows benign /AcroForm dicts with missing or empty /Fields arrays", async () => {
    for (const withEmptyArray of [false, true]) {
      const pdf = buildEmptyAcroFormPdf(withEmptyArray);
      const opened = await openNativePdf(pdf, 10);
      expect(opened.pageCount).toBe(1);
      expect((await opened.pageUrl(0)).startsWith("data:application/pdf;base64,")).toBe(true);
    }
  });

  it("maps unexpected pageUrl copy errors to PdfPageCountError(unreadable)", async () => {
    const opened = await openNativePdf(await buildValidAcroFormPdf(), 10);
    await expect(opened.pageUrl(99)).rejects.toBeInstanceOf(PdfPageCountError);
    await expect(opened.pageUrl(99)).rejects.toMatchObject({ reason: "unreadable" });
  });
});

describe("Page tree depth and widget page binding bounds", () => {
  const loadOpts = { ignoreEncryption: true, updateMetadata: false, capNumbers: true };

  it("rejects page trees deeper than the depth cap in every validator and accepts the cap itself", async () => {
    const tooDeep = buildDeepPageTreePdf(INGEST_MAX_PDF_PAGE_TREE_DEPTH);
    await expect(openNativePdf(tooDeep, 10)).rejects.toMatchObject({ reason: "too_complex" });
    await expect(countPdfPagesAsync(tooDeep)).rejects.toMatchObject({ reason: "too_complex" });
    const tooDeepDoc = await PDFDocument.load(tooDeep, loadOpts);
    expect(validatePdfPageTreeBounded(tooDeepDoc, 10, INGEST_MAX_PDF_PAGE_TREE_NODES)).toBe("too_complex");

    const atCap = buildDeepPageTreePdf(INGEST_MAX_PDF_PAGE_TREE_DEPTH - 1);
    const opened = await openNativePdf(atCap, 10);
    expect(opened.pageCount).toBe(1);
    expect((await opened.pageUrl(0)).startsWith("data:application/pdf;base64,")).toBe(true);
    expect(await countPdfPagesAsync(atCap)).toBe(1);
    expect(validatePdfPageTreeBounded(await PDFDocument.load(atCap, loadOpts), 10, INGEST_MAX_PDF_PAGE_TREE_NODES)).toBeNull();
  });

  it("flattens widgets lacking /P without pdf-lib's linear object-ref scan", async () => {
    const spy = vi.spyOn(PDFContext.prototype, "getObjectRef");
    try {
      const widgets = 40;
      const opened = await openNativePdf(buildUnboundWidgetsPdf(widgets, 2_000), 10);
      expect(spy).not.toHaveBeenCalled();
      const page = await PDFDocument.load(Buffer.from((await opened.pageUrl(0)).split(",")[1] ?? "", "base64"));
      const resources = page.getPage(0).node.Resources();
      const xobjects = resources?.lookup(PDFName.of("XObject"));
      expect(xobjects instanceof PDFDict ? xobjects.keys().length : 0).toBe(widgets);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps flattening linear when widgets lacking /P are buried among many indirect objects", async () => {
    const started = performance.now();
    const opened = await openNativePdf(buildUnboundWidgetsPdf(1_000, 100_000), 10);
    expect(opened.pageCount).toBe(1);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 60_000);

  it("rejects AcroForm PDFs whose page /Annots exceed the annotation cap and accepts the cap itself", async () => {
    const over = buildUnboundWidgetsPdf(1, 0, INGEST_MAX_PDF_ANNOTATIONS);
    await expect(openNativePdf(over, 10)).rejects.toMatchObject({ reason: "too_complex" });
    const atCap = buildUnboundWidgetsPdf(1, 0, INGEST_MAX_PDF_ANNOTATIONS - 1);
    expect((await openNativePdf(atCap, 10)).pageCount).toBe(1);
  });
});

function buildAcroFormValuePdf(valueToken: string, widgetCount = 1): Uint8Array<ArrayBuffer> {
  const objects =
    widgetCount <= 1
      ? [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [5 0 R] >>\nendobj\n",
          "4 0 obj\n<< /Fields [5 0 R] >>\nendobj\n",
          `5 0 obj\n<< /FT /Tx /T (f) /Subtype /Widget /Rect [10 10 190 40] /V ${valueToken} >>\nendobj\n`,
        ]
      : [
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>\nendobj\n",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
          `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [${Array.from({ length: widgetCount }, (_, i) => `${6 + i} 0 R`).join(" ")}] >>\nendobj\n`,
          "4 0 obj\n<< /Fields [5 0 R] >>\nendobj\n",
          `5 0 obj\n<< /FT /Tx /T (amplified) /V ${valueToken} /Kids [${Array.from({ length: widgetCount }, (_, i) => `${6 + i} 0 R`).join(" ")}] >>\nendobj\n`,
          ...Array.from(
            { length: widgetCount },
            (_, i) => `${6 + i} 0 obj\n<< /Type /Annot /Subtype /Widget /Parent 5 0 R /Rect [10 10 100 30] >>\nendobj\n`,
          ),
        ];
  const header = "%PDF-1.4\n";
  let offset = header.length;
  const rows = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n"];
  for (const obj of objects) {
    rows.push(`${String(offset).padStart(10, "0")} 00000 n \n`);
    offset += obj.length;
  }
  return ascii(
    `${header}${objects.join("")}${rows.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  );
}

describe("AcroForm /V text length and widget-amplification budgets", () => {
  const loadOpts = { updateMetadata: false, capNumbers: true };

  it("rejects single literal /V strings exceeding INGEST_MAX_PDF_ACROFORM_VALUE_CHARS and accepts the exact cap", async () => {
    const over = buildAcroFormValuePdf(`(${"A".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS + 1)})`);
    await expect(openNativePdf(over, 10)).rejects.toMatchObject({ reason: "too_large" });
    await expect(validatePdfAcroForm(await PDFDocument.load(over, loadOpts))).rejects.toMatchObject({ reason: "too_large" });

    const atCap = buildAcroFormValuePdf(`(${"A".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS)})`);
    await expect(validatePdfAcroForm(await PDFDocument.load(atCap, loadOpts))).resolves.toBeUndefined();
    expect((await openNativePdf(atCap, 10)).pageCount).toBe(1);
  });

  it("enforces bounds on UTF-16BE PDFHexString /V values and rejects oversized raw hex before decoding", async () => {
    const atCapHex = buildAcroFormValuePdf(`<FEFF${"0041".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS)}>`);
    await expect(validatePdfAcroForm(await PDFDocument.load(atCapHex, loadOpts))).resolves.toBeUndefined();

    const overHex = buildAcroFormValuePdf(`<FEFF${"0041".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS + 1)}>`);
    await expect(openNativePdf(overHex, 10)).rejects.toMatchObject({ reason: "too_large" });

    const hugeRawHex = buildAcroFormValuePdf(`<${"41".repeat(50_000)}>`);
    const doc = await PDFDocument.load(hugeRawHex, loadOpts);
    const spy = vi.spyOn(PDFHexString.prototype, "decodeText");
    try {
      await expect(validatePdfAcroForm(doc)).rejects.toMatchObject({ reason: "too_large" });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects multi-select /V arrays whose combined string length exceeds INGEST_MAX_PDF_ACROFORM_VALUE_CHARS", async () => {
    const half = Math.floor(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS / 2);
    const overArr = buildAcroFormValuePdf(`[(${"A".repeat(half + 1)}) (${"B".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS - half)})]`);
    await expect(openNativePdf(overArr, 10)).rejects.toMatchObject({ reason: "too_large" });
    await expect(validatePdfAcroForm(await PDFDocument.load(overArr, loadOpts))).rejects.toMatchObject({ reason: "too_large" });

    const atCapArr = buildAcroFormValuePdf(`[(${"A".repeat(half)}) (${"B".repeat(INGEST_MAX_PDF_ACROFORM_VALUE_CHARS - half)})]`);
    await expect(validatePdfAcroForm(await PDFDocument.load(atCapArr, loadOpts))).resolves.toBeUndefined();
  });

  it("rejects multi-widget amplification exceeding INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS and accepts the exact cap", async () => {
    const valueLen = 4_000;
    const widgetsAtCap = Math.floor(INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS / valueLen);
    const over = buildAcroFormValuePdf(`(${"X".repeat(valueLen)})`, widgetsAtCap + 1);
    await expect(openNativePdf(over, 10)).rejects.toMatchObject({ reason: "too_large" });
    await expect(validatePdfAcroForm(await PDFDocument.load(over, loadOpts))).rejects.toMatchObject({ reason: "too_large" });

    const atCap = buildAcroFormValuePdf(`(${"X".repeat(valueLen)})`, widgetsAtCap);
    await expect(validatePdfAcroForm(await PDFDocument.load(atCap, loadOpts))).resolves.toBeUndefined();
  });
});
