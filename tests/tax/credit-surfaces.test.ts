import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS, scheduleTwoTriggered } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS, scheduleThreeTriggered } from "../../src/export/federal/f1040s3-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("credit transfer sheet", () => {
  it("shows education, earned income, and premium credit transfers", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "Example", box1WagesCents: 3_000_000, box2FedWithheldCents: 100_000 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      form8863: { students: [{ id: "student", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 300_000 } },
    };
    const result = calculateReturn(input);
    const lines = buildFilingTransferSheet(result);
    const amount = (form: string, line: string) => lines.find((row) => row.form === form && row.line === line)?.amountCents;
    expect(amount("Form 1040", "27a")).toBe(result.federal.earnedIncomeCreditCents);
    expect(amount("Form 1040", "29")).toBe(result.federal.educationRefundableCreditCents);
    expect(amount("Form 8863", "19 (Sch 3 L3)")).toBe(result.federal.educationNonrefundableCreditCents);
    expect(amount("Form 8962", "26 (Sch 3 L9)")).toBe(result.federal.netPremiumTaxCreditCents);
    expect(amount("Form 1040", "20")).toBe(
      result.federal.educationNonrefundableCreditCents +
        result.federal.foreignTaxCreditCents +
        result.federal.childAndDependentCareCreditCents +
        result.federal.priorYearAmtCreditUsedCents,
    );
    expect(amount("Form 1040", "33")).toBe(
      (amount("Form 1040", "25d") ?? 0) + (amount("Form 1040", "26") ?? 0) + (amount("Form 1040", "32") ?? 0),
    );
    const parsed = TaxReturnInputSchema.parse(input);
    const form = mapForm1040Fields(input, result).text;
    const schedule3 = mapSchedule3Fields(parsed, result).text;
    expect(schedule3[SCHEDULE_3_FIELDS.line3EducationCredit]).toBe(form[FORM_1040_FIELDS.line20Schedule3Credits]);
    expect(schedule3[SCHEDULE_3_FIELDS.line15OtherPayments]).toBe(form[FORM_1040_FIELDS.line31Schedule3Payments]);
    expect(scheduleThreeTriggered(parsed, result)).toBe(true);
  });
});

describe("premium tax credit repayment", () => {
  it("maps excess advance credit to Schedule 2", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 900_000 } },
    };
    const result = calculateReturn(input);
    const parsed = TaxReturnInputSchema.parse(input);
    expect(result.federal.excessAptcRepaymentCents).toBeGreaterThan(0);
    expect(scheduleTwoTriggered(parsed, result)).toBe(true);
    expect(mapSchedule2Fields(parsed, result).text[SCHEDULE_2_FIELDS.line3PartOneTotal]).toBe(
      mapForm1040Fields(input, result).text[FORM_1040_FIELDS.line17Schedule2Part1],
    );
  });
});
