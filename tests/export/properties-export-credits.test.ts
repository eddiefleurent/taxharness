import { readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { FORM_8863_FIELDS, mapForm8863Fields } from "../../src/export/federal/f8863-fields.js";
import { FORM_8962_FIELDS, mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const template = (name: string) => readFileSync(`assets/forms/2025/${name}.pdf`);
const text = async (bytes: Uint8Array, field: string) =>
  (await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest })).getForm().getTextField(field).getText();

describe("credit PDF transfers", () => {
  test("fills real IRS templates and reconciles repayment and refundable credits", async () => {
    for (const aptcCents of [0, 200_000, 1_200_000]) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 3_000_000, box2FedWithheldCents: 100_000 }],
        form8863: { students: [{ id: "student", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 1_000_000, slcspCents: 900_000, aptcCents } },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      });
      const result = calculateReturn(input);
      const filled = await fillOfficialIrsForms(input, result, {
        f1040: template("f1040"),
        f1040s2: template("f1040s2"),
        f1040s3: template("f1040s3"),
        f1040sei: template("f1040sei"),
        f8863: template("f8863"),
        f8962: template("f8962"),
      });
      const fmt = (v: number) => formatIrsDollarString(v, "wholeDollar");
      const education = filled.forms.f8863!;
      const premium = filled.forms.f8962!;
      for (const [bytes, fields] of [
        [education, FORM_8863_FIELDS],
        [premium, FORM_8962_FIELDS],
      ] as const) {
        const pdf = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
        for (const name of Object.values(fields)) expect(pdf.getForm().getTextField(name).getName()).toBe(name);
      }
      expect(await text(education, FORM_8863_FIELDS.line8)).toBe(fmt(result.federal.educationRefundableCreditCents));
      expect(await text(education, FORM_8863_FIELDS.line19)).toBe(fmt(result.federal.educationNonrefundableCreditCents));
      expect(await text(premium, FORM_8962_FIELDS.line24)).toBe(fmt(result.federal.form8962!.totalPtcCents));
      expect(await text(premium, FORM_8962_FIELDS.line25)).toBe(fmt(aptcCents));
      if (result.federal.netPremiumTaxCreditCents > 0) {
        expect(await text(premium, FORM_8962_FIELDS.line26)).toBe(fmt(result.federal.netPremiumTaxCreditCents));
        expect(await text(filled.forms.f1040s3!, SCHEDULE_3_FIELDS.line9NetPremiumTaxCredit)).toBe(
          fmt(result.federal.netPremiumTaxCreditCents),
        );
      }
      if (result.federal.excessAptcRepaymentCents > 0) {
        expect(await text(premium, FORM_8962_FIELDS.line29)).toBe(fmt(result.federal.excessAptcRepaymentCents));
        expect(await text(filled.forms.f1040s2!, SCHEDULE_2_FIELDS.line1aExcessAptc)).toBe(fmt(result.federal.excessAptcRepaymentCents));
        expect(await text(filled.forms.f1040!, FORM_1040_FIELDS.line17Schedule2Part1)).toBe(
          fmt(result.federal.amtCents + result.federal.excessAptcRepaymentCents),
        );
      }
      expect(filled.attachedForms).toContain("f1040sei");
      const stepCodes = filled.manualSteps.map((step) => step.code);
      expect(stepCodes).toEqual(expect.arrayContaining(["FORM_8863_DETAILS", "SCHEDULE_EIC_CHILD_DETAILS"]));
      expect(stepCodes).not.toContain("FORM_8962_DETAILS");
    }
  }, 20_000);
});

test("maps income, education and premium rows to actual IRS fields", async () => {
  for (const region of ["alaska", "hawaii", "contiguous"] as const) {
    for (const monthly of [false, true]) {
      const period = { enrollmentPremiumsCents: 100_000, slcspCents: 90_000, aptcCents: 120_000 };
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
        form8962: {
          familySize: 1,
          region,
          dependentModifiedAgiCents: 100_000,
          mfsDomesticAbuseOrAbandonmentException: true,
          ...(monthly ? { months: Array.from({ length: 12 }, () => period) } : { annual: period }),
        },
        form8863: {
          underAge24KiddieTaxIneligible: true,
          students: [
            { id: "a", creditType: "aotc", qualifiedExpensesCents: 400_000 },
            { id: "b", creditType: "llc", qualifiedExpensesCents: 1_500_000 },
          ],
        },
      });
      const result = calculateReturn(input);
      const filled = await fillOfficialIrsForms(input, result, {
        f1040: template("f1040"),
        f8962: template("f8962"),
        f8863: template("f8863"),
      });
      const premium = (await PDFDocument.load(filled.forms.f8962!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const educationDoc = await PDFDocument.load(filled.forms.f8863!, { parseSpeed: ParseSpeeds.Fastest });
      expect(educationDoc.getPageCount()).toBe(3);
      const education = educationDoc.getForm();
      const fmt = (v: number) => formatIrsDollarString(v, "wholeDollar");
      const credit = result.federal.form8962!;
      expect(premium.getTextField(FORM_8962_FIELDS.line5).getText()).toBe("401");
      expect(premium.getTextField(FORM_8962_FIELDS.line2a).getText()).toBe(fmt(credit.householdIncomeCents - 100_000));
      expect(premium.getTextField(FORM_8962_FIELDS.line2b).getText()).toBe("1,000");
      expect(premium.getTextField(FORM_8962_FIELDS.line7).getText()).toBe((credit.applicableFigureBps! / 10000).toFixed(4));
      expect(premium.getTextField(FORM_8962_FIELDS.line8a).getText()).toBe(fmt(credit.annualContributionCents));
      expect(premium.getTextField(FORM_8962_FIELDS.line8b).getText()).toBe(fmt(credit.monthlyContributionCents));
      expect(premium.getCheckBox("topmostSubform[0].Page1[0].c1_1[0]").isChecked()).toBe(false);
      expect(premium.getCheckBox("topmostSubform[0].Page1[0].c1_4[1]").isChecked()).toBe(true);
      for (const [i, r] of ["alaska", "hawaii", "contiguous"].entries())
        expect(premium.getCheckBox(`topmostSubform[0].Page1[0].c1_2[${i}]`).isChecked()).toBe(region === r);
      expect(premium.getCheckBox(`topmostSubform[0].Page1[0].c1_5[${monthly ? 1 : 0}]`).isChecked()).toBe(true);
      for (let row = 0; row < (monthly ? 12 : 1); row++) {
        const table = monthly ? 2 : 1;
        const contribution = monthly ? credit.monthlyContributionCents : credit.annualContributionCents;
        const assistance = Math.max(0, period.slcspCents - contribution);
        const values = [
          period.enrollmentPremiumsCents,
          period.slcspCents,
          contribution,
          assistance,
          Math.min(period.enrollmentPremiumsCents, assistance),
          period.aptcCents,
        ];
        for (const [col, value] of values.entries())
          expect(
            premium
              .getTextField(
                `topmostSubform[0].Page1[0].Part2Table${table}[0].BodyRow${row + 1}[0].f1_${(monthly ? 19 + row * 6 : 13) + col}[0]`,
              )
              .getText(),
          ).toBe(fmt(value));
      }
      expect(education.getCheckBox("f8863.topmostSubform[0].Page1[0].c1_1[0]").isChecked()).toBe(true);
      expect(education.getTextField(`f8863.${FORM_8863_FIELDS.line10}`).getText()).toBe("15,000");
      for (const [field, value] of [
        [FORM_8863_FIELDS.line2, 9_000_000],
        [FORM_8863_FIELDS.line3, result.federal.agiCents],
        [FORM_8863_FIELDS.line4, 0],
        [FORM_8863_FIELDS.line5, 1_000_000],
        [FORM_8863_FIELDS.line13, 9_000_000],
        [FORM_8863_FIELDS.line14, result.federal.agiCents],
        [FORM_8863_FIELDS.line15, 0],
        [FORM_8863_FIELDS.line16, 1_000_000],
      ] as const)
        expect(education.getTextField(`f8863.${field}`).getText()).toBe(fmt(value));
      expect(education.getTextField(`f8863_student2.${FORM_8863_FIELDS.line31}`).getText()).toBe("15,000");
    }
  }
}, 15_000);

test("omits education forms when no eligible credit is calculated", async () => {
  for (const [filingStatus, students] of [
    ["mfs", [{ id: "a", creditType: "aotc", qualifiedExpensesCents: 400_000 }]],
    ["single", []],
  ] as const) {
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus, form8863: { students } });
    const filled = await fillOfficialIrsForms(input, calculateReturn(input), { f1040: template("f1040"), f8863: template("f8863") });
    expect(filled.attachedForms).not.toContain("f8863");
  }
});

test("writes the repayment limit when excess advance credit is capped", async () => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
    form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 100_000, slcspCents: 90_000, aptcCents: 500_000 } },
  });
  const result = calculateReturn(input);
  const filled = await fillOfficialIrsForms(input, result, { f1040: template("f1040"), f8962: template("f8962") });
  expect(result.federal.form8962!.repaymentCapCents).not.toBeNull();
  expect(await text(filled.forms.f8962!, FORM_8962_FIELDS.line28)).toBe(
    formatIrsDollarString(result.federal.form8962!.repaymentCapCents!, result.federal.roundingMode),
  );
});

it("maps education phaseout decimals and skips unused lifetime learning lines", () => {
  runProperty({
    name: "education phaseout and skip",
    runs: 80,
    baseSeed: 8863,
    generate: (rng) => ({ wages: rng.pick([7_000_000, 8_000_000, 8_123_000, 8_500_000, 9_000_000, 9_100_000]), llc: rng.bool() }),
    check: ({ wages, llc }) => {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        form8863: { students: [{ id: "s", creditType: llc ? "llc" : "aotc", qualifiedExpensesCents: 400_000 }] },
      });
      const fields = mapForm8863Fields(input, calculateReturn(input)).text;
      const expected = new Map([
        [7_000_000, ["1", "000"]],
        [8_000_000, ["1", "000"]],
        [8_123_000, ["0", "877"]],
        [8_500_000, ["0", "500"]],
        [9_000_000, ["0", "000"]],
        [9_100_000, ["0", "000"]],
      ]).get(wages)!;
      expect([fields[FORM_8863_FIELDS.line6Whole], fields[FORM_8863_FIELDS.line6Frac]]).toEqual(expected);
      for (const key of ["line11", "line12", "line13", "line14", "line15", "line16", "line17Whole", "line17Frac"] as const)
        expect(fields[FORM_8863_FIELDS[key]] !== undefined).toBe(llc);
      if (llc) expect([fields[FORM_8863_FIELDS.line17Whole], fields[FORM_8863_FIELDS.line17Frac]]).toEqual(expected);
    },
  });
});

it("checks premium policy and filing status boxes only when applicable", () => {
  runProperty({
    name: "premium credit checkbox eligibility",
    runs: 80,
    baseSeed: 8962,
    generate: (rng) => ({ status: rng.pick(["single", "mfj", "mfs", "hoh"] as const), exception: rng.bool(), monthly: rng.bool() }),
    check: ({ status, exception, monthly }) => {
      const period = { enrollmentPremiumsCents: 100_000, slcspCents: 90_000, aptcCents: 50_000 };
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: status,
        form8962: {
          familySize: 1,
          mfsDomesticAbuseOrAbandonmentException: exception,
          ...(monthly ? { months: Array.from({ length: 12 }, () => period) } : { annual: period }),
        },
      });
      const mapped = mapForm8962Fields(input, calculateReturn(input));
      const boxes = mapped.checkboxes;
      expect(boxes["topmostSubform[0].Page1[0].c1_1[0]"]).toBe(status === "mfs" && exception);
      expect(boxes["topmostSubform[0].Page1[0].c1_4[1]"]).toBe(true);
      expect(mapped.manualSteps.map((s) => s.code)).not.toContain("FORM_8962_DETAILS");
    },
  });
  for (const extra of [{ sharedPolicyAllocation: true }, { alternativeMarriageCalculation: true }] as const) {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 100_000, slcspCents: 90_000, aptcCents: 50_000 }, ...extra },
    });
    const mapped = mapForm8962Fields(input, calculateReturn(input));
    expect(mapped.checkboxes["topmostSubform[0].Page1[0].c1_4[0]"]).toBe(true);
    expect(mapped.manualSteps.map((s) => s.code)).toContain("FORM_8962_DETAILS");
  }
  const missingPeriod = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", form8962: { familySize: 1 } });
  expect(mapForm8962Fields(missingPeriod, calculateReturn(missingPeriod)).manualSteps.map((s) => s.code)).toContain("FORM_8962_DETAILS");
});
