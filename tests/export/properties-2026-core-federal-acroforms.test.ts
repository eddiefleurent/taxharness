import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFTextField } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { mapSchedule1AFields, SCHEDULE_1A_FIELDS } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule1A2026Fields, SCHEDULE_1A_2026_FIELDS } from "../../src/export/federal/f1040s1a-fields-2026.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { mapSchedule32026Fields, SCHEDULE_3_2026_FIELDS } from "../../src/export/federal/f1040s3-fields-2026.js";
import { FORM_5329_FIELDS, mapForm5329Fields } from "../../src/export/federal/f5329-fields.js";
import { FORM_5329_2026_FIELDS, mapForm53292026Fields } from "../../src/export/federal/f5329-fields-2026.js";
import { FORM_8959_FIELDS, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS, mapForm89592026Fields } from "../../src/export/federal/f8959-fields-2026.js";
import { SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import { type FormFieldValues, formatIrsDollarString } from "../../src/export/field-format.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "../../src/tax/index.js";

const FORMS_2026_DIR = resolve(process.cwd(), "assets/forms/2026");
const CORE_2026_PDFS = ["f1040.pdf", "f1040s1a.pdf", "f1040s2.pdf", "f1040s3.pdf", "f8959.pdf", "f5329.pdf"] as const;
const HAS_ALL_2026_PDFS = CORE_2026_PDFS.every((file) => existsSync(resolve(FORMS_2026_DIR, file)));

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

async function loadQuietPdfDocument(bytes: Uint8Array): Promise<PDFDocument> {
  const doc = await PDFDocument.load(bytes);
  doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict)?.delete(PDFName.of("XFA"));
  return doc;
}

async function loadPdfGeometry(filename: string): Promise<PdfTextGeometry> {
  const bytes = new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, filename)));
  const doc = await loadQuietPdfDocument(bytes);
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

function nearbyRowText(geom: PdfTextGeometry, fieldName: string): { page: number; rowText: string } {
  const field = geom.doc.getForm().getField(fieldName);
  const widgets = field.acroField.getWidgets();
  const widget = widgets[0];
  if (!widget) throw new Error(`Field ${fieldName} has no widgets`);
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
  const page = (pageIdx ?? 0) + 1;
  const yMid = rect.y + rect.height / 2;
  const tokens = (geom.pageTokens[page - 1] ?? [])
    .filter((token) => Math.abs(token.y + token.h / 2 - yMid) <= 9)
    .sort((a, b) => a.x - b.x)
    .map((token) => token.str);
  return { page, rowText: tokens.join(" ") };
}

function leftLabel(geom: PdfTextGeometry, fieldName: string): string {
  const rect = geom.doc.getForm().getField(fieldName).acroField.getWidgets()[0]?.getRectangle();
  if (!rect) throw new Error(`Field ${fieldName} has no widgets`);
  const { page } = nearbyRowText(geom, fieldName);
  return (geom.pageTokens[page - 1] ?? [])
    .filter((t) => t.x < rect.x && t.x > rect.x - 26 && t.y > rect.y - 1 && t.y < rect.y + 9)
    .sort((a, b) => a.x - b.x)
    .map((t) => t.str)
    .join("")
    .replace(/[.\s]/g, "");
}

async function fillAndReadBack(filename: string, values: FormFieldValues): Promise<void> {
  const bytes = new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, filename)));
  const doc = await loadQuietPdfDocument(bytes);
  const applied = applyFieldValuesToDocument(doc, filename, values);
  expect(applied.diagnostics).toEqual([]);
  expect(applied.appliedCount).toBe(Object.keys(values.text).length + Object.keys(values.checkboxes).length);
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
    if (field instanceof PDFCheckBox) expect(field.isChecked()).toBe(expected);
  }
}

function assertPrintedLines(
  geom: PdfTextGeometry,
  expectations: readonly (readonly [fieldName: string, expectedPage: number, expectedTokens: readonly string[]])[],
): void {
  for (const [fieldName, expectedPage, expectedTokens] of expectations) {
    const { page, rowText } = nearbyRowText(geom, fieldName);
    expect(page, `${fieldName} page`).toBe(expectedPage);
    for (const token of expectedTokens) {
      expect(rowText, `${fieldName} nearby text`).toContain(token);
    }
  }
}

describe("2026 Core Federal AcroForm Maps & Printed-Line Coordinate Verification", () => {
  it("splits 2026 Form 1040 Line 12f charitable deduction cleanly from Line 13a Schedule 1-A and Line 13b QBI without double-counting", () => {
    const standardDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      primaryAge: 68,
      spouseAge: 66,
      w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: 11_000_000, box2FedWithheldCents: 1_200_000 }],
      scheduleCNetProfitCents: 2_500_000,
      obbbDeductions: {
        qualifiedTipsCents: 600_000,
        qualifiedOvertimeCents: 400_000,
        qualifiedAutoLoanInterestCents: 300_000,
        nonItemizerCharitableCashCents: 250_000,
      },
    };
    const standardInput = TaxReturnInputSchema.parse(standardDraft);
    const standardResult = calculateReturn(standardDraft);
    const { federal } = standardResult;

    const line12fCents = nonItemizerCharitableDeductionCents(federal);
    const line13aCents = scheduleOneADeductionsCents(federal);
    expect(line12fCents).toBe(200_000);
    expect(line13aCents).toBeGreaterThan(0);
    expect(federal.qbiDeductionCents).toBeGreaterThan(0);
    expect(sumSafeCents([line12fCents, line13aCents])).toBe(federal.obbbDeductionsCents);

    const f1040 = mapForm10402026Fields(standardDraft, standardResult);
    const s1a = mapSchedule1A2026Fields(standardInput, standardResult);
    expect(s1a.divergence).toBeUndefined();
    expect(f1040.text[FORM_1040_2026_FIELDS.line12fNonItemizerCharitable]).toBe("2,000.00");
    expect(f1040.text[FORM_1040_2026_FIELDS.line13aScheduleOneADeductions]).toBe(s1a.text[SCHEDULE_1A_2026_FIELDS.line44Total]);
    expect(f1040.text[FORM_1040_2026_FIELDS.line13bQbiDeduction]).toBe(
      formatIrsDollarString(federal.qbiDeductionCents, federal.roundingMode),
    );
    expect(f1040.text[FORM_1040_2026_FIELDS.line14TotalDeductions]).toBe(
      formatIrsDollarString(
        sumSafeCents([federal.deductionCents, line12fCents, line13aCents, federal.qbiDeductionCents]),
        federal.roundingMode,
      ),
    );

    expect(s1a.warnings.some((w) => w.includes("lines 4a–4e"))).toBe(true);
    expect(s1a.warnings.some((w) => w.includes("lines 16a–16e"))).toBe(true);
    expect(s1a.warnings.some((w) => w.includes("lines 28a–28b"))).toBe(true);

    const itemizedDraft: TaxReturnInputDraft = {
      ...standardDraft,
      electItemized: true,
      scheduleA: {
        medicalExpensesCents: 0,
        stateAndLocalTaxesCents: 1_500_000,
        mortgageInterestCents: 2_500_000,
        charitableCashCents: 250_000,
        charitableNonCashCents: 0,
      },
    };
    const itemizedResult = calculateReturn(itemizedDraft);
    expect(nonItemizerCharitableDeductionCents(itemizedResult.federal)).toBe(0);
    const itemized1040 = mapForm10402026Fields(itemizedDraft, itemizedResult);
    expect(itemized1040.text[FORM_1040_2026_FIELDS.line12fNonItemizerCharitable]).toBeUndefined();
    expect(itemized1040.text[FORM_1040_2026_FIELDS.line13aScheduleOneADeductions]).toBe(
      mapSchedule1A2026Fields(TaxReturnInputSchema.parse(itemizedDraft), itemizedResult).text[SCHEDULE_1A_2026_FIELDS.line44Total],
    );
  });

  it("keeps Schedule 1-A out of 2026 returns whose only OBBBA deduction is the Line 12f charitable deduction", () => {
    for (const [cents, expected] of [
      [0, false],
      [100_000, true],
    ] as const) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2026,
        filingStatus: "single",
        state: "none",
        primaryAge: 40,
        w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: 8_000_000, box2FedWithheldCents: 900_000 }],
        obbbDeductions: { nonItemizerCharitableCashCents: 50_000, qualifiedTipsCents: cents },
      };
      const result = calculateReturn(draft);
      const f1040 = mapForm10402026Fields(draft, result);
      expect(f1040.text[FORM_1040_2026_FIELDS.line12fNonItemizerCharitable]).toBe("500.00");
      expect(SUPPORTING_FORMS.f1040s1a.triggered(TaxReturnInputSchema.parse(draft), result)).toBe(expected);
      expect(f1040.warnings.some((w) => w.includes("Schedule 1-A") && w.includes("line 13a"))).toBe(expected);
    }
  });

  it.skipIf(!HAS_ALL_2026_PDFS)("matches every mapped amount field to the line label printed immediately to its left", async () => {
    const { tips, overtime, autoLoan, senior } = SCHEDULE_1A_2026_FIELDS;
    const runs: [number, string[]][] = [
      [5, [tips.claimed]],
      [8, [tips.total, tips.capped, tips.magi, tips.threshold, tips.excess, tips.steps, tips.reduction, tips.deduction]],
      [17, [overtime.claimed]],
      [20, [overtime.total, overtime.capped, overtime.magi, overtime.threshold, overtime.excess]],
      [25, [overtime.steps, overtime.reduction, overtime.deduction]],
      [29, [autoLoan.total, autoLoan.capped, autoLoan.magi, autoLoan.threshold, autoLoan.excess]],
      [34, [autoLoan.steps, autoLoan.reduction, autoLoan.deduction]],
      [37, [senior.magi, senior.threshold, senior.excess, senior.reduction, senior.perPerson]],
      [43, [senior.total, SCHEDULE_1A_2026_FIELDS.line44Total]],
    ];
    const s1aLines = runs.flatMap(([start, names]) => names.map((name, i): [string, string] => [name, String(start + i)]));
    s1aLines.push([senior.primary, "42a"], [senior.spouse, "42b"]);
    const byKey = (fields: Readonly<Record<string, string>>): [string, string][] =>
      Object.entries(fields).flatMap(([key, name]): [string, string][] => {
        const line = /^line(\d+[a-z]?)(?=[A-Z])/.exec(key)?.[1];
        return line && !/\.c\d/.test(name) && !/Description|ExceptionCode|OtherFormNumber|IncomeType/.test(key) ? [[name, line]] : [];
      });
    const cases: [string, [string, string][]][] = [
      ["f1040.pdf", byKey(FORM_1040_2026_FIELDS)],
      ["f1040s1a.pdf", s1aLines],
      ["f1040s2.pdf", byKey(SCHEDULE_2_2026_FIELDS)],
      ["f1040s3.pdf", byKey(SCHEDULE_3_2026_FIELDS)],
      ["f8959.pdf", byKey(FORM_8959_2026_FIELDS)],
      ["f5329.pdf", byKey(FORM_5329_2026_FIELDS)],
    ];
    for (const [file, fields] of cases) {
      const geom = await loadPdfGeometry(file);
      expect(fields.length).toBeGreaterThan(15);
      expect(fields.map(([name]) => `${name} ${leftLabel(geom, name)}`)).toEqual(fields.map(([name, line]) => `${name} ${line}`));
    }
  });

  it("wires all 5 supporting forms in SUPPORTING_FORMS.mapByYear[2026]", () => {
    expect(SUPPORTING_FORMS.f1040s1a.mapByYear?.[2026]).toBe(mapSchedule1A2026Fields);
    expect(SUPPORTING_FORMS.f1040s2.mapByYear?.[2026]).toBe(mapSchedule22026Fields);
    expect(SUPPORTING_FORMS.f1040s3.mapByYear?.[2026]).toBe(mapSchedule32026Fields);
    expect(SUPPORTING_FORMS.f8959.mapByYear?.[2026]).toBe(mapForm89592026Fields);
    expect(SUPPORTING_FORMS.f5329.mapByYear?.[2026]).toBe(mapForm53292026Fields);
  });

  it.skipIf(!HAS_ALL_2026_PDFS)(
    "verifies every mapped 2026 widget coordinate sits beside its printed line number on all 6 real 2026 IRS PDFs",
    async () => {
      const f1040Geom = await loadPdfGeometry("f1040.pdf");
      assertPrintedLines(f1040Geom, [
        [FORM_1040_2026_FIELDS.filingStatusSingle, 1, ["Single"]],
        [FORM_1040_2026_FIELDS.filingStatusMfj, 1, ["Married filing jointly"]],
        [FORM_1040_2026_FIELDS.filingStatusMfs, 1, ["Married filing separately"]],
        [FORM_1040_2026_FIELDS.filingStatusHoh, 1, ["Head of household (HOH)"]],
        [FORM_1040_2026_FIELDS.filingStatusQss, 1, ["Qualifying surviving spouse (QSS)"]],
        [FORM_1040_2026_FIELDS.line6dMfsLivedApart, 1, ["6", "d"]],
        [FORM_1040_2026_FIELDS.line7bScheduleDNotRequired, 1, ["7", "b", "Schedule D not required"]],
        [FORM_1040_2026_FIELDS.line12eDeduction, 2, ["12", "e"]],
        [FORM_1040_2026_FIELDS.line12fNonItemizerCharitable, 2, ["12", "f", "non-itemizers"]],
        [FORM_1040_2026_FIELDS.line13aScheduleOneADeductions, 2, ["13", "a", "Schedule 1-A, line 44"]],
        [FORM_1040_2026_FIELDS.line13bQbiDeduction, 2, ["13", "b", "Qualified business income"]],
        [FORM_1040_2026_FIELDS.line14TotalDeductions, 2, ["14", "12e, 12f, 13a, and 13b"]],
        [FORM_1040_2026_FIELDS.line15TaxableIncome, 2, ["15", "taxable income"]],
        [FORM_1040_2026_FIELDS.line16Tax, 2, ["16", "Tax"]],
        [FORM_1040_2026_FIELDS.line17Schedule2Part1, 2, ["17", "Schedule 2, line 3"]],
        [FORM_1040_2026_FIELDS.line18TaxPlusSch2, 2, ["18", "Add lines 16 and 17"]],
        [FORM_1040_2026_FIELDS.line19ChildTaxCredit, 2, ["19", "Child tax credit"]],
        [FORM_1040_2026_FIELDS.line20Schedule3Credits, 2, ["20", "Schedule 3, line 8"]],
        [FORM_1040_2026_FIELDS.line21TotalCredits, 2, ["21", "Add lines 19 and 20"]],
        [FORM_1040_2026_FIELDS.line22TaxAfterCredits, 2, ["22", "Subtract line 21 from line 18"]],
        [FORM_1040_2026_FIELDS.line23OtherTaxes, 2, ["23", "Schedule 2, line 21"]],
        [FORM_1040_2026_FIELDS.line24aTotalTax, 2, ["24", "a", "total tax"]],
        [FORM_1040_2026_FIELDS.line24bForm1062Tax, 2, ["24", "b", "Form 1062"]],
        [FORM_1040_2026_FIELDS.line24cTotalTaxWith1062, 2, ["24", "c", "Add lines 24a and 24b"]],
        [FORM_1040_2026_FIELDS.line25aW2Withholding, 2, ["25", "a", "Form(s) W-2"]],
        [FORM_1040_2026_FIELDS.line25bForm1099Withholding, 2, ["25", "b", "Form(s) 1099"]],
        [FORM_1040_2026_FIELDS.line25cOtherWithholding, 2, ["25", "c", "Other forms"]],
        [FORM_1040_2026_FIELDS.line25dTotalWithholding, 2, ["25", "d", "Add lines 25a through 25c"]],
        [FORM_1040_2026_FIELDS.line26EstimatedPayments, 2, ["26", "2026 estimated tax payments"]],
        [FORM_1040_2026_FIELDS.line27aEarnedIncomeCredit, 2, ["27", "a", "Earned income credit"]],
        [FORM_1040_2026_FIELDS.line28AdditionalChildTaxCredit, 2, ["28", "Additional child tax credit"]],
        [FORM_1040_2026_FIELDS.line29EducationCredit, 2, ["29", "American opportunity credit"]],
        [FORM_1040_2026_FIELDS.line30RefundableAdoptionCredit, 2, ["30", "Refundable adoption credit"]],
        [FORM_1040_2026_FIELDS.line31Schedule3Payments, 2, ["31", "Schedule 3, line 15"]],
        [FORM_1040_2026_FIELDS.line32aOtherPaymentsSubtotal, 2, ["32", "a", "Add lines 27a, 28, 29, 30, and 31"]],
        [FORM_1040_2026_FIELDS.line32bSchedule3A, 2, ["32", "b", "Schedule 3-A"]],
        [FORM_1040_2026_FIELDS.line32cOtherPayments, 2, ["32", "c", "Subtract line 32b from line 32a"]],
        [FORM_1040_2026_FIELDS.line33TotalPayments, 2, ["33", "total payments"]],
        [FORM_1040_2026_FIELDS.line34Overpayment, 2, ["34", "overpaid"]],
        [FORM_1040_2026_FIELDS.line35aRefunded, 2, ["35", "a", "refunded to you"]],
        [FORM_1040_2026_FIELDS.line37AmountOwed, 2, ["37", "amount you owe"]],
        [FORM_1040_2026_FIELDS.line38EstimatedTaxPenalty, 2, ["38", "Estimated tax penalty"]],
      ]);

      const s1aGeom = await loadPdfGeometry("f1040s1a.pdf");
      assertPrintedLines(s1aGeom, [
        [SCHEDULE_1A_2026_FIELDS.line1Agi, 1, ["1", "line 11b"]],
        [SCHEDULE_1A_2026_FIELDS.line3Magi, 1, ["3", "Add lines 1 and 2e"]],
        [SCHEDULE_1A_2026_FIELDS.tips.claimed, 1, ["5", "Add lines 4a through 4e"]],
        [SCHEDULE_1A_2026_FIELDS.tips.total, 1, ["8", "Add lines 5 and 7"]],
        [SCHEDULE_1A_2026_FIELDS.tips.capped, 1, ["9", "$25,000"]],
        [SCHEDULE_1A_2026_FIELDS.tips.deduction, 1, ["15", "Qualified tips deduction"]],
        [SCHEDULE_1A_2026_FIELDS.overtime.claimed, 2, ["17", "Add lines 16a through 16e"]],
        [SCHEDULE_1A_2026_FIELDS.overtime.total, 2, ["20", "Add lines 17 and 19"]],
        [SCHEDULE_1A_2026_FIELDS.overtime.capped, 2, ["21", "$12,500"]],
        [SCHEDULE_1A_2026_FIELDS.overtime.deduction, 2, ["27", "Qualified overtime compensation deduction"]],
        [SCHEDULE_1A_2026_FIELDS.autoLoan.claimed, 3, ["28a"]],
        [SCHEDULE_1A_2026_FIELDS.autoLoan.total, 3, ["29", "Add lines 28a and 28b"]],
        [SCHEDULE_1A_2026_FIELDS.autoLoan.capped, 3, ["30", "$10,000"]],
        [SCHEDULE_1A_2026_FIELDS.autoLoan.deduction, 3, ["36"]],
        [SCHEDULE_1A_2026_FIELDS.senior.magi, 3, ["37", "line 3"]],
        [SCHEDULE_1A_2026_FIELDS.senior.total, 3, ["43", "Enhanced deduction for seniors"]],
        [SCHEDULE_1A_2026_FIELDS.line44Total, 3, ["44", "Add lines 15, 27, 36, and 43"]],
      ]);

      const s2Geom = await loadPdfGeometry("f1040s2.pdf");
      assertPrintedLines(s2Geom, [
        [SCHEDULE_2_2026_FIELDS.line1aExcessAptc, 1, ["1", "a", "8962"]],
        [SCHEDULE_2_2026_FIELDS.line2Amt, 1, ["2", "Alternative minimum tax"]],
        [SCHEDULE_2_2026_FIELDS.line3PartOneTotal, 1, ["3", "line 17"]],
        [SCHEDULE_2_2026_FIELDS.line4SelfEmploymentTax, 1, ["4361", "4029"]],
        [SCHEDULE_2_2026_FIELDS.line5AdditionalRetirementTax, 1, ["5"]],
        [SCHEDULE_2_2026_FIELDS.line6NetInvestmentIncomeTax, 1, ["6", "Net investment income tax"]],
        [SCHEDULE_2_2026_FIELDS.line11AdditionalMedicareSeTax, 1, ["11", "Additional Medicare Tax on self-employment"]],
        [SCHEDULE_2_2026_FIELDS.line13cHsaDistributionTax, 1, ["13", "c", "HSA distributions"]],
        [SCHEDULE_2_2026_FIELDS.line13dHsaEligibilityTax, 1, ["13d", "Form 8889"]],
        [SCHEDULE_2_2026_FIELDS.line14TotalAdditionalIncomeTaxes, 2, ["14", "Add lines 13a through 13z"]],
        [SCHEDULE_2_2026_FIELDS.line15SectionATotal, 2, ["15", "Add lines 4 through 11 and line 14"]],
        [SCHEDULE_2_2026_FIELDS.line16aForm4137Tax, 2, ["16", "a", "Form 4137"]],
        [SCHEDULE_2_2026_FIELDS.line16bForm8919Tax, 2, ["16", "b", "Form 8919"]],
        [SCHEDULE_2_2026_FIELDS.line16cSsMedicareSubtotal, 2, ["16", "c", "Add lines 16a and 16b"]],
        [SCHEDULE_2_2026_FIELDS.line17aHouseholdEmploymentTaxes, 2, ["17", "a", "Schedule H"]],
        [SCHEDULE_2_2026_FIELDS.line17bAdditionalMedicareWageTax, 2, ["17b", "Form 8959"]],
        [SCHEDULE_2_2026_FIELDS.line17cUncollectedFicaTax, 2, ["17c", "Form W-2, box 12"]],
        [SCHEDULE_2_2026_FIELDS.line17dOtherEmploymentSubtotal, 2, ["17", "d", "Add lines 17a through 17c"]],
        [SCHEDULE_2_2026_FIELDS.line18ExcessContributionsTax, 2, ["18", "Form 5329"]],
        [SCHEDULE_2_2026_FIELDS.line20SectionBTotal, 2, ["20", "Add lines 16c, 17d, 18, and 19c"]],
        [SCHEDULE_2_2026_FIELDS.line21TotalOtherTaxes, 2, ["21", "line 23"]],
      ]);

      const s3Geom = await loadPdfGeometry("f1040s3.pdf");
      assertPrintedLines(s3Geom, [
        [SCHEDULE_3_2026_FIELDS.line1ForeignTaxCredit, 1, ["1", "Foreign tax credit"]],
        [SCHEDULE_3_2026_FIELDS.line5aResidentialCleanEnergyCredit, 1, ["5", "a", "Residential clean energy"]],
        [SCHEDULE_3_2026_FIELDS.line8NonrefundableCredits, 1, ["8", "line 20"]],
        [SCHEDULE_3_2026_FIELDS.line9NetPremiumTaxCredit, 1, ["9", "Net premium tax credit"]],
        [SCHEDULE_3_2026_FIELDS.line11ExcessSocialSecurity, 1, ["11", "Excess social security"]],
        [SCHEDULE_3_2026_FIELDS.line13bSection1341Credit, 1, ["13b"]],
        [SCHEDULE_3_2026_FIELDS.line13eForm1062, 1, ["13e"]],
        [SCHEDULE_3_2026_FIELDS.line13zDescription, 1, ["13z"]],
        [SCHEDULE_3_2026_FIELDS.line13zOtherPayments, 1, ["13z"]],
        [SCHEDULE_3_2026_FIELDS.line14TotalOtherPayments, 1, ["14", "Add lines 13a through 13z"]],
        [SCHEDULE_3_2026_FIELDS.line15OtherPayments, 1, ["15", "line 31"]],
      ]);

      const f8959Geom = await loadPdfGeometry("f8959.pdf");
      assertPrintedLines(f8959Geom, [
        [FORM_8959_2026_FIELDS.line1MedicareWages, 1, ["1", "box 5"]],
        [FORM_8959_2026_FIELDS.line4TotalWages, 1, ["4", "Add lines 1 through 3"]],
        [FORM_8959_2026_FIELDS.line7WageTax, 1, ["7"]],
        [FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax, 1, ["12"]],
        [FORM_8959_2026_FIELDS.line13SelfEmploymentIncome, 1, ["13"]],
        [FORM_8959_2026_FIELDS.line14Threshold, 1, ["14", "$200,000"]],
        [FORM_8959_2026_FIELDS.line15Wages, 1, ["15", "line 4"]],
        [FORM_8959_2026_FIELDS.line16RemainingThreshold, 1, ["16", "Subtract line 15 from line 14"]],
        [FORM_8959_2026_FIELDS.line17Excess, 1, ["17", "Subtract line 16 from line 13"]],
        [FORM_8959_2026_FIELDS.line18SelfEmploymentTax, 1, ["18", "line 11"]],
        [FORM_8959_2026_FIELDS.line19MedicareWithheld, 1, ["19", "box 6"]],
        [FORM_8959_2026_FIELDS.line24TotalWithholding, 1, ["24"]],
      ]);

      const f5329Geom = await loadPdfGeometry("f5329.pdf");
      assertPrintedLines(f5329Geom, [
        [FORM_5329_2026_FIELDS.line1EarlyDistributions, 1, ["1", "Early distributions"]],
        [FORM_5329_2026_FIELDS.line2ExceptionCode, 1, ["exception number"]],
        [FORM_5329_2026_FIELDS.line2ExcludedAmount, 1, ["2"]],
        [FORM_5329_2026_FIELDS.line3SubjectToTax, 1, ["3", "Subtract line 2 from line 1"]],
        [FORM_5329_2026_FIELDS.line4AdditionalTax, 1, ["4", "Schedule 2 (Form 1040), line 5"]],
        [FORM_5329_2026_FIELDS.line9PriorYearExcess, 1, ["9", "line 16 of your 2025 Form 5329"]],
        [FORM_5329_2026_FIELDS.line17AdditionalTax, 1, ["17", "Schedule 2 (Form 1040), line 18"]],
        [FORM_5329_2026_FIELDS.line18PriorYearExcess, 1, ["18", "line 24 of your 2025 Form 5329"]],
        [FORM_5329_2026_FIELDS.line25AdditionalTax, 1, ["25", "Schedule 2 (Form 1040), line 18"]],
        [FORM_5329_2026_FIELDS.line42PriorYearExcess, 2, ["42", "line 48 of your 2025 Form 5329"]],
        [FORM_5329_2026_FIELDS.line49AdditionalTax, 2, ["49", "Schedule 2 (Form 1040), line 18"]],
        [FORM_5329_2026_FIELDS.line52bRmdOther, 3, ["52", "b", "Minimum required distribution"]],
        [FORM_5329_2026_FIELDS.line54aTaxTimely, 3, ["54", "a", "10%"]],
        [FORM_5329_2026_FIELDS.line54bTaxOther, 3, ["54", "b", "25%"]],
        [FORM_5329_2026_FIELDS.line55TotalRmdTax, 3, ["55"]],
      ]);
    },
  );

  it.skipIf(!HAS_ALL_2026_PDFS)(
    "fills all 6 real 2026 IRS PDFs cleanly, reads back every mapped value, and reconciles cross-form totals",
    async () => {
      const rich2026Draft: TaxReturnInputDraft = {
        taxYear: 2026,
        filingStatus: "single",
        state: "none",
        primaryAge: 67,
        w2s: [
          {
            id: "w1",
            employer: "BigCo",
            owner: "primary",
            box1WagesCents: 22_000_000,
            box2FedWithheldCents: 4_500_000,
            socialSecurityTaxWithheldCents: 1_200_000,
            box5MedicareWagesCents: 22_000_000,
            box6MedicareWithheldCents: 337_000,
          },
          {
            id: "w2",
            employer: "SecondCo",
            owner: "primary",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 300_000,
            socialSecurityTaxWithheldCents: 124_000,
            box5MedicareWagesCents: 2_000_000,
            box6MedicareWithheldCents: 29_000,
          },
        ],
        scheduleCNetProfitCents: 4_000_000,
        form1099Divs: [
          {
            id: "d1",
            payer: "Fund",
            owner: "primary",
            box1aOrdinaryDividendsCents: 3_000_000,
            box1bQualifiedDividendsCents: 2_000_000,
            box4FedWithheldCents: 0,
            box7ForeignTaxPaidCents: 20_000,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            payer: "IRA Trust",
            owner: "primary",
            box1GrossDistributionCents: 500_000,
            box2aTaxableAmountCents: 500_000,
            box4FedWithheldCents: 50_000,
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
        form5329: { primaryTraditionalIraExcess: { currentYearExcessOverrideCents: 200_000 } },
        obbbDeductions: {
          qualifiedTipsCents: 500_000,
          qualifiedOvertimeCents: 300_000,
          qualifiedAutoLoanInterestCents: 200_000,
          nonItemizerCharitableCashCents: 150_000,
        },
        irc1341Repayment: { repaidAmountCents: 500_000, priorYearTaxReductionCents: 250_000 },
      };

      const input = TaxReturnInputSchema.parse(rich2026Draft);
      const result = calculateReturn(rich2026Draft);

      const f1040 = mapForm10402026Fields(rich2026Draft, result);
      const s1a = mapSchedule1A2026Fields(input, result);
      const s2 = mapSchedule22026Fields(input, result);
      const s3 = mapSchedule32026Fields(input, result);
      const f8959 = mapForm89592026Fields(input, result);
      const f5329 = mapForm53292026Fields(input, result);

      expect(s1a.divergence).toBeUndefined();
      expect(s2.divergence).toBeUndefined();
      expect(s3.divergence).toBeUndefined();
      expect(f8959.divergence).toBeUndefined();
      expect(f5329.divergence).toBeUndefined();

      expect(result.federal.seNetEarningsCents).toBeGreaterThan(0);
      expect(f8959.text["topmostSubform[0].Page1[0].f1_10[0]"]).toBeUndefined();
      expect(f8959.text["topmostSubform[0].Page1[0].f1_11[0]"]).toBeUndefined();
      expect(f8959.text["topmostSubform[0].Page1[0].f1_12[0]"]).toBeUndefined();
      expect(f8959.text["topmostSubform[0].Page1[0].f1_13[0]"]).toBeUndefined();
      expect(Number((f8959.text[FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax] ?? "0").replace(/,/g, ""))).toBeGreaterThan(0);
      expect(Number((f8959.text[FORM_8959_2026_FIELDS.line18SelfEmploymentTax] ?? "0").replace(/,/g, ""))).toBeGreaterThan(0);
      expect(f8959.text[FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax]).toBe(
        s2.text[SCHEDULE_2_2026_FIELDS.line17bAdditionalMedicareWageTax],
      );
      expect(f8959.text[FORM_8959_2026_FIELDS.line18SelfEmploymentTax]).toBe(s2.text[SCHEDULE_2_2026_FIELDS.line11AdditionalMedicareSeTax]);
      expect(f5329.text[FORM_5329_2026_FIELDS.line4AdditionalTax]).toBe(s2.text[SCHEDULE_2_2026_FIELDS.line5AdditionalRetirementTax]);
      expect(f5329.text[FORM_5329_2026_FIELDS.line17AdditionalTax]).toBe("120.00");
      expect(f5329.text[FORM_5329_2026_FIELDS.line17AdditionalTax]).toBe(s2.text[SCHEDULE_2_2026_FIELDS.line18ExcessContributionsTax]);
      expect(s3.text["topmostSubform[0].Page1[0].f1_08[0]"]).toBeUndefined();
      expect(s3.text[SCHEDULE_3_2026_FIELDS.line13bSection1341Credit]).toBe("2,500.00");
      expect(s3.text[SCHEDULE_3_2026_FIELDS.line13zDescription]).toBeUndefined();
      expect(s3.text[SCHEDULE_3_2026_FIELDS.line13zOtherPayments]).toBeUndefined();
      expect(s3.text[SCHEDULE_3_2026_FIELDS.line15OtherPayments]).toBe(f1040.text[FORM_1040_2026_FIELDS.line31Schedule3Payments]);
      expect(s2.text[SCHEDULE_2_2026_FIELDS.line21TotalOtherTaxes]).toBe(f1040.text[FORM_1040_2026_FIELDS.line23OtherTaxes]);

      await fillAndReadBack("f1040.pdf", f1040);
      await fillAndReadBack("f1040s1a.pdf", s1a);
      await fillAndReadBack("f1040s2.pdf", s2);
      await fillAndReadBack("f1040s3.pdf", s3);
      await fillAndReadBack("f8959.pdf", f8959);
      await fillAndReadBack("f5329.pdf", f5329);
    },
  );

  it("keeps 2025 mappers and field contracts 100% unchanged across all 6 core forms", () => {
    const draft2025: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      primaryAge: 67,
      w2s: [
        {
          id: "w1",
          employer: "Co",
          owner: "primary",
          box1WagesCents: 22_000_000,
          box2FedWithheldCents: 4_000_000,
          box5MedicareWagesCents: 22_000_000,
          box6MedicareWithheldCents: 337_000,
        },
      ],
      scheduleCNetProfitCents: 3_000_000,
      form1099Rs: [
        {
          id: "r1",
          payer: "IRA",
          owner: "primary",
          box1GrossDistributionCents: 200_000,
          box2aTaxableAmountCents: 200_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "1",
          iraSepSimple: true,
        },
      ],
      obbbDeductions: { qualifiedTipsCents: 200_000, qualifiedOvertimeCents: 100_000, qualifiedAutoLoanInterestCents: 100_000 },
      irc1341Repayment: { repaidAmountCents: 400_000, priorYearTaxReductionCents: 200_000 },
    };
    const input = TaxReturnInputSchema.parse(draft2025);
    const result = calculateReturn(draft2025);
    const f1040 = mapForm1040Fields(draft2025, result);
    const s1a = mapSchedule1AFields(input, result);
    const s2 = mapSchedule2Fields(input, result);
    const s3 = mapSchedule3Fields(input, result);
    const f8959 = mapForm8959Fields(input, result);
    const f5329 = mapForm5329Fields(input, result);

    expect(f1040.text[FORM_1040_FIELDS.line13bScheduleOneADeductions]).toBe(s1a.text[SCHEDULE_1A_FIELDS.line38Total]);
    expect(f1040.text[FORM_1040_FIELDS.line23OtherTaxes]).toBe(s2.text[SCHEDULE_2_FIELDS.line21TotalOtherTaxes]);
    expect(f1040.text[FORM_1040_FIELDS.line31Schedule3Payments]).toBe(s3.text[SCHEDULE_3_FIELDS.line15OtherPayments]);
    expect(f8959.text[FORM_8959_FIELDS.line18TotalTax]).toBe(s2.text[SCHEDULE_2_FIELDS.line11AdditionalMedicareTax]);
    expect(f5329.text[FORM_5329_FIELDS.line4AdditionalTax]).toBe(s2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]);
    expect(FORM_5329_FIELDS.line1EarlyDistributions).toBe("topmostSubform[0].Page1[0].f1_9[0]");
    expect(FORM_8959_FIELDS.line8SelfEmploymentIncome).toBe("topmostSubform[0].Page1[0].f1_10[0]");
  });
});
