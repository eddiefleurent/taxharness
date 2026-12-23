import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFContentStream, PDFDict, PDFDocument, PDFForm, PDFName, type PDFTextField, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scheduleBInterestRowFields } from "../../src/export/federal/f1040sb-fields.js";
import { form8582PartFourRow } from "../../src/export/federal/f8582-fields.js";
import { FORM_8949_TOTAL_FIELDS, form8949RowFields } from "../../src/export/federal/f8949-fields.js";
import { fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { fitsInWidgetBox, fitTextToWidget, parseDefaultFontSize } from "../../src/export/pdf/pdf-text-fit.js";
import { SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const F8949_PATH = resolve(FORMS_DIR, "f8949.pdf");
const F1040SB_PATH = resolve(FORMS_DIR, "f1040sb.pdf");
const F8582_PATH = resolve(FORMS_DIR, "f8582.pdf");
const HAS_REAL_FORMS = existsSync(F8949_PATH) && existsSync(F1040SB_PATH) && existsSync(F8582_PATH);

interface ParsedAppearance {
  fontSize: number;
  baselinesY: number[];
  lineWidths: number[];
  widgetWidth: number;
  widgetHeight: number;
}

function decodeHexText(hex: string): string {
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return out;
}

function inspectFieldAppearance(doc: PDFDocument, field: PDFTextField): ParsedAppearance {
  const widget = field.acroField.getWidgets()[0]!;
  const rect = widget.getRectangle();
  const ap = widget.dict.lookup(PDFName.of("AP"));
  const normal = ap instanceof PDFDict ? ap.lookup(PDFName.of("N")) : undefined;
  if (!(normal instanceof PDFContentStream)) {
    throw new Error(`Missing normal appearance stream for ${field.getName()}`);
  }
  const stream = normal.getContentsString();
  const fontMatch = stream.match(/\/Helvetica\s+(\d+(?:\.\d+)?)\s+Tf/);
  if (!fontMatch) {
    throw new Error(`Missing Helvetica Tf operator in appearance stream: ${stream}`);
  }
  const fontSize = Number.parseFloat(fontMatch[1]!);

  const baselinesY: number[] = [];
  for (const match of stream.matchAll(/1\s+0\s+0\s+1\s+[\d.-]+\s+([\d.-]+)\s+Tm/g)) {
    baselinesY.push(Number.parseFloat(match[1]!));
  }

  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  const lineWidths: number[] = [];
  for (const match of stream.matchAll(/<([0-9A-Fa-f]+)>\s+Tj/g)) {
    const text = decodeHexText(match[1]!);
    lineWidths.push(font.widthOfTextAtSize(text, fontSize));
  }

  return { fontSize, baselinesY, lineWidths, widgetWidth: rect.width, widgetHeight: rect.height };
}

function makeWords(rng: SeededRng, targetLength: number): string {
  const vocab = [
    "VANGUARD",
    "TOTAL",
    "STOCK",
    "MARKET",
    "ETF",
    "FIDELITY",
    "TREASURY",
    "MONEY",
    "FUND",
    "SCHWAB",
    "COVERED",
    "LONG-TERM",
    "SHARES",
    "ACQUIRED",
    "BATCH",
    "CLASS",
    "INSTITUTIONAL",
    "INDEX",
  ];
  let out = "";
  while (out.length < targetLength) {
    const next = rng.pick(vocab);
    out = out.length === 0 ? next : `${out} ${next}`;
  }
  return out.slice(0, targetLength).trimEnd();
}

describe.skipIf(!HAS_REAL_FORMS)("PDF bounded shrink-to-fit text layout", () => {
  let f8949Bytes: Buffer;
  let f1040sbBytes: Buffer;
  beforeAll(() => {
    f8949Bytes = readFileSync(F8949_PATH);
    f1040sbBytes = readFileSync(F1040SB_PATH);
  });
  const f8949DescField = form8949RowFields(1, 0).description;
  const sbPayerField = scheduleBInterestRowFields(0).payer;

  it("never upscales short descriptions above the 8 pt template default", async () => {
    const shortDescriptions = ["100 sh. AAPL", "50 sh. MSFT", "10 sh. VTI"];
    for (const desc of shortDescriptions) {
      const filled = await fillSingleTemplate(
        f8949Bytes,
        "Form 8949",
        { text: { [f8949DescField]: desc, [FORM_8949_TOTAL_FIELDS.part1Proceeds]: "1,234.00" }, checkboxes: {}, warnings: [] },
        false,
      );

      expect(filled.warnings).toEqual([]);
      const field = filled.doc.getForm().getTextField(f8949DescField);
      expect(field.getText()).toBe(desc);

      const ap = inspectFieldAppearance(filled.doc, field);
      expect(ap.fontSize).toBe(8);
      expect(ap.baselinesY.length).toBe(1);
      expect(ap.baselinesY[0]!).toBeGreaterThan(1);
      expect(ap.baselinesY[0]!).toBeLessThan(ap.widgetHeight - 1);
    }

    const sbFilled = await fillSingleTemplate(
      f1040sbBytes,
      "Schedule B",
      { text: { [sbPayerField]: "Vanguard Brokerage" }, checkboxes: {}, warnings: [] },
      false,
    );
    expect(sbFilled.warnings).toEqual([]);
    const sbAp = inspectFieldAppearance(sbFilled.doc, sbFilled.doc.getForm().getTextField(sbPayerField));
    expect(sbAp.fontSize).toBe(8);
  });

  it("fits 60-120 char Form 8949 descriptions without truncation or bottom clipping", async () => {
    const rng = new SeededRng(20250415);
    const lengths = [60, 75, 90, 90, 105, 115];

    for (const len of lengths) {
      const desc = makeWords(rng, len);
      const filled = await fillSingleTemplate(
        f8949Bytes,
        "Form 8949",
        { text: { [f8949DescField]: desc }, checkboxes: {}, warnings: [] },
        false,
      );

      expect(filled.warnings).toEqual([]);
      const field = filled.doc.getForm().getTextField(f8949DescField);
      expect(field.getText()).toBe(desc);

      const ap = inspectFieldAppearance(filled.doc, field);
      expect(ap.fontSize).toBeGreaterThanOrEqual(5);
      expect(ap.fontSize).toBeLessThanOrEqual(8);
      expect(ap.baselinesY.length).toBeGreaterThanOrEqual(1);
      for (const y of ap.baselinesY) {
        expect(y).toBeGreaterThan(1);
        expect(y).toBeLessThan(ap.widgetHeight - 1);
      }
      for (const lineWidth of ap.lineWidths) {
        expect(lineWidth).toBeLessThan(ap.widgetWidth - 2);
      }
    }
  });

  it("truncates 200+ char and unbroken-token inputs cleanly with ellipsis and advisory warnings", async () => {
    const rng = new SeededRng(20250416);
    const extremeInputs = [makeWords(rng, 220), makeWords(rng, 320), "X".repeat(160), `TICKER_${"A".repeat(160)}_LOT`];

    for (const desc of extremeInputs) {
      const f8949Filled = await fillSingleTemplate(
        f8949Bytes,
        "Form 8949",
        { text: { [f8949DescField]: desc }, checkboxes: {}, warnings: [] },
        false,
      );

      expect(f8949Filled.warnings.length).toBe(1);
      expect(f8949Filled.warnings[0]).toContain("truncated");
      const f8949Field = f8949Filled.doc.getForm().getTextField(f8949DescField);
      expect(f8949Field.getText()!.endsWith("...")).toBe(true);
      expect(f8949Field.getText()!.length).toBeLessThan(desc.length);

      const f8949Ap = inspectFieldAppearance(f8949Filled.doc, f8949Field);
      expect(f8949Ap.fontSize).toBe(5);
      for (const y of f8949Ap.baselinesY) {
        expect(y).toBeGreaterThan(1);
        expect(y).toBeLessThan(f8949Ap.widgetHeight - 1);
      }
      for (const lineWidth of f8949Ap.lineWidths) {
        expect(lineWidth).toBeLessThan(f8949Ap.widgetWidth - 2);
      }

      const sbFilled = await fillSingleTemplate(
        f1040sbBytes,
        "Schedule B",
        { text: { [sbPayerField]: desc }, checkboxes: {}, warnings: [] },
        false,
      );

      expect(sbFilled.warnings.length).toBe(1);
      expect(sbFilled.warnings[0]).toContain("truncated");
      const sbField = sbFilled.doc.getForm().getTextField(sbPayerField);
      expect(sbField.getText()!.endsWith("...")).toBe(true);

      const sbAp = inspectFieldAppearance(sbFilled.doc, sbField);
      expect(sbAp.fontSize).toBe(5);
      expect(sbAp.baselinesY.length).toBe(1);
      expect(sbAp.baselinesY[0]!).toBeGreaterThan(1);
      expect(sbAp.baselinesY[0]!).toBeLessThan(sbAp.widgetHeight - 1);
      expect(sbAp.lineWidths[0]!).toBeLessThan(sbAp.widgetWidth - 2);
    }
  });

  it("fits and flattens Form 8582 activity names cleanly with flatten: true", async () => {
    const f8582Bytes = readFileSync(F8582_PATH);
    const activityField = form8582PartFourRow(0).name;
    const longActivity = "VANGUARD REAL ESTATE RENTAL PARTNERSHIP LP";

    const unflattened = await fillSingleTemplate(
      f8582Bytes,
      "Form 8582",
      { text: { [activityField]: longActivity }, checkboxes: {}, warnings: [] },
      false,
    );
    expect(unflattened.warnings).toEqual([]);
    const field = unflattened.doc.getForm().getTextField(activityField);
    expect(field.getText()).toBe(longActivity);
    const ap = inspectFieldAppearance(unflattened.doc, field);
    expect(ap.fontSize).toBeGreaterThanOrEqual(5);
    expect(ap.fontSize).toBeLessThan(8);
    for (const y of ap.baselinesY) {
      expect(y).toBeGreaterThan(1);
      expect(y).toBeLessThan(ap.widgetHeight - 1);
    }
    for (const lineWidth of ap.lineWidths) {
      expect(lineWidth).toBeLessThan(ap.widgetWidth - 2);
    }

    const flattened = await fillSingleTemplate(
      f8582Bytes,
      "Form 8582",
      { text: { [activityField]: longActivity }, checkboxes: {}, warnings: [] },
      true,
    );
    expect(flattened.warnings).toEqual([]);
    expect(flattened.doc.getForm().getFields().length).toBe(0);
    expect(flattened.savedBytes.byteLength).toBeGreaterThan(1000);
  });
});

describe("PDF shrink-to-fit synthetic edge cases", () => {
  async function makeSyntheticForm(options: {
    width: number;
    height: number;
    fieldDa?: string;
    widgetDa?: string;
    borderWidth?: number;
  }): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const form = doc.getForm();
    const field = form.createTextField("box");
    field.addToPage(page, { x: 20, y: 20, width: options.width, height: options.height, borderWidth: options.borderWidth ?? 0 });
    const widget = field.acroField.getWidgets()[0]!;
    if (options.fieldDa === undefined) {
      field.acroField.dict.delete(PDFName.of("DA"));
    } else {
      field.acroField.setDefaultAppearance(options.fieldDa);
    }
    if (options.widgetDa === undefined) {
      widget.dict.delete(PDFName.of("DA"));
    } else {
      widget.setDefaultAppearance(options.widgetDa);
    }
    return doc.save();
  }

  it("reads widget-level /DA precedence and updates both field and widget /DA", async () => {
    const template = await makeSyntheticForm({
      width: 120,
      height: 16,
      fieldDa: "/Helv 8 Tf 0 g",
      widgetDa: "/Helv 12 Tf 0 g",
      borderWidth: 1,
    });

    const filled = await fillSingleTemplate(
      template,
      "Synthetic",
      { text: { box: "VANGUARD TOTAL STOCK MARKET ETF" }, checkboxes: {}, warnings: [] },
      false,
    );

    expect(filled.warnings).toEqual([]);
    const field = filled.doc.getForm().getTextField("box");
    const widget = field.acroField.getWidgets()[0]!;
    const ap = inspectFieldAppearance(filled.doc, field);
    expect(ap.fontSize).toBeLessThan(12);
    expect(ap.fontSize).toBeGreaterThanOrEqual(5);
    expect(widget.getDefaultAppearance()).toContain(`${ap.fontSize} Tf`);
    expect(parseDefaultFontSize(field, widget)).toBe(ap.fontSize);
    expect(field.acroField.getDefaultAppearance()).toContain(`${ap.fontSize} Tf`);
    expect(ap.baselinesY[0]!).toBeGreaterThan(1);
    expect(ap.baselinesY[0]!).toBeLessThan(ap.widgetHeight - 1);
    expect(ap.lineWidths[0]!).toBeLessThan(ap.widgetWidth - 4);
  });

  it("falls back to field /DA font size when widget /DA has no Tf operator and preserves widget color on shrink", async () => {
    const template = await makeSyntheticForm({ width: 120, height: 16, fieldDa: "/Helv 20 Tf 0 g", widgetDa: "0 g" });

    const filled = await fillSingleTemplate(template, "Synthetic", { text: { box: "100 sh. AAPL" }, checkboxes: {}, warnings: [] }, false);

    expect(filled.warnings).toEqual([]);
    const field = filled.doc.getForm().getTextField("box");
    const widget = field.acroField.getWidgets()[0]!;
    const ap = inspectFieldAppearance(filled.doc, field);
    expect(ap.fontSize).toBeLessThan(20);
    expect(ap.fontSize).toBeGreaterThanOrEqual(5);
    expect(ap.fontSize * 1.15).toBeLessThanOrEqual(ap.widgetHeight - 2);
    expect(widget.getDefaultAppearance()).toContain("0 g");
    expect(widget.getDefaultAppearance()).toContain(`${ap.fontSize} Tf`);
    expect(parseDefaultFontSize(field, widget)).toBe(ap.fontSize);
    expect(field.acroField.getDefaultAppearance()).toContain(`${ap.fontSize} Tf`);
    expect(ap.baselinesY[0]!).toBeGreaterThan(1);
    expect(ap.baselinesY[0]!).toBeLessThan(ap.widgetHeight - 1);
    expect(ap.lineWidths[0]!).toBeLessThan(ap.widgetWidth - 2);
  });

  it("handles missing /DA on both field and widget without throwing", async () => {
    const template = await makeSyntheticForm({ width: 100, height: 16 });

    const filled = await fillSingleTemplate(
      template,
      "Synthetic",
      { text: { box: "VANGUARD TOTAL STOCK" }, checkboxes: {}, warnings: [] },
      false,
    );

    expect(filled.warnings).toEqual([]);
    const field = filled.doc.getForm().getTextField("box");
    expect(field.acroField.getDefaultAppearance()).toMatch(/\d+(?:\.\d+)?\s+Tf/);
    const ap = inspectFieldAppearance(filled.doc, field);
    expect(ap.fontSize).toBeGreaterThanOrEqual(5);
    expect(ap.fontSize).toBeLessThanOrEqual(8);
  });

  it("warns on zero-size widgets rather than silently bypassing", async () => {
    const template = await makeSyntheticForm({ width: 0, height: 0, fieldDa: "/Helv 8 Tf 0 g" });

    const filled = await fillSingleTemplate(template, "Synthetic", { text: { box: "100 sh. AAPL" }, checkboxes: {}, warnings: [] }, false);

    expect(filled.warnings.some((w) => w.includes("zero-size widget"))).toBe(true);
    expect(filled.savedBytes.byteLength).toBeGreaterThan(0);
  });

  it("normalizes punctuation and replaces non-WinAnsi glyphs with a warning", async () => {
    const template = await makeSyntheticForm({ width: 160, height: 16, fieldDa: "/Helv 8 Tf 0 g" });

    const filled = await fillSingleTemplate(
      template,
      "Synthetic",
      { text: { box: "東京 100 sh. Equity" }, checkboxes: {}, warnings: [] },
      false,
    );

    expect(filled.warnings.some((w) => w.includes("non-WinAnsi"))).toBe(true);
    const field = filled.doc.getForm().getTextField("box");
    expect(field.getText()).toBe("?? 100 sh. Equity");
    const ap = inspectFieldAppearance(filled.doc, field);
    expect(ap.fontSize).toBe(8);

    const punctFilled = await fillSingleTemplate(
      template,
      "Synthetic",
      { text: { box: "“Vanguard” — ‘Total’… 🚀" }, checkboxes: {}, warnings: [] },
      false,
    );

    expect(punctFilled.warnings.some((w) => w.includes("non-WinAnsi"))).toBe(true);
    const punctField = punctFilled.doc.getForm().getTextField("box");
    expect(punctField.getText()).toBe("\"Vanguard\" -- 'Total'... ?");
  });

  it("ignores invisible widget border width (no /MK /BC) and normalizes reversed /Rect corners", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const form = doc.getForm();
    const field = form.createTextField("kyBox");
    field.addToPage(page, { x: 20, y: 20, width: 80.5, height: 12.5, borderWidth: 3 });
    const widget = field.acroField.getWidgets()[0]!;
    widget.dict.delete(PDFName.of("MK"));
    field.acroField.setDefaultAppearance("/Helv 9 Tf 0 g");
    const revField = form.createTextField("nyRevBox");
    revField.addToPage(page, { x: 20, y: 60, width: 80, height: 12, borderWidth: 0 });
    const revWidget = revField.acroField.getWidgets()[0]!;
    revWidget.setRectangle({ x: 100, y: 72, width: -80, height: -12 });
    revField.acroField.setDefaultAppearance("/Helv 9 Tf 0 g");
    const template = await doc.save();

    const filled = await fillSingleTemplate(
      template,
      "Synthetic",
      { text: { kyBox: "61730", nyRevBox: "95000" }, checkboxes: {}, warnings: [] },
      false,
    );

    expect(filled.warnings).toEqual([]);
    expect(filled.doc.getForm().getTextField("kyBox").getText()).toBe("61730");
    expect(filled.doc.getForm().getTextField("nyRevBox").getText()).toBe("95000");
  });

  it("enforces maxLength for prose and numeric fields including maxLength 0 through 3", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);

    const zeroField = doc.getForm().createTextField("zero_max");
    zeroField.setMaxLength(0);
    zeroField.addToPage(page, { x: 10, y: 160, width: 120, height: 16 });
    const zeroSpy = vi.spyOn(zeroField, "setText");
    expect(fitTextToWidget(zeroField, "ABC", font)).toMatchObject({ truncated: true, numericTruncation: false, zeroSizeWidget: false });
    expect(fitTextToWidget(zeroField, "123", font)).toMatchObject({ truncated: false, numericTruncation: true, zeroSizeWidget: false });
    expect(zeroSpy).not.toHaveBeenCalled();
    expect(fitTextToWidget(zeroField, "", font)).toMatchObject({ truncated: false, numericTruncation: false, zeroSizeWidget: false });
    expect(zeroSpy).toHaveBeenCalledTimes(1);

    for (const limit of [1, 2, 3, 4, 8]) {
      const f = doc.getForm().createTextField(`prose_${limit}`);
      f.setMaxLength(limit);
      f.addToPage(page, { x: 10, y: 120, width: 120, height: 16 });
      const res = fitTextToWidget(f, "ABCDEFGHIJ", font);
      expect(res).toMatchObject({ truncated: true, numericTruncation: false, zeroSizeWidget: false });
      const written = f.getText() ?? "";
      expect(written.length).toBeLessThanOrEqual(limit);
      expect(written.length).toBeGreaterThan(0);
      if (limit < 4) {
        expect(written).toBe("ABCDEFGHIJ".slice(0, limit));
        expect(written).not.toContain("...");
      } else {
        expect(written.endsWith("...")).toBe(true);
      }
    }
  });

  it("checks per-cell comb widths and ignores comb division when maxLength is unset or non-positive", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);

    expect(fitsInWidgetBox("WWWWW", font, 8, 30, 16, false, 5)).toBe(false);
    expect(fitsInWidgetBox("12345", font, 8, 30, 16, false, 5)).toBe(true);
    expect(fitsInWidgetBox("123456", font, 8, 60, 16, false, 5)).toBe(false);
    expect(fitsInWidgetBox("12345", font, 8, 60, 16, false, 0)).toBe(true);

    const combField = doc.getForm().createTextField("comb_narrow");
    combField.setMaxLength(5);
    combField.enableCombing();
    combField.addToPage(page, { x: 10, y: 100, width: 32, height: 16, borderWidth: 0 });
    combField.acroField.setDefaultAppearance("/Helv 8 Tf 0 g");
    const shrinkRes = fitTextToWidget(combField, "WWWWW", font);
    expect(shrinkRes).toMatchObject({ truncated: false, numericTruncation: false, zeroSizeWidget: false });
    expect(parseDefaultFontSize(combField)).toBeLessThan(8);
    expect(parseDefaultFontSize(combField)).toBeGreaterThanOrEqual(5);

    const combOverflow = doc.getForm().createTextField("comb_tiny");
    combOverflow.setMaxLength(5);
    combOverflow.enableCombing();
    combOverflow.addToPage(page, { x: 10, y: 60, width: 12, height: 16, borderWidth: 0 });
    expect(fitTextToWidget(combOverflow, "12345", font)).toMatchObject({ numericTruncation: true, truncated: false });
  });

  it("uses the smallest widget bounds across multi-widget fields and flags any zero-size widget", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);

    const uneven = doc.getForm().createTextField("multi_uneven");
    uneven.addToPage(page, { x: 10, y: 140, width: 160, height: 16, borderWidth: 0 });
    uneven.addToPage(page, { x: 10, y: 110, width: 55, height: 16, borderWidth: 0 });
    uneven.acroField.setDefaultAppearance("/Helv 8 Tf 0 g");
    const fitUneven = fitTextToWidget(uneven, "TAXABLE INCOME", font);
    expect(fitUneven).toMatchObject({ truncated: false, numericTruncation: false, zeroSizeWidget: false });
    expect(parseDefaultFontSize(uneven)).toBeLessThan(8);
    expect(parseDefaultFontSize(uneven)).toBeGreaterThanOrEqual(5);

    const withZero = doc.getForm().createTextField("multi_zero");
    withZero.addToPage(page, { x: 10, y: 80, width: 140, height: 16, borderWidth: 0 });
    withZero.addToPage(page, { x: 10, y: 50, width: 0, height: 16, borderWidth: 0 });
    expect(fitTextToWidget(withZero, "100", font)).toMatchObject({ zeroSizeWidget: true, numericTruncation: false });
  });

  it("returns saved non-strict PDFs with sanitized diagnostics when appearance updates fail", async () => {
    const template = await PDFDocument.create();
    const page = template.addPage([200, 100]);
    template.getForm().createTextField("box").addToPage(page, { x: 10, y: 10, width: 100, height: 14 });
    const bytes = await template.save();
    const values = { text: { box: "100" }, checkboxes: {}, warnings: [] };
    const spy = vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(() => {
      throw new Error("raw appearance failure");
    });
    try {
      const unflattened = await fillSingleTemplate(bytes, "Form 1040", values, false, false);
      expect(unflattened.savedBytes.byteLength).toBeGreaterThan(0);
      expect(unflattened.diagnostics).toContainEqual({ code: "pdf_field_error", formLabel: "Form 1040", fieldName: "" });
      expect(unflattened.warnings.some((w) => w.includes("appearances"))).toBe(true);
      expect(JSON.stringify({ warnings: unflattened.warnings, diagnostics: unflattened.diagnostics })).not.toContain(
        "raw appearance failure",
      );

      const flattened = await fillSingleTemplate(bytes, "Form 1040", values, true, false);
      expect(flattened.savedBytes.byteLength).toBeGreaterThan(0);
      expect(flattened.warnings.some((w) => w.includes("skipped flattening"))).toBe(true);

      await expect(fillSingleTemplate(bytes, "Form 1040", values, false, true)).rejects.toMatchObject({
        name: "ExportValidationError",
        code: "pdf_field_error",
      });
    } finally {
      spy.mockRestore();
    }
  });
});
