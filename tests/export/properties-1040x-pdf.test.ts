import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  CORE_IRS_FORM_KEYS,
  ExportReconciliationError,
  FORM_1040X_FIELDS,
  FORM_1040X_LINE_FIELDS,
  FORM_1040X_LINE30_CHECKBOXES,
  FORM_1040X_SETTLEMENT_FIELDS,
  fill1040XDocument,
  fill1040XDraft,
  mapForm1040XFields,
  reconcileForm1040XFields,
  reconcileOfficialPdfFields,
} from "../../src/export/index.js";
import { TAX_YEARS, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, amendmentInputs, calculateAmendment, FiledValuesSchema, freezeValues } from "../../src/tax/index.js";

const path = "assets/forms/2025/f1040x.pdf";
function draft() {
  const original = AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    form1099Ints: [{ id: "a", payer: "Bank", box1InterestCents: 110000 }],
  });
  const corrected = AuditInputSchema.parse({ ...original, form1099Ints: [{ id: "a", payer: "Bank", box1InterestCents: 105000 }] });
  return calculateAmendment(
    corrected,
    { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
    calculateReturn,
  );
}

function hasCalculationAction(dict: PDFDict): boolean {
  const aa = dict.lookup(PDFName.of("AA"));
  if (aa instanceof PDFDict && aa.has(PDFName.of("C"))) return true;
  const kids = dict.lookup(PDFName.of("Kids"));
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = dict.context.lookup(kids.get(i));
      if (kid instanceof PDFDict && hasCalculationAction(kid)) return true;
    }
  }
  return false;
}

describe("Form 1040-X production template", () => {
  it("keeps f1040x out of CORE_IRS_FORM_KEYS", () => {
    expect(CORE_IRS_FORM_KEYS).not.toContain("f1040x");
  });

  it("rejects mismatched qualifyingSurvivingSpouse across baseline, original, and corrected returns", () => {
    const base = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "wholeDollar",
      state: "none",
    });
    const mfjNotQss = AuditInputSchema.parse({ ...base, qualifyingSurvivingSpouse: false });
    const req = { original: base, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
    expect(() => amendmentInputs(mfjNotQss, req)).toThrow(/filing status/i);
    expect(() => amendmentInputs(base, { ...req, original: mfjNotQss })).toThrow(/filing status/i);
    expect(() => amendmentInputs(base, { ...req, previouslyAdjusted: true, adjusted: mfjNotQss })).toThrow(/filing status/i);
  });

  it("rejects unpinned bytes before loading the PDF", async () => {
    await expect(fill1040XDraft(new Uint8Array([1]), draft())).rejects.toThrow("pinned");
  });

  it.skipIf(!existsSync(path))("reads back the 2025 fields, signed changes, line 19 and Part II from both official pages", async () => {
    const report = draft();
    const bytes = await fill1040XDraft(readFileSync(path), report);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    const acro = doc.catalog.getAcroForm();
    expect(acro?.dict.has(PDFName.of("XFA"))).toBe(false);
    expect(acro?.dict.has(PDFName.of("CO"))).toBe(false);
    const form = doc.getForm();
    const fields = form.getFields();
    expect(fields.some((f) => hasCalculationAction(f.acroField.dict))).toBe(false);
    function value(name: string) {
      const field = fields.find((f) => f.getName().endsWith(`.${name}[0]`));
      if (!(field instanceof PDFTextField)) throw new Error("Not a text field");
      return field.getText();
    }
    expect(value("f1_01")).toBe("2025");
    expect(form.getCheckBox("topmostSubform[0].Page1[0].c1_3[0]").isChecked()).toBe(true);
    expect(value("f1_18")).toBe("1,100.00");
    expect(value("f1_19")).toBe("(50.00)");
    expect(value("f1_20")).toBe("1,050.00");
    expect(value("f1_71")).toBe("0.00");
    expect(value("f2_35")?.split(/\s+/).join(" ")).toBe(report.explanation.split(/\s+/).join(" "));
    expect(value("f1_05")).toBeUndefined();
  });

  it.skipIf(!existsSync(path))("sanitizes non-WinAnsi explanation text and emits non_winansi_replaced diagnostic", async () => {
    const report = { ...draft(), explanation: "Updated W-2 wages: $80,000 → $87,500 after corrected “W-2c”." };
    const rendered = await fill1040XDocument(readFileSync(path), report);
    expect(rendered.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "non_winansi_replaced", formLabel: "Form 1040-X", fieldName: FORM_1040X_FIELDS.part2Explanation }),
      ]),
    );
    expect(rendered.readback.text[FORM_1040X_FIELDS.part2Explanation]).toContain("?");
    expect(rendered.readback.text[FORM_1040X_FIELDS.part2Explanation]).toContain('"W-2c"');
  });

  it.skipIf(!existsSync(path))("populates Line 6 tax method, Line 15 refundable credits, and Part I dependents without PII", async () => {
    const child = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
    const otherDep = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
    const original = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6000000, box2FedWithheldCents: 500000 }],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child, child] },
    });
    const corrected = AuditInputSchema.parse({
      ...original,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8750000, box2FedWithheldCents: 500000 }],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child, child, child, child, otherDep] },
      form8863: { students: [{ id: "edu-1", creditType: "aotc", qualifiedExpensesCents: 400000, meetsAotcEligibility: true }] },
      adoptionCredit: {
        children: [{ id: "adopt-1", qualifiedExpensesCents: 1000000, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
      },
    });
    const report = calculateAmendment(
      corrected,
      { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
      calculateReturn,
    );
    const rendered = await fill1040XDocument(readFileSync(path), report);
    const doc = await PDFDocument.load(rendered.bytes);
    const form = doc.getForm();
    expect(form.getCheckBox(FORM_1040X_FIELDS.filingStatusQss).isChecked()).toBe(true);
    expect(form.getCheckBox(FORM_1040X_FIELDS.filingStatusMfj).isChecked()).toBe(false);
    expect(form.getTextField(FORM_1040X_FIELDS.line6TaxMethod).getText()).toBe("Tax Table");
    expect(form.getCheckBox(FORM_1040X_FIELDS.line15Form8863).isChecked()).toBe(true);
    expect(form.getCheckBox(FORM_1040X_FIELDS.line15OtherCheckbox).isChecked()).toBe(true);
    expect(form.getTextField(FORM_1040X_FIELDS.line15OtherSpecify).getText()).toBe("Form 8839");
    expect(form.getTextField(FORM_1040X_FIELDS.line25ChildrenOriginalCount).getText()).toBe("2");
    expect(form.getTextField(FORM_1040X_FIELDS.line25ChildrenChangeCount).getText()).toBe("2");
    expect(form.getTextField(FORM_1040X_FIELDS.line25ChildrenCorrectedCount).getText()).toBe("4");
    expect(form.getTextField(FORM_1040X_FIELDS.line27OtherOriginalCount).getText()).toBe("0");
    expect(form.getTextField(FORM_1040X_FIELDS.line27OtherChangeCount).getText()).toBe("1");
    expect(form.getTextField(FORM_1040X_FIELDS.line27OtherCorrectedCount).getText()).toBe("1");
    expect(form.getCheckBox(FORM_1040X_FIELDS.part1MoreThanFourDependents).isChecked()).toBe(true);
    expect(form.getTextField("topmostSubform[0].Page1[0].f1_03[0]").getText()).toBeUndefined();
    expect(form.getTextField("topmostSubform[0].Page1[0].f1_05[0]").getText()).toBeUndefined();
    expect(form.getTextField("topmostSubform[0].Page2[0].Table_Dependents[0].Row1[0].f2_19[0]").getText()).toBeUndefined();

    const result = calculateReturn(corrected);
    expect(() => reconcileOfficialPdfFields(corrected, result, { form1040X: { report, fields: rendered.readback } })).not.toThrow();

    const tampered = mapForm1040XFields(report);
    tampered.checkboxes[FORM_1040X_FIELDS.filingStatusQss] = false;
    tampered.checkboxes[FORM_1040X_FIELDS.filingStatusMfj] = true;
    expect(() => reconcileOfficialPdfFields(corrected, result, { form1040X: { report, fields: tampered } })).toThrow(
      ExportReconciliationError,
    );
  });

  it.skipIf(!existsSync(path))(
    "keeps Part I blank on wage-only amendments with unchanged dependents and populates all 24 Line 30 checkboxes when dependents change",
    async () => {
      const dep1 = {
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
        eicDetails: { monthsInUs: 12, studentUnder24: true },
      };
      const dep2 = {
        qualifyingChildUnder17: false,
        meetsCitizenshipRequirement: true,
        tin: "other_timely_tin" as const,
        isDisabled: true,
        eicDetails: { monthsInUs: 8 },
      };
      const dep3 = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
      const dep4 = {
        qualifyingChildUnder17: false,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
        eicDetails: { monthsInUs: 4, disabled: true },
      };
      const original = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6000000, box2FedWithheldCents: 500000 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [dep1] },
      });
      const wageOnly = AuditInputSchema.parse({
        ...original,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6500000, box2FedWithheldCents: 500000 }],
      });
      const unchangedReport = calculateAmendment(
        wageOnly,
        { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
        calculateReturn,
      );
      const unchangedRendered = await fill1040XDocument(readFileSync(path), unchangedReport);
      const unchangedForm = (await PDFDocument.load(unchangedRendered.bytes)).getForm();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenOriginalCount).getText()).toBeUndefined();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenChangeCount).getText()).toBeUndefined();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenCorrectedCount).getText()).toBeUndefined();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line27OtherOriginalCount).getText()).toBeUndefined();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line27OtherChangeCount).getText()).toBeUndefined();
      expect(unchangedForm.getTextField(FORM_1040X_FIELDS.line27OtherCorrectedCount).getText()).toBeUndefined();
      expect(unchangedForm.getCheckBox(FORM_1040X_FIELDS.part1MoreThanFourDependents).isChecked()).toBe(false);
      for (const slot of FORM_1040X_LINE30_CHECKBOXES) {
        for (const field of Object.values(slot)) {
          expect(unchangedForm.getCheckBox(field).isChecked()).toBe(false);
        }
      }

      const changedDeps = AuditInputSchema.parse({
        ...original,
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [dep1, dep2, dep3, dep4, dep3] },
      });
      const changedReport = calculateAmendment(
        changedDeps,
        { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
        calculateReturn,
      );
      const changedRendered = await fill1040XDocument(readFileSync(path), changedReport);
      const changedForm = (await PDFDocument.load(changedRendered.bytes)).getForm();
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenOriginalCount).getText()).toBe("1");
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenChangeCount).getText()).toBe("3");
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line25ChildrenCorrectedCount).getText()).toBe("4");
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line27OtherOriginalCount).getText()).toBe("0");
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line27OtherChangeCount).getText()).toBe("1");
      expect(changedForm.getTextField(FORM_1040X_FIELDS.line27OtherCorrectedCount).getText()).toBe("1");
      expect(changedForm.getCheckBox(FORM_1040X_FIELDS.part1MoreThanFourDependents).isChecked()).toBe(true);

      const s1 = FORM_1040X_LINE30_CHECKBOXES[0];
      const s2 = FORM_1040X_LINE30_CHECKBOXES[1];
      const s3 = FORM_1040X_LINE30_CHECKBOXES[2];
      const s4 = FORM_1040X_LINE30_CHECKBOXES[3];
      if (!s1 || !s2 || !s3 || !s4) throw new Error("Expected 4 Line 30 dependent slots.");
      expect(changedForm.getCheckBox(s1.livedWithYouMoreThanHalfYear).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s1.livedInUsMoreThanHalfYear).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s1.fullTimeStudent).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s1.permanentlyDisabled).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s1.childTaxCredit).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s1.creditForOtherDependents).isChecked()).toBe(false);

      expect(changedForm.getCheckBox(s2.livedWithYouMoreThanHalfYear).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s2.livedInUsMoreThanHalfYear).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s2.fullTimeStudent).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s2.permanentlyDisabled).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s2.childTaxCredit).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s2.creditForOtherDependents).isChecked()).toBe(true);

      expect(changedForm.getCheckBox(s3.livedWithYouMoreThanHalfYear).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s3.livedInUsMoreThanHalfYear).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s3.fullTimeStudent).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s3.permanentlyDisabled).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s3.childTaxCredit).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s3.creditForOtherDependents).isChecked()).toBe(false);

      expect(changedForm.getCheckBox(s4.livedWithYouMoreThanHalfYear).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s4.livedInUsMoreThanHalfYear).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s4.fullTimeStudent).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s4.permanentlyDisabled).isChecked()).toBe(true);
      expect(changedForm.getCheckBox(s4.childTaxCredit).isChecked()).toBe(false);
      expect(changedForm.getCheckBox(s4.creditForOtherDependents).isChecked()).toBe(true);
    },
    30_000,
  );

  it("detects mutations on every previously unverified Form 1040-X field and all 24 Line 30 checkboxes", () => {
    const base = draft();
    const report = {
      ...base,
      taxMethod: "Tax Table",
      refundableCredits: {
        schedule8812: true,
        form2439: false,
        form4136: true,
        form8863: false,
        form8885: false,
        form8962: true,
        other: "Form 8839",
      },
      settlement: { ...base.settlement, "16": 50000, "17": 50000, "19": 50000, "21": 50000, "22": 0, "23": 50000 },
      dependents: {
        changed: true,
        children: { originalCount: 1, changeCount: 1, correctedCount: 2 },
        other: { originalCount: 0, changeCount: 1, correctedCount: 1 },
        moreThanFour: true,
        line30: [
          {
            livedWithYouMoreThanHalfYear: true,
            livedInUsMoreThanHalfYear: true,
            fullTimeStudent: true,
            permanentlyDisabled: false,
            childTaxCredit: true,
            creditForOtherDependents: false,
          },
          {
            livedWithYouMoreThanHalfYear: false,
            livedInUsMoreThanHalfYear: false,
            fullTimeStudent: false,
            permanentlyDisabled: true,
            childTaxCredit: false,
            creditForOtherDependents: true,
          },
        ],
      },
    };
    const valid = mapForm1040XFields(report);
    expect(() => reconcileForm1040XFields(report, valid)).not.toThrow();

    const textFields = [
      FORM_1040X_FIELDS.line6TaxMethod,
      FORM_1040X_FIELDS.line15OtherSpecify,
      FORM_1040X_FIELDS.line23AppliedTaxYear,
      FORM_1040X_FIELDS.line25ChildrenOriginalCount,
      FORM_1040X_FIELDS.line25ChildrenChangeCount,
      FORM_1040X_FIELDS.line25ChildrenCorrectedCount,
      FORM_1040X_FIELDS.line27OtherOriginalCount,
      FORM_1040X_FIELDS.line27OtherChangeCount,
      FORM_1040X_FIELDS.line27OtherCorrectedCount,
      FORM_1040X_FIELDS.part2Explanation,
    ];
    for (const field of textFields) {
      const mutated = { ...valid, text: { ...valid.text, [field]: "CORRUPTED" }, checkboxes: { ...valid.checkboxes } };
      let caught: unknown;
      try {
        reconcileForm1040XFields(report, mutated);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      if (caught instanceof ExportReconciliationError) {
        expect(caught.issues.some((issue) => issue.field === field)).toBe(true);
      }
    }

    const checkboxFields = [
      FORM_1040X_FIELDS.line15Schedule8812,
      FORM_1040X_FIELDS.line15Form2439,
      FORM_1040X_FIELDS.line15Form4136,
      FORM_1040X_FIELDS.line15Form8863,
      FORM_1040X_FIELDS.line15Form8885,
      FORM_1040X_FIELDS.line15Form8962,
      FORM_1040X_FIELDS.line15OtherCheckbox,
      FORM_1040X_FIELDS.part1MoreThanFourDependents,
      ...FORM_1040X_LINE30_CHECKBOXES.flatMap((slot) => Object.values(slot)),
    ];
    expect(checkboxFields).toHaveLength(32);
    for (const field of checkboxFields) {
      const mutated = {
        ...valid,
        text: { ...valid.text },
        checkboxes: { ...valid.checkboxes, [field]: !(valid.checkboxes[field] === true) },
      };
      let caught: unknown;
      try {
        reconcileForm1040XFields(report, mutated);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      if (caught instanceof ExportReconciliationError) {
        expect(caught.issues.some((issue) => issue.field === field)).toBe(true);
      }
    }
  });

  it.skipIf(!existsSync(path))(
    "renders and reconciles Form 1040-X drafts with dynamic taxYear and Line 23 applied year across 2022-2026",
    async () => {
      const template = readFileSync(path);
      const makeDraft = (taxYear: TaxYear) => {
        const original = AuditInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          form1099Ints: [{ id: "a", payer: "Bank", box1InterestCents: 110000 }],
        });
        const corrected = AuditInputSchema.parse({ ...original, form1099Ints: [{ id: "a", payer: "Bank", box1InterestCents: 105000 }] });
        return calculateAmendment(
          corrected,
          { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
          calculateReturn,
        );
      };

      for (const taxYear of TAX_YEARS) {
        const report = makeDraft(taxYear);
        const rendered = await fill1040XDocument(template, report);
        expect(rendered.readback.text[FORM_1040X_FIELDS.taxYear]).toBe(String(taxYear));
        const draftBytes = await fill1040XDraft(template, report);
        const form = (await PDFDocument.load(draftBytes)).getForm();
        expect(form.getTextField(FORM_1040X_FIELDS.taxYear).getText()).toBe(String(taxYear));

        const withApplied = {
          ...report,
          settlement: { ...report.settlement, "16": 25000, "17": 25000, "19": 25000, "21": 25000, "22": 0, "23": 25000 },
        };
        const appliedRendered = await fill1040XDocument(template, withApplied);
        expect(appliedRendered.readback.text[FORM_1040X_FIELDS.line23AppliedTaxYear]).toBe(String(taxYear + 1));
      }
    },
    30_000,
  );

  it("preserves printed settlement arithmetic for fractional-cent inputs in wholeDollar and cents modes and catches $1 drift", () => {
    const parsePrinted = (text: string | undefined) => {
      if (!text) return 0n;
      const sign = text.trim().startsWith("(") || text.trim().startsWith("-") ? -1n : 1n;
      const [whole = "0", fraction = ""] = text.replace(/[()$,\s-]/g, "").split(".");
      return sign * (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0") || "0"));
    };
    const expectedWholeDollar = (cents: number) => BigInt((cents / 100).toFixed(0)) * 100n;
    const arb = fc.integer({ min: 0, max: 500_000 });
    for (const roundingMode of ["wholeDollar", "cents"] as const) {
      const round = (cents: number) => (roundingMode === "wholeDollar" ? expectedWholeDollar(cents) : BigInt(cents));
      fc.assert(
        fc.property(arb, arb, arb, arb, (withheldCents, estCents, paidCents, overpaymentCents) => {
          const original = AuditInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode,
            state: "none",
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 4_500_040, box2FedWithheldCents: 100_000 }],
          });
          const corrected = AuditInputSchema.parse({
            ...original,
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 4_800_060, box2FedWithheldCents: withheldCents }],
            fedEstimatedPaymentsCents: estCents,
          });
          const args = { original, previouslyAdjusted: false, paidCents, overpaymentCents, reason: "payments", confirmed: true };
          const report = calculateAmendment(corrected, args, calculateReturn);
          const mapped = mapForm1040XFields(report);
          expect(() => reconcileForm1040XFields(report, mapped)).not.toThrow();
          const lineC = (k: string) => parsePrinted(mapped.text[FORM_1040X_LINE_FIELDS[k]?.[2] ?? ""]);
          const setL = (k: string) => parsePrinted(mapped.text[FORM_1040X_SETTLEMENT_FIELDS[k] ?? ""]);
          const correctedRow = new Map(report.rows.map((row) => [row.line, row.correctedCents]));
          const expected: Record<string, bigint> = { "16": round(paidCents), "18": round(overpaymentCents), "23": 0n };
          for (const k of ["11", "12", "13", "14", "15"]) {
            const cents = correctedRow.get(k);
            if (cents === undefined) throw new Error(`Missing corrected line ${k}.`);
            expected[k] = round(cents);
            expect(lineC(k)).toBe(expected[k]);
          }
          expected["17"] = ["12", "13", "14", "15", "16"].reduce((sum, k) => sum + (expected[k] ?? 0n), 0n);
          expected["19"] = (expected["17"] ?? 0n) - (expected["18"] ?? 0n);
          const net = (expected["19"] ?? 0n) - (expected["11"] ?? 0n);
          expected["20"] = net < 0n ? -net : 0n;
          expected["21"] = net > 0n ? net : 0n;
          expected["22"] = expected["21"] ?? 0n;
          for (let n = 16; n <= 23; n++) {
            expect(setL(String(n))).toBe(expected[String(n)]);
            expect(BigInt(report.settlement[String(n)] ?? 0)).toBe(expected[String(n)]);
          }
          if (expected["19"] === expected["11"]) {
            expect(mapped.text[FORM_1040X_SETTLEMENT_FIELDS["20"] ?? ""]).toBeUndefined();
            expect(mapped.text[FORM_1040X_SETTLEMENT_FIELDS["21"] ?? ""]).toBeUndefined();
            expect(mapped.text[FORM_1040X_SETTLEMENT_FIELDS["22"] ?? ""]).toBeUndefined();
          }
        }),
        { numRuns: 30 },
      );
    }

    const orig = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 3_000_000, box2FedWithheldCents: 100_000 }],
    });
    const base = { original: orig, previouslyAdjusted: false, reason: "payments", confirmed: true } as const;
    const report = calculateAmendment(orig, { ...base, paidCents: 10_040, overpaymentCents: 5_060 }, calculateReturn);
    expect(report.settlement).toMatchObject({ "16": 10_000, "17": 110_000, "18": 5_100, "19": 104_900 });
    for (const paidCents of [50, 150, 250, 450, 550]) {
      const expected = Number(expectedWholeDollar(paidCents));
      const tie = calculateAmendment(orig, { ...base, paidCents, overpaymentCents: paidCents }, calculateReturn);
      expect(tie.settlement["16"]).toBe(expected);
      expect(tie.settlement["18"]).toBe(expected);
    }
    const driftedReport = { ...report, settlement: { ...report.settlement, "19": 105_000 } };
    let caught: unknown;
    try {
      reconcileForm1040XFields(driftedReport, mapForm1040XFields(driftedReport));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExportReconciliationError);
    if (caught instanceof ExportReconciliationError) {
      expect(caught.issues.some((issue) => issue.code === "settlement_invariant")).toBe(true);
    }
  });

  it("emits Schedule J on Line 6, IRC 1341 on Line 15 Other, and Line 30 child residency without eicDetails", () => {
    const baseFarm = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Coop", box1WagesCents: 2_000_000, box2FedWithheldCents: 300_000 }],
      scheduleF: { raisedProductsSalesCents: 22_000_000, otherFarmExpensesCents: 4_000_000 },
    });
    const withScheduleJ = AuditInputSchema.parse({
      ...baseFarm,
      scheduleJ: {
        electedFarmIncomeCents: 12_000_000,
        baseYear1TaxableIncomeCents: 1_000_000,
        baseYear1TaxCents: 100_000,
        baseYear2TaxableIncomeCents: 1_200_000,
        baseYear2TaxCents: 122_000,
        baseYear3TaxableIncomeCents: 1_500_000,
        baseYear3TaxCents: 156_800,
      },
    });
    const schedJReport = calculateAmendment(
      withScheduleJ,
      { original: baseFarm, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "other", confirmed: true },
      calculateReturn,
    );
    expect(schedJReport.taxMethod).toContain("Schedule J");
    expect(mapForm1040XFields(schedJReport).text[FORM_1040X_FIELDS.line6TaxMethod]).toContain("Schedule J");

    const origCredits = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
    });
    const withIrc1341 = AuditInputSchema.parse({
      ...origCredits,
      irc1341Repayment: { repaidAmountCents: 2_000_000, priorYearTaxReductionCents: 700_000 },
    });
    const ircOnlyReport = calculateAmendment(
      withIrc1341,
      { original: origCredits, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
      calculateReturn,
    );
    expect(ircOnlyReport.refundableCredits.other).toBe("IRC 1341");
    const ircOnlyMapped = mapForm1040XFields(ircOnlyReport);
    expect(ircOnlyMapped.checkboxes[FORM_1040X_FIELDS.line15OtherCheckbox]).toBe(true);
    expect(ircOnlyMapped.text[FORM_1040X_FIELDS.line15OtherSpecify]).toBe("IRC 1341");

    const withBoth = AuditInputSchema.parse({
      ...withIrc1341,
      adoptionCredit: {
        children: [{ id: "adopt-1", qualifiedExpensesCents: 1_000_000, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
      },
    });
    const bothReport = calculateAmendment(
      withBoth,
      { original: origCredits, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
      calculateReturn,
    );
    expect(bothReport.refundableCredits.other).toBe("Form 8839, IRC 1341");
    expect(mapForm1040XFields(bothReport).text[FORM_1040X_FIELDS.line15OtherSpecify]).toBe("Form 8839, IRC 1341");

    const { irc1341CreditCents: _omitted, ...legacySnapshot } = freezeValues(calculateReturn(origCredits));
    expect(FiledValuesSchema.parse(legacySnapshot).irc1341CreditCents).toBe(0);

    const withChildNoEic = AuditInputSchema.parse({
      ...origCredits,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const childReport = calculateAmendment(
      withChildNoEic,
      { original: origCredits, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "credits", confirmed: true },
      calculateReturn,
    );
    expect(childReport.dependents.children.correctedCount).toBe(1);
    expect(childReport.dependents.line30?.[0]?.livedWithYouMoreThanHalfYear).toBe(true);
    expect(childReport.dependents.line30?.[0]?.livedInUsMoreThanHalfYear).toBe(false);
    const childMapped = mapForm1040XFields(childReport);
    const slot1 = FORM_1040X_LINE30_CHECKBOXES[0];
    if (!slot1) throw new Error("Expected first Line 30 slot.");
    expect(childMapped.checkboxes[slot1.livedWithYouMoreThanHalfYear]).toBe(true);
    expect(childMapped.checkboxes[slot1.livedInUsMoreThanHalfYear]).toBe(false);
    expect(() => reconcileForm1040XFields(childReport, childMapped)).not.toThrow();
  });
});
