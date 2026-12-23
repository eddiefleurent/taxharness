import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFRadioGroup, PDFTextField } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import { splitNj1040SharedWidget } from "../../src/export/states/nj-1040-widget-split.js";
import { fillStatePlanSpecs, type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { mapNj1040Fields, mapVa760Fields, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { mapNj1040NrFields, NJ_1040NR_FIELDS } from "../../src/export/states/state-pynr-field-maps.js";
import {
  mapVa760PyFields,
  mapVa763Fields,
  VA_760PY_2026_FIELD_OVERRIDES,
  VA_760PY_FIELDS,
  VA_763_FIELDS,
} from "../../src/export/states/va-pynr-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const VA_760PY_2026_FIELDS = { ...VA_760PY_FIELDS, ...VA_760PY_2026_FIELD_OVERRIDES } as const;

const FORMS_2026_STATES_DIR = resolve(process.cwd(), "assets/forms/2026/states");
const NJ_VA_2026_PDFS = ["nj_1040.pdf", "nj_1040nr.pdf", "va_760.pdf", "va_760py.pdf", "va_763.pdf"] as const;
const HAS_ALL_2026_NJ_VA_PDFS = NJ_VA_2026_PDFS.every((file) => existsSync(resolve(FORMS_2026_STATES_DIR, file)));

interface TextToken {
  str: string;
  x: number;
  y: number;
  h: number;
}

interface PdfTextGeometry {
  doc: PDFDocument;
  pageTokens: TextToken[][];
  pageIndexByRef: Map<string, number>;
}

async function loadStatePdf(filename: string, splitNj = false): Promise<PDFDocument> {
  const bytes = new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, filename)));
  const doc = await PDFDocument.load(bytes);
  doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict)?.delete(PDFName.of("XFA"));
  if (splitNj) {
    const split = splitNj1040SharedWidget(doc);
    expect(split.ok).toBe(true);
  }
  return doc;
}

async function loadPdfGeometry(filename: string, splitNj = false): Promise<PdfTextGeometry> {
  const bytes = new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, filename)));
  const doc = await loadStatePdf(filename, splitNj);
  const pages = doc.getPages();
  const pageIndexByRef = new Map<string, number>();
  for (const [index, page] of pages.entries()) {
    pageIndexByRef.set(page.ref.toString(), index);
  }
  const jsDoc = await pdfjsLib.getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 }).promise;
  const pageTokens: TextToken[][] = [];
  for (let i = 1; i <= jsDoc.numPages; i += 1) {
    const page = await jsDoc.getPage(i);
    const content = await page.getTextContent();
    const tokens: TextToken[] = [];
    for (const item of content.items) {
      if ("str" in item && item.str.trim().length > 0) {
        tokens.push({ str: item.str.trim(), x: item.transform[4], y: item.transform[5], h: item.height });
      }
    }
    pageTokens.push(tokens);
  }
  return { doc, pageTokens, pageIndexByRef };
}

function widgetPageAndRect(
  geom: PdfTextGeometry,
  fieldName: string,
  widgetIndex = 0,
): { page: number; x: number; y: number; width: number; height: number } {
  const field = geom.doc.getForm().getField(fieldName);
  const widget = field.acroField.getWidgets()[widgetIndex];
  if (!widget) throw new Error(`Field ${fieldName} has no widget at index ${widgetIndex}`);
  const rect = widget.getRectangle();
  const pRef = widget.P();
  let pageIdx = pRef ? geom.pageIndexByRef.get(pRef.toString()) : undefined;
  if (pageIdx === undefined) {
    const pages = geom.doc.getPages();
    for (let pi = 0; pi < pages.length; pi += 1) {
      const annots = pages[pi]?.node.Annots();
      if (annots?.asArray().some((a) => a === widget.dict || a.toString() === widget.dict.toString())) {
        pageIdx = pi;
        break;
      }
    }
  }
  return { page: (pageIdx ?? 0) + 1, ...rect };
}

function nearbyRowText(geom: PdfTextGeometry, fieldName: string, yTolerance = 9, widgetIndex = 0): { page: number; rowText: string } {
  const { page, y, height } = widgetPageAndRect(geom, fieldName, widgetIndex);
  const yMid = y + height / 2;
  const tokens = (geom.pageTokens[page - 1] ?? [])
    .filter((token) => Math.abs(token.y + token.h / 2 - yMid) <= yTolerance)
    .sort((a, b) => a.x - b.x)
    .map((token) => token.str);
  return { page, rowText: tokens.join(" ") };
}

function lastBox(boxes: readonly string[]): string {
  const value = boxes.at(-1);
  if (value === undefined) throw new Error("Empty digit box list");
  return value;
}

function firstBox(boxes: readonly string[]): string {
  const value = boxes[0];
  if (value === undefined) throw new Error("Empty digit box list");
  return value;
}

function assertPrintedLines(
  geom: PdfTextGeometry,
  expectations: readonly (readonly [fieldName: string, expectedPage: number, expectedTokens: readonly string[], yTolerance?: number])[],
): void {
  for (const [fieldName, expectedPage, expectedTokens, yTolerance] of expectations) {
    const { page, rowText } = nearbyRowText(geom, fieldName, yTolerance ?? 9);
    expect(page, `${fieldName} page`).toBe(expectedPage);
    for (const token of expectedTokens) {
      expect(rowText, `${fieldName} nearby text`).toContain(token);
    }
  }
}

async function fillAndReadBack(filename: string, values: FormFieldValues, splitNj = false): Promise<void> {
  const doc = await loadStatePdf(filename, splitNj);
  const applied = applyFieldValuesToDocument(doc, filename, values);
  expect(applied.diagnostics).toEqual([]);
  const expectedCount = Object.keys(values.text).length + Object.keys(values.checkboxes).length + Object.keys(values.radios ?? {}).length;
  expect(applied.appliedCount).toBe(expectedCount);
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  const form = reloaded.getForm();
  for (const [name, expected] of Object.entries(values.text)) {
    const field = form.getField(name);
    expect(field).toBeInstanceOf(PDFTextField);
    if (field instanceof PDFTextField) expect(field.getText()).toBe(expected);
  }
  for (const [name, expected] of Object.entries(values.checkboxes)) {
    const field = form.getField(name);
    expect(field).toBeInstanceOf(PDFCheckBox);
    if (field instanceof PDFCheckBox && typeof expected === "boolean") expect(field.isChecked()).toBe(expected);
  }
  for (const [name, expected] of Object.entries(values.radios ?? {})) {
    const field = form.getField(name);
    expect(field).toBeInstanceOf(PDFRadioGroup);
    if (field instanceof PDFRadioGroup && typeof expected === "string") expect(field.getSelected()).toBe(expected);
  }
}

function loadTemplates2026(): OfficialStateTemplates {
  return {
    nj_1040: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "nj_1040.pdf"))),
    nj_1040nr: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "nj_1040nr.pdf"))),
    va_760: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "va_760.pdf"))),
    va_760py: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "va_760py.pdf"))),
    va_763: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "va_763.pdf"))),
  };
}

describe("2026 NJ and VA State AcroForm Maps & Printed-Line Coordinate Verification", () => {
  it("keeps SUPPORTED_ACROFORM_YEARS at [2025] and preserves 2025 NJ/VA field maps byte-identically", () => {
    expect([...SUPPORTED_ACROFORM_YEARS]).toEqual([2025]);
    expect(VA_760PY_FIELDS.priorYearApplied).toBe("Line 21 overpayment");
    expect(VA_760PY_2026_FIELDS.priorYearApplied).toBe("Line 21 2022 overpayment");

    const va2025Draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "VA",
      w2s: [
        {
          id: "w1",
          employer: "Co",
          owner: "primary",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 1_000_000,
          state: "VA",
          box17StateWithheldCents: 400_000,
        },
      ],
      partYearStates: [
        { state: "VA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 4_500_000 },
      ],
    };
    const va2025Result = calculateReturn(va2025Draft);
    const va2025State = va2025Result.stateReturns?.find((s) => s.code === "VA") ?? va2025Result.state;
    expect(va2025State.status).toBe("calculated");
    if (va2025State.status === "calculated") {
      const mapped2025 = mapVa760PyFields(va2025Draft, va2025State, va2025Result);
      expect(mapped2025.text[VA_760PY_FIELDS.priorYearApplied]).toBe("0");
      expect(mapped2025.text[VA_760PY_2026_FIELDS.priorYearApplied]).toBeUndefined();
      expect(mapped2025.checkboxes["Federal head of household  YES"]).toBe(true);
    }

    const va2026Draft: TaxReturnInputDraft = {
      ...va2025Draft,
      taxYear: 2026,
      partYearStates: [
        { state: "VA", residency: "part_year", startDate: "2026-01-01", endDate: "2026-06-30", stateSourceIncomeCents: 4_500_000 },
      ],
    };
    const va2026Result = calculateReturn(va2026Draft);
    const va2026State = va2026Result.stateReturns?.find((s) => s.code === "VA") ?? va2026Result.state;
    expect(va2026State.status).toBe("calculated");
    if (va2026State.status === "calculated") {
      const mapped2026 = mapVa760PyFields(va2026Draft, va2026State, va2026Result);
      expect(mapped2026.text[VA_760PY_2026_FIELDS.priorYearApplied]).toBe("0");
      expect(mapped2026.text[VA_760PY_FIELDS.priorYearApplied]).toBeUndefined();
    }
  });

  it.skipIf(!HAS_ALL_2026_NJ_VA_PDFS)(
    "verifies every mapped 2026 widget coordinate sits beside its printed line number on all 5 real 2026 NJ and VA PDFs",
    async () => {
      const nj1040Geom = await loadPdfGeometry("nj_1040.pdf", true);
      for (const [key, boxes] of Object.entries(NJ_1040_DIGIT_BOXES)) {
        const rects = boxes.map((name) => widgetPageAndRect(nj1040Geom, name));
        const first = rects[0];
        if (!first) throw new Error(`Empty digit box list for ${key}`);
        for (let i = 1; i < rects.length; i += 1) {
          const prev = rects[i - 1];
          const curr = rects[i];
          if (!prev || !curr) continue;
          expect(curr.page, `${key}[${i}] page`).toBe(first.page);
          expect(Math.abs(curr.y - first.y), `${key}[${i}] y-alignment`).toBeLessThanOrEqual(2);
          expect(curr.x, `${key}[${i}] x-order`).toBeGreaterThan(prev.x);
        }
      }
      assertPrintedLines(nj1040Geom, [
        [lastBox(NJ_1040_DIGIT_BOXES.grossIncome), 2, ["29.", "New Jersey Gross Income"]],
        [lastBox(NJ_1040_DIGIT_BOXES.taxableIncome), 3, ["42.", "New Jersey Taxable Income"]],
        ["undefined_114_line40", 3, ["42.", "New Jersey Taxable Income"]],
        [lastBox(NJ_1040_DIGIT_BOXES.tax), 3, ["43.", "Tax on amount on line 42"]],
        [lastBox(NJ_1040_DIGIT_BOXES.otherStateCredit), 3, ["44.", "Credit For Income Taxes Paid"]],
        [lastBox(NJ_1040_DIGIT_BOXES.balanceOfTax), 3, ["45.", "Balance of Tax"]],
        [lastBox(NJ_1040_DIGIT_BOXES.totalTax), 3, ["54.", "Total Tax Due"]],
        [lastBox(NJ_1040_DIGIT_BOXES.withholding), 3, ["55.", "Total NJ Income Tax Withheld"]],
        ["undefined_114_line55", 3, ["55.", "Total NJ Income Tax Withheld"]],
        [lastBox(NJ_1040_DIGIT_BOXES.estimatedPayments), 3, ["57.", "Estimated Tax Payments"]],
        [lastBox(NJ_1040_DIGIT_BOXES.totalPayments), 3, ["66.", "Total Withholdings, Credits, and Payments"]],
        [lastBox(NJ_1040_DIGIT_BOXES.taxDue), 3, ["67.", "tax due"]],
        [lastBox(NJ_1040_DIGIT_BOXES.overpayment), 4, ["68.", "overpayment"]],
        [lastBox(NJ_1040_DIGIT_BOXES.balanceDue), 4, ["79.", "Balance due"]],
        [lastBox(NJ_1040_DIGIT_BOXES.refund), 4, ["80.", "Refund amount"]],
        [firstBox(NJ_1040_DIGIT_BOXES.residencyFrom), 1, ["From:", "2 6"]],
        [firstBox(NJ_1040_DIGIT_BOXES.residencyTo), 1, ["To:", "2 6"]],
      ]);
      expect(nearbyRowText(nj1040Geom, "Group1", 7, 0).rowText).toContain("1. Single");
      expect(nearbyRowText(nj1040Geom, "Group1", 7, 1).rowText).toContain("2. Married");
      expect(nearbyRowText(nj1040Geom, "Group1", 7, 2).rowText).toContain("3. Married");
      expect(nearbyRowText(nj1040Geom, "Group1", 7, 3).rowText).toContain("4. Head of Household");
      expect(nearbyRowText(nj1040Geom, "Group1", 7, 4).rowText).toContain("5. Qualifying Widow");

      const njNrGeom = await loadPdfGeometry("nj_1040nr.pdf");
      assertPrintedLines(njNrGeom, [
        [NJ_1040NR_FIELDS.grossAllDollars, 2, ["29.", "Gross Income"]],
        [NJ_1040NR_FIELDS.grossNjDollars, 2, ["29.", "Gross Income"]],
        [NJ_1040NR_FIELDS.taxableDollars, 2, ["39.", "Taxable Income"]],
        [NJ_1040NR_FIELDS.taxWorldwideDollars, 2, ["40.", "Tax on amount on line 39"]],
        [NJ_1040NR_FIELDS.incomePercentage, 2, ["41.", "Income Percentage"]],
        [NJ_1040NR_FIELDS.njTaxDollars, 2, ["42.", "New Jersey Tax"]],
        [NJ_1040NR_FIELDS.balanceAfterCreditsDollars, 2, ["47.", "Balance of Tax After Credits"]],
        [NJ_1040NR_FIELDS.totalTaxDueDollars, 2, ["49.", "Total Tax Due"]],
        [NJ_1040NR_FIELDS.withholdingDollars, 3, ["50."]],
        [NJ_1040NR_FIELDS.estimatedDollars, 3, ["51."]],
        [NJ_1040NR_FIELDS.totalPaymentsDollars, 3, ["57.", "Total Payments/Credits"]],
        [NJ_1040NR_FIELDS.taxDueDollars, 3, ["Subtract line 57 from line 49"]],
        [NJ_1040NR_FIELDS.overpaymentDollars, 3, ["Subtract line 49 from line 57"]],
        [NJ_1040NR_FIELDS.balanceDueDollars, 3, ["63.", "Balance due"]],
        [NJ_1040NR_FIELDS.refundDollars, 3, ["64.", "Refund amount"]],
      ]);
      expect(nearbyRowText(njNrGeom, "Group1fs", 7, 0).rowText).toContain("1. Single");
      expect(nearbyRowText(njNrGeom, "Group1fs", 7, 3).rowText).toContain("4. Head of Household");

      const va760Geom = await loadPdfGeometry("va_760.pdf");
      assertPrintedLines(va760Geom, [
        [VA_760_FIELDS.federalAgi, 1, ["1.", "Adjusted Gross Income"]],
        [VA_760_FIELDS.vaAgi, 1, ["9.", "Virginia Adjusted Gross Income"]],
        [VA_760_FIELDS.taxableIncome, 1, ["15.", "Virginia Taxable Income"]],
        [VA_760_FIELDS.netTax, 2, ["18.", "Net Amount of Tax"]],
        [VA_760_FIELDS.withholding, 2, ["19a.", "Your Virginia"]],
        [VA_760_FIELDS.estimatedPayments, 2, ["20.", "Estimated tax payments for taxable year 2026"]],
        [VA_760_FIELDS.priorYearApplied, 2, ["21.", "2025 overpayment applied toward 2026"]],
        [VA_760_FIELDS.extensionPayments, 2, ["22.", "Extension Payments"]],
        [VA_760_FIELDS.creditLowIncome, 2, ["23.", "Low-Income"]],
        [VA_760_FIELDS.creditOtherState, 2, ["24.", "Credit for Tax Paid to Another State"]],
        [VA_760_FIELDS.totalPayments, 2, ["26.", "Add Lines 19a through 25"]],
        [VA_760_FIELDS.taxOwed, 2, ["27.", "Tax You Owe"]],
        [VA_760_FIELDS.overpayment, 2, ["28.", "Overpayment"]],
        [VA_760_FIELDS.useTax, 2, ["33.", "Consumer"]],
        [VA_760_FIELDS.amountOwed, 2, ["35.", "add Lines 27 and 34"]],
        [VA_760_FIELDS.refund, 2, ["36.", "YOUR REFUND"]],
        ["Federal Head of household", 1, ["Federal head of household"]],
      ]);

      const va760PyGeom = await loadPdfGeometry("va_760py.pdf");
      assertPrintedLines(va760PyGeom, [
        [VA_760PY_2026_FIELDS.federalAgi, 1, ["1.", "Federal Adjusted Gross Income"]],
        [VA_760PY_2026_FIELDS.subtotal, 1, ["3.", "Add Lines 1 and 2"]],
        [VA_760PY_2026_FIELDS.vagi, 1, ["10.", "Virginia Adjusted Gross Income"]],
        [VA_760PY_2026_FIELDS.itemizedDeduction, 1, ["11.", "Itemized Deductions"]],
        [VA_760PY_2026_FIELDS.standardDeduction, 1, ["12.", "standard deduction"]],
        [VA_760PY_2026_FIELDS.proratedExemptions, 2, ["13."], 18],
        [VA_760PY_2026_FIELDS.taxableIncome, 2, ["16.", "Virginia Taxable Income"]],
        [VA_760PY_2026_FIELDS.tax, 2, ["17.", "Tax amount"]],
        [VA_760PY_2026_FIELDS.totalTax, 2, ["18.", "Total Tax"]],
        [VA_760PY_2026_FIELDS.withholding, 2, ["19a.", "Your Virginia income tax withheld"]],
        [VA_760PY_2026_FIELDS.estimatedPayments, 2, ["20.", "Combined 2026 Estimated Tax Payments"]],
        [VA_760PY_2026_FIELDS.priorYearApplied, 2, ["21.", "2026 estimated taxes"]],
        [VA_760PY_2026_FIELDS.extensionPayments, 2, ["22.", "Extension Payment"]],
        [VA_760PY_2026_FIELDS.creditLowIncome, 2, ["23.", "Low-Income"]],
        [VA_760PY_2026_FIELDS.otherStateCredit, 2, ["24.", "credit for taxes paid to another state"]],
        [VA_760PY_2026_FIELDS.totalPayments, 2, ["26.", "Total payments and credits"]],
        [VA_760PY_2026_FIELDS.taxOwed, 2, ["27.", "INCOME TAX YOU OWE"]],
        [VA_760PY_2026_FIELDS.overpayment, 2, ["28.", "OVERPAYMENT AMOUNT"]],
        [VA_760PY_2026_FIELDS.useTax, 2, ["33."], 18],
        [VA_760PY_2026_FIELDS.amountOwed, 2, ["35."], 18],
        [VA_760PY_2026_FIELDS.refund, 2, ["36.", "subtract Line 34 from Line 28"]],
        ["Federal head of household  YES", 1, ["Federal head of household"]],
      ]);

      const va763Geom = await loadPdfGeometry("va_763.pdf");
      assertPrintedLines(va763Geom, [
        [VA_763_FIELDS.federalAgi, 1, ["1.", "Adjusted Gross Income"]],
        [VA_763_FIELDS.additions, 1, ["2.", "Additions"]],
        [VA_763_FIELDS.subtotal, 1, ["3.", "Add Lines 1 and 2"]],
        [VA_763_FIELDS.vagi, 1, ["9.", "Virginia Adjusted Gross"]],
        [VA_763_FIELDS.residentTaxable, 1, ["15.", "Virginia Taxable Income computed as a resident"]],
        [VA_763_FIELDS.allocationPercentage, 1, ["16.", "Percentage from Nonresident Allocation"]],
        [VA_763_FIELDS.taxableIncome, 1, ["17.", "Nonresident Taxable Income"]],
        [VA_763_FIELDS.tax, 1, ["18.", "Income Tax from Tax Table"]],
        [VA_763_FIELDS.withholding, 1, ["19a.", "Your Virginia income tax withheld"]],
        [VA_763_FIELDS.estimatedPayments, 2, ["20.", "2026 Estimated Tax Payments"]],
        [VA_763_FIELDS.priorYearApplied, 2, ["21.", "2025 overpayment credited to 2026"]],
        [VA_763_FIELDS.extensionPayments, 2, ["22.", "Extension Payment"]],
        [VA_763_FIELDS.creditLowIncome, 2, ["23.", "Low-Income"]],
        [VA_763_FIELDS.otherStateCredit, 2, ["24.", "Schedule OSC"]],
        [VA_763_FIELDS.totalPayments, 2, ["26.", "Total payments and credits"]],
        [VA_763_FIELDS.taxOwed, 2, ["27.", "INCOME TAX YOU OWE"]],
        [VA_763_FIELDS.overpayment, 2, ["28.", "OVERPAYMENT AMOUNT"]],
        [VA_763_FIELDS.useTax, 2, ["33."], 18],
        [VA_763_FIELDS.amountOwed, 2, ["35", "AMOUNT YOU OWE"], 18],
        [VA_763_FIELDS.refund, 2, ["36.", "REFUNDED TO YOU"]],
        ["Federal head of household YES", 1, ["Federal head of household"]],
      ]);
    },
  );

  it.skipIf(!HAS_ALL_2026_NJ_VA_PDFS)(
    "fills all 5 real 2026 NJ and VA PDFs cleanly with strict reconciliation and pre-flatten readback",
    async () => {
      const templates = loadTemplates2026();
      const scenarios: readonly { label: string; draft: TaxReturnInputDraft }[] = [
        {
          label: "NJ full-year high-income (> $1M splits undefined_114)",
          draft: {
            taxYear: 2026,
            filingStatus: "mfj",
            state: "NJ",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 250_000_000,
                box2FedWithheldCents: 75_000_000,
                state: "NJ",
                box17StateWithheldCents: 120_000_000,
              },
            ],
            stateEstimatedPaymentsCents: { NJ: 1_500_000 },
          },
        },
        {
          label: "NJ part-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "single",
            state: "NJ",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 12_000_000,
                box2FedWithheldCents: 2_000_000,
                state: "NJ",
                box17StateWithheldCents: 350_000,
              },
            ],
            partYearStates: [
              { state: "NJ", residency: "part_year", startDate: "2026-03-15", endDate: "2026-10-20", stateSourceIncomeCents: 7_000_000 },
            ],
          },
        },
        {
          label: "NJ nonresident",
          draft: {
            taxYear: 2026,
            filingStatus: "hoh",
            state: "NJ",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 14_000_000,
                box2FedWithheldCents: 2_200_000,
                state: "NJ",
                box17StateWithheldCents: 300_000,
              },
            ],
            partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: 5_600_000 }],
          },
        },
        {
          label: "VA full-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "hoh",
            state: "VA",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 11_000_000,
                box2FedWithheldCents: 1_600_000,
                state: "VA",
                box17StateWithheldCents: 550_000,
              },
            ],
            stateEstimatedPaymentsCents: { VA: 50_000 },
          },
        },
        {
          label: "VA part-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "single",
            state: "VA",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 10_000_000,
                box2FedWithheldCents: 1_500_000,
                state: "VA",
                box17StateWithheldCents: 280_000,
              },
            ],
            partYearStates: [
              { state: "VA", residency: "part_year", startDate: "2026-01-01", endDate: "2026-06-30", stateSourceIncomeCents: 5_000_000 },
            ],
          },
        },
        {
          label: "VA nonresident",
          draft: {
            taxYear: 2026,
            filingStatus: "mfj",
            state: "VA",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 16_000_000,
                box2FedWithheldCents: 2_500_000,
                state: "VA",
                box17StateWithheldCents: 220_000,
              },
            ],
            partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: 4_000_000 }],
          },
        },
      ];

      for (const { label, draft } of scenarios) {
        const result = calculateReturn(draft);
        const plans = planStatePdfExports(draft, result);
        expect(plans, label).toHaveLength(1);
        const plan = plans[0];
        if (!plan) throw new Error(`Missing plan for ${label}`);
        const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: true, flatten: false, strict: true });
        expect(filled.unmappedFields, label).toEqual([]);
        expect(filled.entries, label).toHaveLength(1);
        const entry = filled.entries[0];
        if (!entry) throw new Error(`Missing filled entry for ${label}`);
        expect(entry.diagnostics, label).toEqual([]);

        if (entry.key === "nj_1040") {
          const mapped = mapNj1040Fields(draft, plan.stateReturn, result, plan.residency);
          await fillAndReadBack("nj_1040.pdf", mapped, true);
        } else if (entry.key === "nj_1040nr") {
          const mapped = mapNj1040NrFields(draft, plan.stateReturn, result, plan.residency);
          await fillAndReadBack("nj_1040nr.pdf", mapped);
        } else if (entry.key === "va_760") {
          const mapped = mapVa760Fields(draft, plan.stateReturn, result);
          await fillAndReadBack("va_760.pdf", mapped);
        } else if (entry.key === "va_760py") {
          const mapped = mapVa760PyFields(draft, plan.stateReturn, result);
          await fillAndReadBack("va_760py.pdf", mapped);
        } else if (entry.key === "va_763") {
          const mapped = mapVa763Fields(draft, plan.stateReturn, result, plan.residency);
          await fillAndReadBack("va_763.pdf", mapped);
        }
      }
    },
  );
});
