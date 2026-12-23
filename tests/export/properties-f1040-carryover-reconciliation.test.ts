import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import {
  ExportReconciliationError,
  reconcileOfficialPdfFields,
  reconcileTransferSheet,
} from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  form1040Line16Box3,
  form1040Line32OtherPaymentsCents,
  form1040LineLabels,
  scheduleOneAdditionalIncomeCents,
  scheduleThreePaymentsCents,
} from "../../src/tax/index.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { mirrorGroups, mirrorRowKey } from "../../src/ui/shared/form-preview-model.js";

function parsePrintedCents(text: string | undefined): number {
  if (!text) return 0;
  const trimmed = text.trim();
  const neg = trimmed.startsWith("(") && trimmed.endsWith(")");
  const num = Number((neg ? trimmed.slice(1, -1) : trimmed).replace(/[$,\s]/g, ""));
  const cents = Math.round(num * 100);
  return neg ? -cents : cents;
}

function evalDraft(draft: Partial<TaxReturnInputDraft>, roundingMode: RoundingMode = "cents") {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode, state: "none", ...draft });
  return { input, result: calculateReturn(input) };
}

describe("Form 1040 carryover unification and reconciliation", () => {
  it("exports Schedule F net profit on Form 1040 Line 8, Line 9, Schedule 1 Line 10, and transfer sheet", () => {
    for (const mode of ["cents", "wholeDollar"] as const) {
      const { input, result } = evalDraft(
        {
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
          scheduleF: { raisedProductsSalesCents: 25_000_00, otherFarmExpensesCents: 5_000_00 },
        },
        mode,
      );
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleF?.line34NetFarmProfitCents).toBe(20_000_00);
      expect(scheduleOneAdditionalIncomeCents(result.federal)).toBe(20_000_00);

      const f1040 = mapForm1040Fields(input, result);
      const s1 = mapSchedule1Fields(input, result);
      const sheet = buildFilingTransferSheet(result);
      const expected20k = mode === "cents" ? "20,000.00" : "20,000";
      const expected120k = mode === "cents" ? "120,000.00" : "120,000";

      expect(f1040.text[FORM_1040_FIELDS.line8OtherIncome]).toBe(expected20k);
      expect(s1.text[SCHEDULE_1_FIELDS.line6FarmIncome]).toBe(expected20k);
      expect(s1.text[SCHEDULE_1_FIELDS.line10AdditionalIncome]).toBe(expected20k);
      expect(f1040.text[FORM_1040_FIELDS.line9TotalIncome]).toBe(expected120k);
      expect(sheet.find((row) => row.form === "Form 1040" && row.line === "Sch 1 L6")?.amountCents).toBe(20_000_00);

      const groups = mirrorGroups(result, input, sheet);
      const allKeys = groups.flatMap((g) => g.entries.map(mirrorRowKey));
      expect(new Set(allKeys).size).toBe(allKeys.length);
      expect(groups.find((g) => g.form === "Form 1040")?.entries.find((r) => r.line === "8")?.amountCents).toBe(20_000_00);
      expect(groups.find((g) => g.form === "Schedule 1")?.entries.find((r) => r.line === "6")?.amountCents).toBe(20_000_00);
      expect(groups.find((g) => g.form === "Schedule 1")?.entries.find((r) => r.line === "10")?.amountCents).toBe(20_000_00);
      expect(groups.find((g) => g.form === "Schedule F")?.entries.find((r) => r.line === "34")?.amountCents).toBe(20_000_00);

      expect(() =>
        reconcileOfficialPdfFields(input, result, { form1040: f1040, transferSheet: sheet, supportingForms: { f1040s1: s1 } }),
      ).not.toThrow();
    }
  });

  it("exports IRC 1341 credit on Form 1040 Lines 31/32/33, Schedule 3 Lines 13b/14/15, and transfer sheet", () => {
    for (const mode of ["cents", "wholeDollar"] as const) {
      const { input, result } = evalDraft(
        {
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 35_000_00 }],
          irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 7_000_00 },
        },
        mode,
      );
      expect(result.invariants).toEqual([]);
      expect(result.federal.irc1341?.schedule3Line13zCreditCents).toBe(7_000_00);
      expect(scheduleThreePaymentsCents(result.federal)).toBe(7_000_00);
      expect(form1040Line32OtherPaymentsCents(result.federal)).toBe(7_000_00);

      const f1040 = mapForm1040Fields(input, result);
      const s3 = mapSchedule3Fields(input, result);
      const sheet = buildFilingTransferSheet(result);
      const expected7k = mode === "cents" ? "7,000.00" : "7,000";
      const expected42k = mode === "cents" ? "42,000.00" : "42,000";

      expect(f1040.text[FORM_1040_FIELDS.line31Schedule3Payments]).toBe(expected7k);
      expect(f1040.text[FORM_1040_FIELDS.line32OtherPayments]).toBe(expected7k);
      expect(f1040.text[FORM_1040_FIELDS.line33TotalPayments]).toBe(expected42k);
      expect(s3.text[SCHEDULE_3_FIELDS.line13bSection1341Credit]).toBe(expected7k);
      expect(s3.text[SCHEDULE_3_FIELDS.line14TotalOtherPayments]).toBe(expected7k);
      expect(s3.text[SCHEDULE_3_FIELDS.line15OtherPayments]).toBe(expected7k);
      expect(sheet.find((row) => row.form === "Form 1040" && row.line === "Sch 3 L13b")?.amountCents).toBe(7_000_00);
      expect(sheet.find((row) => row.form === "Form 1040" && row.line === "31")?.amountCents).toBe(7_000_00);
      expect(sheet.find((row) => row.form === "Form 1040" && row.line === "32")?.amountCents).toBe(7_000_00);

      const groups = mirrorGroups(result, input, sheet);
      const allKeys = groups.flatMap((g) => g.entries.map(mirrorRowKey));
      expect(new Set(allKeys).size).toBe(allKeys.length);
      expect(groups.find((g) => g.form === "Schedule 3")?.entries.find((r) => r.line === "13b")?.amountCents).toBe(7_000_00);
      expect(groups.find((g) => g.form === "Schedule 3")?.entries.find((r) => r.line === "15")?.amountCents).toBe(7_000_00);

      expect(() =>
        reconcileOfficialPdfFields(input, result, { form1040: f1040, transferSheet: sheet, supportingForms: { f1040s3: s3 } }),
      ).not.toThrow();
    }
  });

  it("reconciles IRC 1341 combined with excess Social Security or net Premium Tax Credit", () => {
    const excessSs = evalDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 18_000_00,
          box3SsWagesCents: 100_000_00,
          socialSecurityTaxWithheldCents: 6_200_00,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "Beta",
          box1WagesCents: 95_000_00,
          box2FedWithheldCents: 17_000_00,
          box3SsWagesCents: 95_000_00,
          socialSecurityTaxWithheldCents: 5_890_00,
        },
      ],
      irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 7_000_00 },
    });
    expect(excessSs.result.federal.excessSocialSecurityCreditCents).toBeGreaterThan(0);
    expect(excessSs.result.federal.irc1341?.schedule3Line13zCreditCents).toBe(7_000_00);
    const excessExpected = excessSs.result.federal.excessSocialSecurityCreditCents + 7_000_00;
    expect(scheduleThreePaymentsCents(excessSs.result.federal)).toBe(excessExpected);
    const excess1040 = mapForm1040Fields(excessSs.input, excessSs.result);
    const excessS3 = mapSchedule3Fields(excessSs.input, excessSs.result);
    expect(parsePrintedCents(excess1040.text[FORM_1040_FIELDS.line31Schedule3Payments])).toBe(excessExpected);
    expect(parsePrintedCents(excessS3.text[SCHEDULE_3_FIELDS.line15OtherPayments])).toBe(excessExpected);
    expect(() =>
      reconcileOfficialPdfFields(excessSs.input, excessSs.result, {
        form1040: excess1040,
        transferSheet: buildFilingTransferSheet(excessSs.result),
        supportingForms: { f1040s3: excessS3 },
      }),
    ).not.toThrow();

    const netPtc = evalDraft({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 35_000_00, box2FedWithheldCents: 4_000_00 }],
      form8962: {
        familySize: 1,
        region: "contiguous",
        months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 500_00, slcspCents: 500_00, aptcCents: 200_00 })),
      },
      irc1341Repayment: { repaidAmountCents: 5_000_00, priorYearTaxReductionCents: 2_000_00 },
    });
    expect(netPtc.result.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
    expect(netPtc.result.federal.irc1341?.schedule3Line13zCreditCents).toBe(2_000_00);
    const ptcExpected = netPtc.result.federal.netPremiumTaxCreditCents + 2_000_00;
    const ptc1040 = mapForm1040Fields(netPtc.input, netPtc.result);
    const ptcS3 = mapSchedule3Fields(netPtc.input, netPtc.result);
    expect(parsePrintedCents(ptc1040.text[FORM_1040_FIELDS.line31Schedule3Payments])).toBe(ptcExpected);
    expect(parsePrintedCents(ptcS3.text[SCHEDULE_3_FIELDS.line15OtherPayments])).toBe(ptcExpected);
    expect(() =>
      reconcileOfficialPdfFields(netPtc.input, netPtc.result, {
        form1040: ptc1040,
        transferSheet: buildFilingTransferSheet(netPtc.result),
        supportingForms: { f1040s3: ptcS3 },
      }),
    ).not.toThrow();
  });

  it("populates Form 1040 Line 16 Box 3 for Schedule J alone and when combined with Form 8615", () => {
    const schJ = evalDraft({
      scheduleF: { raisedProductsSalesCents: 220_000_00, otherFarmExpensesCents: 40_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 10_000_00,
        baseYear1TaxCents: 1_000_00,
        baseYear2TaxableIncomeCents: 12_000_00,
        baseYear2TaxCents: 1_220_00,
        baseYear3TaxableIncomeCents: 15_000_00,
        baseYear3TaxCents: 1_568_00,
      },
    });
    expect(schJ.result.federal.scheduleJ?.applied).toBe(true);
    expect(form1040Line16Box3(schJ.result.federal)).toEqual({ checked: true, formLabel: "Schedule J" });
    const schJ1040 = mapForm1040Fields(schJ.input, schJ.result);
    expect(schJ1040.checkboxes[FORM_1040_FIELDS.line16Form8615]).toBe(true);
    expect(schJ1040.text[FORM_1040_FIELDS.line16OtherFormNumber]).toBe("Schedule J");
    expect(() => reconcileOfficialPdfFields(schJ.input, schJ.result, { form1040: schJ1040 })).not.toThrow();

    const both = evalDraft({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 20_000_00 }],
      form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: 100_000_00 },
      scheduleF: { raisedProductsSalesCents: 220_000_00, otherFarmExpensesCents: 40_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 10_000_00,
        baseYear1TaxCents: 1_000_00,
        baseYear2TaxableIncomeCents: 12_000_00,
        baseYear2TaxCents: 1_220_00,
        baseYear3TaxableIncomeCents: 15_000_00,
        baseYear3TaxCents: 1_568_00,
      },
    });
    expect(both.result.federal.form8615?.applies).toBe(true);
    expect(both.result.federal.scheduleJ?.applied).toBe(true);
    expect(form1040Line16Box3(both.result.federal)).toEqual({ checked: true, formLabel: "8615, Schedule J" });
    const both1040 = mapForm1040Fields(both.input, both.result);
    expect(both1040.checkboxes[FORM_1040_FIELDS.line16Form8615]).toBe(true);
    expect(both1040.text[FORM_1040_FIELDS.line16OtherFormNumber]).toBe("8615, Schedule J");
    expect(() => reconcileOfficialPdfFields(both.input, both.result, { form1040: both1040 })).not.toThrow();
  });

  it("throws ExportReconciliationError when Form 1040 Line 8, Line 16 Box 3, Line 31, Line 32, or Schedule 3 13b/14/15 is corrupted", () => {
    const combined = evalDraft({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 35_000_00 }],
      scheduleF: { raisedProductsSalesCents: 220_000_00, otherFarmExpensesCents: 40_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 10_000_00,
        baseYear1TaxCents: 1_000_00,
        baseYear2TaxableIncomeCents: 12_000_00,
        baseYear2TaxCents: 1_220_00,
        baseYear3TaxableIncomeCents: 15_000_00,
        baseYear3TaxCents: 1_568_00,
      },
      irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 7_000_00 },
    });
    const base1040 = mapForm1040Fields(combined.input, combined.result);
    const baseS1 = mapSchedule1Fields(combined.input, combined.result);
    const baseS3 = mapSchedule3Fields(combined.input, combined.result);
    expect(() =>
      reconcileOfficialPdfFields(combined.input, combined.result, {
        form1040: base1040,
        supportingForms: { f1040s1: baseS1, f1040s3: baseS3 },
      }),
    ).not.toThrow();

    for (const field of [
      FORM_1040_FIELDS.line8OtherIncome,
      FORM_1040_FIELDS.line31Schedule3Payments,
      FORM_1040_FIELDS.line32OtherPayments,
    ] as const) {
      const bad1040 = { ...base1040, text: { ...base1040.text, [field]: "1.00" } };
      let caught: unknown;
      try {
        reconcileOfficialPdfFields(combined.input, combined.result, { form1040: bad1040 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      const issues = caught instanceof ExportReconciliationError ? caught.issues : [];
      expect(issues.some((issue) => issue.code === "line_mismatch" && issue.field === field)).toBe(true);
    }

    const uncheckedBox3 = { ...base1040, checkboxes: { ...base1040.checkboxes, [FORM_1040_FIELDS.line16Form8615]: false } };
    expect(() => reconcileOfficialPdfFields(combined.input, combined.result, { form1040: uncheckedBox3 })).toThrow(
      ExportReconciliationError,
    );

    const wrongLabelBox3 = { ...base1040, text: { ...base1040.text, [FORM_1040_FIELDS.line16OtherFormNumber]: "8615" } };
    expect(() => reconcileOfficialPdfFields(combined.input, combined.result, { form1040: wrongLabelBox3 })).toThrow(
      ExportReconciliationError,
    );

    for (const field of [SCHEDULE_1_FIELDS.line6FarmIncome, SCHEDULE_1_FIELDS.line10AdditionalIncome] as const) {
      const badS1 = { ...baseS1, text: { ...baseS1.text, [field]: "1.00" } };
      expect(() => reconcileOfficialPdfFields(combined.input, combined.result, { supportingForms: { f1040s1: badS1 } })).toThrow(
        ExportReconciliationError,
      );
    }

    for (const field of [
      SCHEDULE_3_FIELDS.line13bSection1341Credit,
      SCHEDULE_3_FIELDS.line14TotalOtherPayments,
      SCHEDULE_3_FIELDS.line15OtherPayments,
    ] as const) {
      const badS3 = { ...baseS3, text: { ...baseS3.text, [field]: "1.00" } };
      expect(() => reconcileOfficialPdfFields(combined.input, combined.result, { supportingForms: { f1040s3: badS3 } })).toThrow(
        ExportReconciliationError,
      );
    }
  });

  it("maintains Form 1040 carryover arithmetic across randomized Schedule F and IRC 1341 returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 40_000, max: 140_000 }),
        fc.integer({ min: 5_000, max: 60_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 4_000, max: 15_000 }),
        (mode, wagesDollars, farmSalesDollars, farmExpensesDollars, irc1341CreditDollars) => {
          const wagesCents = wagesDollars * 100;
          const withheldCents = 25_000_00;
          const farmSalesCents = farmSalesDollars * 100;
          const farmExpensesCents = farmExpensesDollars * 100;
          const farmProfitCents = farmSalesCents - farmExpensesCents;
          const creditCents = irc1341CreditDollars * 100;

          const { input, result } = evalDraft(
            {
              w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
              scheduleF: { raisedProductsSalesCents: farmSalesCents, otherFarmExpensesCents: farmExpensesCents },
              irc1341Repayment: { repaidAmountCents: creditCents, priorYearTaxReductionCents: creditCents },
            },
            mode,
          );
          expect(result.invariants).toEqual([]);
          const f1040 = mapForm1040Fields(input, result);
          const s1 = mapSchedule1Fields(input, result);
          const s3 = mapSchedule3Fields(input, result);
          const sheet = buildFilingTransferSheet(result);

          expect(parsePrintedCents(f1040.text[FORM_1040_FIELDS.line8OtherIncome])).toBe(farmProfitCents);
          expect(parsePrintedCents(s1.text[SCHEDULE_1_FIELDS.line10AdditionalIncome])).toBe(farmProfitCents);
          expect(parsePrintedCents(f1040.text[FORM_1040_FIELDS.line9TotalIncome])).toBe(wagesCents + farmProfitCents);
          expect(parsePrintedCents(f1040.text[FORM_1040_FIELDS.line31Schedule3Payments])).toBe(creditCents);
          expect(parsePrintedCents(s3.text[SCHEDULE_3_FIELDS.line15OtherPayments])).toBe(creditCents);
          expect(parsePrintedCents(f1040.text[FORM_1040_FIELDS.line32OtherPayments])).toBe(creditCents);
          expect(parsePrintedCents(f1040.text[FORM_1040_FIELDS.line33TotalPayments])).toBe(withheldCents + creditCents);

          expect(() =>
            reconcileOfficialPdfFields(input, result, {
              form1040: f1040,
              transferSheet: sheet,
              supportingForms: { f1040s1: s1, f1040s3: s3 },
            }),
          ).not.toThrow();
        },
      ),
      { numRuns: 30 },
    );
  });

  it("reconciles Transfer Sheet Sch 1 L6, Sch 3 L13b, Lines 31/32, and year-specific QBI and AMT labels for 2023 through 2025", () => {
    for (const taxYear of [2023, 2024, 2025] as const) {
      const labels = form1040LineLabels(taxYear);
      const { input, result } = evalDraft({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 20_000_00 }],
        scheduleF: { raisedProductsSalesCents: 25_000_00, otherFarmExpensesCents: 5_000_00 },
        isoBargainElementCents: 250_000_00,
        irc1341Repayment: { repaidAmountCents: 10_000_00, priorYearTaxReductionCents: 3_500_00 },
      });
      expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
      expect(result.federal.amtCents).toBeGreaterThan(0);
      expect(result.federal.irc1341?.schedule3Line13zCreditCents).toBe(3_500_00);

      const sheet = buildFilingTransferSheet(result);
      const qbiLine = taxYear >= 2025 ? "13a" : "13";
      const amtLine = taxYear >= 2024 ? "11 (Sch 2 L2)" : "11 (Sch 2 L1)";
      expect(labels.qbi).toBe(qbiLine);
      expect(labels.schedule2Amt).toBe(taxYear >= 2024 ? "2" : "1");
      expect(sheet.find((r) => r.form === "Form 1040" && r.line === "Sch 1 L6")?.amountCents).toBe(20_000_00);
      expect(sheet.find((r) => r.form === "Form 1040" && r.line === "Sch 3 L13b")?.amountCents).toBe(3_500_00);
      expect(sheet.find((r) => r.form === "Form 1040" && r.line === "31")?.amountCents).toBe(3_500_00);
      expect(sheet.find((r) => r.form === "Form 1040" && r.line === "32")?.amountCents).toBe(3_500_00);
      expect(sheet.find((r) => r.form === "Form 1040" && r.line === qbiLine)?.amountCents).toBe(result.federal.qbiDeductionCents);
      expect(sheet.find((r) => r.form === "Form 6251" && r.line === amtLine)?.amountCents).toBe(result.federal.amtCents);
      expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();

      for (const [form, line] of [
        ["Form 1040", "Sch 1 L6"],
        ["Form 1040", "Sch 3 L13b"],
        ["Form 1040", "31"],
        ["Form 1040", "32"],
        ["Form 1040", qbiLine],
        ["Form 6251", amtLine],
      ] as const) {
        const corrupted = sheet.map((row) =>
          row.form === form && row.line === line ? { ...row, amountCents: row.amountCents + 100 } : row,
        );
        expect(() => reconcileTransferSheet(result, corrupted)).toThrow(ExportReconciliationError);
      }

      const markup = renderToStaticMarkup(createElement(EFileGuide, { input, result }));
      const expectedCapGain = taxYear >= 2025 ? "Form 1040 line 7a" : "Form 1040 line 7";
      const matches = markup.match(new RegExp(`${expectedCapGain}(?![a-z])`, "g")) ?? [];
      expect(matches).toHaveLength(3);
      if (taxYear >= 2025) {
        expect(markup).not.toMatch(/Form 1040 line 7(?![a-z])/);
      } else {
        expect(markup).not.toContain("Form 1040 line 7a");
      }
    }
  });
});
