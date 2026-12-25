import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS, scheduleTwoTriggered } from "../../src/export/federal/f1040s2-fields.js";
import { FORM_2210_FIELDS, form2210Triggered, mapForm2210Fields } from "../../src/export/federal/f2210-fields.js";
import { mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import { d } from "../../src/tax/core/params-years.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../src/tax/family-filing-readiness.js";
import { FORM_2210_QUARTERLY_RATE_BPS, form2210InstallmentDueDatesForYear } from "../../src/tax/form-2210.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { runProperty } from "../helpers/property-harness.js";

const parseDollarsToCents = (text: string | undefined): number => Math.round(Number((text ?? "").replace(/,/g, "")) * 100);

function base(
  taxYear: TaxReturnInputDraft["taxYear"],
  filingStatus: TaxReturnInputDraft["filingStatus"],
  wagesCents: number,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

const MONTH = { enrollmentPremiumsCents: d(600), slcspCents: d(500), aptcCents: d(400) };

describe("Form 8962 Part IV shared policy allocation", () => {
  it("allocates monthly premiums, SLCSP and APTC by exact bps before reconciliation", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(30_000)),
      form8962: {
        familySize: 1,
        months: Array.from({ length: 12 }, () => ({ ...MONTH })),
        sharedPolicyAllocations: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, taxpayerAllocationBps: 5_000 })),
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form8962?.sharedPolicyAllocationApplied).toBe(true);
    expect(result.federal.form8962?.totalEnrollmentPremiumsCents).toBe(d(3_600));
    expect(result.federal.form8962?.totalSlcspCents).toBe(d(3_000));
    expect(result.federal.form8962?.totalAptcCents).toBe(d(2_400));
    expect(result.federal.form8962?.totalPtcCents).toBe(d(2_340));
    expect(result.federal.form8962?.excessAptcRepaymentCents).toBe(d(60));
    expect(scopeFences(input, result).reasons.map((r) => r.code)).not.toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
  });

  it("keeps the draft blocker when Part IV is flagged without allocation percentages", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(30_000)),
      form8962: { familySize: 1, months: [{ ...MONTH }], sharedPolicyAllocation: true },
    };
    const result = calculateReturn(input);
    expect(scopeFences(input, result).reasons.map((r) => r.code)).toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
  });
});

describe("Form 8962 Part V alternative calculation for year of marriage", () => {
  it("gates Part V on standard excess APTC and caps effective PTC at total APTC", () => {
    const altYear = {
      marriageMonth: 7,
      taxpayerPreMarriageMagiCents: d(20_000),
      taxpayerPreMarriageFamilySize: 1,
      spousePreMarriageMagiCents: d(20_000),
      spousePreMarriageFamilySize: 1,
    };
    const noAptcInput: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(60_000)),
      form8962: {
        familySize: 2,
        months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: d(600), slcspCents: d(500), aptcCents: 0 })),
        alternativeMarriageYear: altYear,
      },
    };
    const noAptcResult = calculateReturn(noAptcInput);
    expect(noAptcResult.invariants).toEqual([]);
    expect(noAptcResult.federal.form8962?.alternativeMarriageYearPtcCents).toBe(d(4_170));
    expect(noAptcResult.federal.form8962?.alternativeMarriageYearUsed).toBe(false);
    expect(noAptcResult.federal.form8962?.totalPtcCents).toBe(d(2_340));
    expect(noAptcResult.federal.netPremiumTaxCreditCents).toBe(d(2_340));

    const excessAptcInput: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(60_000)),
      form8962: {
        familySize: 2,
        months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: d(600), slcspCents: d(500), aptcCents: d(300) })),
        alternativeMarriageYear: altYear,
      },
    };
    const excessAptcResult = calculateReturn(excessAptcInput);
    expect(excessAptcResult.invariants).toEqual([]);
    expect(excessAptcResult.federal.form8962?.alternativeMarriageYearPtcCents).toBe(d(4_170));
    expect(excessAptcResult.federal.form8962?.alternativeMarriageYearUsed).toBe(true);
    expect(excessAptcResult.federal.form8962?.totalPtcCents).toBe(d(3_600));
    expect(excessAptcResult.federal.netPremiumTaxCreditCents).toBe(0);
    expect(excessAptcResult.federal.form8962?.excessAptcCents).toBe(0);
    expect(excessAptcResult.federal.form8962?.excessAptcRepaymentCents).toBe(0);
    expect(scopeFences(excessAptcInput, excessAptcResult).reasons.map((r) => r.code)).not.toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
  });
});

describe("Form 2210 embedded IRS rates and due dates", () => {
  it("embeds official quarterly rates for 2022-2026", () => {
    expect(FORM_2210_QUARTERLY_RATE_BPS[2022]).toEqual([300, 400, 500, 600]);
    expect(FORM_2210_QUARTERLY_RATE_BPS[2023]).toEqual([700, 700, 700, 800]);
    expect(FORM_2210_QUARTERLY_RATE_BPS[2024]).toEqual([800, 800, 800, 800]);
    expect(FORM_2210_QUARTERLY_RATE_BPS[2025]).toEqual([700, 700, 700, 700]);
    expect(FORM_2210_QUARTERLY_RATE_BPS[2026]).toEqual([700, 600, 700, 700]);
    expect(FORM_2210_QUARTERLY_RATE_BPS[2027]?.[0]).toBe(800);
  });

  it("shifts weekend and Emancipation Day due dates to the next business day", () => {
    expect(form2210InstallmentDueDatesForYear(2024)).toEqual(["2024-04-15", "2024-06-17", "2024-09-16", "2025-01-15"]);
    expect(form2210InstallmentDueDatesForYear(2023)).toEqual(["2023-04-18", "2023-06-15", "2023-09-15", "2024-01-16"]);
    expect(form2210InstallmentDueDatesForYear(2022)).toEqual(["2022-04-18", "2022-06-15", "2022-09-15", "2023-01-17"]);
  });

  it("estimates the penalty with embedded rates and due dates when the caller omits them", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(120_000)),
      form2210: {
        priorYearTaxCents: d(10_000),
        priorYearAgiCents: 0,
        penaltyTiming: { estimatedPayments: [{ date: "2024-01-10", amountCents: d(100) }], asOfDate: "2025-04-15" },
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2210?.installments).toHaveLength(4);
    expect(result.federal.form2210?.estimatedPenaltyCents).toBeGreaterThan(0);
  });
});

describe("Form 2210 Schedule AI annualized income installments", () => {
  it("annualizes each period with the statutory factor and taxes it on the real rate schedule", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(40_000)),
      form2210: {
        priorYearTaxCents: d(100_000),
        priorYearAgiCents: 0,
        quarterlyAnnualizedIncomeCents: [d(10_000), d(20_000), d(20_000), d(40_000)],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2210?.scheduleAI?.annualizedIncomeCents).toEqual([d(40_000), d(48_000), d(30_000), d(40_000)]);
    expect(result.federal.form2210?.scheduleAI?.annualizedTaxCents).toEqual([d(2_816), d(3_776), d(1_616), d(2_816)]);
  });
});

describe("Schedule H household employment taxes", () => {
  it("computes SS, Medicare and net FUTA tax flowing into Schedule 2 other taxes", () => {
    const without: TaxReturnInputDraft = { ...base(2024, "mfj", d(50_000)) };
    const input: TaxReturnInputDraft = {
      ...without,
      scheduleH: {
        cashWagesCents: d(10_000),
        socialSecurityMedicareWithheldCents: d(765),
        federalIncomeTaxWithheldCents: d(100),
        employees: [{ cashWagesCents: d(10_000), futaWagesCents: d(10_000), maxQuarterlyWagesCents: d(10_000) }],
      },
    };
    const baseResult = calculateReturn(without);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleH?.socialSecurityTaxCents).toBe(d(1_240));
    expect(result.federal.scheduleH?.medicareTaxCents).toBe(d(290));
    expect(result.federal.scheduleH?.futaTaxableWagesCents).toBe(d(7_000));
    expect(result.federal.scheduleH?.futaTaxCents).toBe(d(42));
    expect(result.federal.scheduleH?.totalTaxCents).toBe(d(1_672));
    expect(result.federal.scheduleH?.federalIncomeTaxWithheldCents).toBe(d(100));
    expect(result.federal.otherTaxesCents).toBe(d(1_672));
    expect(result.federal.totalTaxCents).toBe(baseResult.federal.totalTaxCents + d(1_672));
    expect(result.federal.totalPaymentsCents).toBe(baseResult.federal.totalPaymentsCents);
  });

  it("exempts SS/Medicare below the annual household threshold and applies a reduced state FUTA credit", () => {
    const below: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(50_000)),
      scheduleH: {
        cashWagesCents: d(2_000),
        employees: [{ cashWagesCents: d(2_000), futaWagesCents: d(2_000), maxQuarterlyWagesCents: d(2_000) }],
      },
    };
    const belowResult = calculateReturn(below);
    expect(belowResult.federal.scheduleH?.socialSecurityMedicareExempt).toBe(true);
    expect(belowResult.federal.scheduleH?.socialSecurityTaxCents).toBe(0);
    expect(belowResult.federal.scheduleH?.futaTaxCents).toBe(d(12));

    const reduced: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(50_000)),
      scheduleH: {
        cashWagesCents: d(5_000),
        futaWagesCents: d(5_000),
        maxQuarterlyFutaWagesCents: d(5_000),
        stateUnemploymentCreditRateBps: 270,
      },
    };
    const reducedResult = calculateReturn(reduced);
    expect(reducedResult.federal.scheduleH?.futaNetRateBps).toBe(330);
    expect(reducedResult.federal.scheduleH?.futaTaxCents).toBe(d(165));
    expect(reducedResult.federal.scheduleH?.totalTaxCents).toBe(d(930));
  });
});

describe("Form 1099-Q 529/Coverdell distributions", () => {
  it("pro-rates taxable earnings and adds 10% tax on the non-exempt portion", () => {
    const without: TaxReturnInputDraft = { ...base(2024, "single", d(50_000)) };
    const input: TaxReturnInputDraft = {
      ...without,
      form1099Qs: [
        {
          box1GrossDistributionCents: d(20_000),
          box2EarningsCents: d(4_000),
          box3BasisCents: d(16_000),
          qualifiedEducationExpensesCents: d(10_000),
          educationCreditClaimedExpensesCents: d(2_000),
          penaltyExceptionAmountCents: d(400),
        },
      ],
    };
    const baseResult = calculateReturn(without);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form1099Q?.totalTaxableEarningsCents).toBe(d(2_400));
    expect(result.federal.form1099Q?.totalAdditionalTaxCents).toBe(d(200));
    expect(result.federal.otherIncomeCents).toBe(baseResult.federal.otherIncomeCents + d(2_400));
    expect(result.federal.otherTaxesCents).toBe(d(200));
  });

  it("caps the SECURE 2.0 529-to-Roth rollover at $7,000 per year and $35,000 lifetime", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(50_000)),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(10_000),
          box2EarningsCents: d(5_000),
          box3BasisCents: d(5_000),
          rothRolloverCents: d(10_000),
          priorRothRolloverCents: d(30_000),
        },
      ],
    };
    const result = calculateReturn(input);
    expect(result.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(5_000));
    expect(result.federal.form1099Q?.forms[0]?.excessRothRolloverCents).toBe(d(5_000));
    expect(result.federal.form1099Q?.totalTaxableEarningsCents).toBe(d(2_500));
    expect(result.warnings.map((w) => w.code)).toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");

    const preSecure: TaxReturnInputDraft = {
      ...base(2023, "single", d(50_000)),
      form1099Qs: [{ box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000), rothRolloverCents: d(5_000) }],
    };
    expect(calculateReturn(preSecure).federal.form1099Q?.totalTaxableEarningsCents).toBe(d(5_000));
  });

  it("property: taxable earnings stay within earnings and vanish when qualified expenses cover the distribution", () => {
    runProperty({
      name: "form-1099q-taxable-earnings-bounds",
      runs: 40,
      baseSeed: 0x1099_0001,
      generate: (rng) => ({ gross: rng.cents(1_000, 60_000), earnings: rng.cents(0, 20_000), qualified: rng.cents(0, 80_000) }),
      check: ({ gross, earnings, qualified }) => {
        const result = calculateReturn({
          ...base(2024, "single", d(30_000)),
          form1099Qs: [{ box1GrossDistributionCents: gross, box2EarningsCents: earnings, qualifiedEducationExpensesCents: qualified }],
        });
        const taxable = result.federal.form1099Q?.totalTaxableEarningsCents ?? -1;
        expect(result.invariants).toEqual([]);
        expect(taxable).toBeGreaterThanOrEqual(0);
        expect(taxable).toBeLessThanOrEqual(earnings);
        if (qualified >= gross) expect(taxable).toBe(0);
        expect(result.federal.otherTaxesCents).toBeLessThanOrEqual(Math.round(taxable / 10) + 1);
      },
    });
  });
});

describe("Schedule H per-employee threshold, FUTA caps and Schedule 2 Line 9 export", () => {
  it("applies the SS/Medicare threshold per employee when employees are listed", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(50_000)),
      scheduleH: {
        cashWagesCents: d(7_500),
        employees: [
          { cashWagesCents: d(2_500), futaWagesCents: d(2_500) },
          { cashWagesCents: d(5_000), futaWagesCents: d(5_000) },
        ],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleH?.socialSecurityTaxCents).toBe(d(620));
    expect(result.federal.scheduleH?.medicareTaxCents).toBe(d(145));
    expect(result.federal.scheduleH?.futaTaxableWagesCents).toBe(d(7_500));
    expect(result.federal.scheduleH?.totalTaxCents).toBe(d(810));
    const parsed = TaxReturnInputSchema.parse(input);
    expect(scheduleTwoTriggered(parsed, result)).toBe(true);
    expect(scheduleTwoPartTwoTaxCents(result.federal)).toBe(d(810));
    const s2 = mapSchedule2Fields(parsed, result);
    expect(s2.divergence).toBeUndefined();
    expect(parseDollarsToCents(s2.text[SCHEDULE_2_FIELDS.line9HouseholdEmploymentTaxes])).toBe(d(810));
    expect(parseDollarsToCents(s2.text[SCHEDULE_2_FIELDS.line21TotalOtherTaxes])).toBe(scheduleTwoPartTwoTaxCents(result.federal));
  });

  it("caps aggregate FUTA wages at $7,000 and infers the quarterly test when max quarterly wages are omitted", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(50_000)),
      scheduleH: { cashWagesCents: d(10_000), futaWagesCents: d(10_000) },
    };
    const result = calculateReturn(input);
    expect(result.federal.scheduleH?.futaTaxableWagesCents).toBe(d(7_000));
    expect(result.federal.scheduleH?.futaTaxCents).toBe(d(42));
  });

  it("property: evaluates Schedule H $1,000 quarterly FUTA test at the employer level with per-employee $7,000 caps", () => {
    const cap = d(7_000);
    const quarterThreshold = d(1_000);
    const runH = (scheduleH: TaxReturnInputDraft["scheduleH"]) => {
      const res = calculateReturn({ ...base(2024, "mfj", d(60_000)), scheduleH });
      expect(res.invariants).toEqual([]);
      return res.federal.scheduleH;
    };
    runProperty({
      name: "schedule-h-employer-level-futa-threshold",
      runs: 40,
      baseSeed: 0x5c80_0001,
      generate: (rng) => {
        const q1 = rng.cents(100, 999);
        const q2 = rng.cents(100, 999);
        const w1 = q1 + rng.cents(0, 9_000);
        const w2 = q2 + rng.cents(0, 2_000);
        const highW = rng.cents(4_000, 12_000);
        const highQ = rng.cents(1_000, 3_000);
        const lowW = rng.cents(200, 900);
        const lowQ = Math.min(lowW, rng.cents(100, 800));
        return { q1, q2, w1, w2, highW, highQ, lowW, lowQ };
      },
      check: ({ q1, q2, w1, w2, highW, highQ, lowW, lowQ }) => {
        const combinedH = runH({
          cashWagesCents: w1 + w2,
          employees: [
            { cashWagesCents: w1, maxQuarterlyWagesCents: q1 },
            { cashWagesCents: w2, maxQuarterlyWagesCents: q2 },
          ],
        });
        expect(combinedH?.futaTaxableWagesCents).toBe(q1 + q2 >= quarterThreshold ? Math.min(w1, cap) + Math.min(w2, cap) : 0);
        expect(combinedH?.futaQuarterlyExempt).toBe(q1 + q2 < quarterThreshold);

        const omittedQ = runH({ cashWagesCents: q1 + q2, employees: [{ cashWagesCents: q1 }, { cashWagesCents: q2 }] });
        expect(omittedQ?.futaTaxableWagesCents).toBe(q1 + q2 >= quarterThreshold ? q1 + q2 : 0);
        expect(omittedQ?.futaQuarterlyExempt).toBe(q1 + q2 < quarterThreshold);

        const crossH = runH({
          cashWagesCents: highW + lowW,
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        });
        expect(crossH?.futaTaxableWagesCents).toBe(Math.min(highW, cap) + Math.min(lowW, cap));
        expect(crossH?.futaQuarterlyExempt).toBe(false);

        const suppressed = runH({
          cashWagesCents: highW + lowW,
          futaApplies: false,
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ, futaApplies: true },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        });
        expect(suppressed?.futaTaxableWagesCents).toBe(0);
        expect(suppressed?.futaQuarterlyExempt).toBe(true);

        const forced = runH({
          cashWagesCents: lowW + d(300),
          futaApplies: true,
          employees: [
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(200), futaApplies: false },
            { cashWagesCents: d(300), maxQuarterlyWagesCents: d(200), futaApplies: false },
          ],
        });
        expect(forced?.futaTaxableWagesCents).toBe(Math.min(lowW, cap) + d(300));
        expect(forced?.futaQuarterlyExempt).toBe(false);

        const empFlag = runH({
          cashWagesCents: lowW + d(300),
          employees: [
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(200), futaApplies: true },
            { cashWagesCents: d(300), maxQuarterlyWagesCents: d(200) },
          ],
        });
        expect(empFlag?.futaTaxableWagesCents).toBe(Math.min(lowW, cap) + d(300));

        const overrideBelow = runH({
          cashWagesCents: highW + lowW,
          maxQuarterlyFutaWagesCents: d(999),
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        });
        expect(overrideBelow?.futaTaxableWagesCents).toBe(0);
        expect(overrideBelow?.futaQuarterlyExempt).toBe(true);

        const overrideAbove = runH({
          cashWagesCents: w1 + lowW,
          maxQuarterlyFutaWagesCents: quarterThreshold,
          employees: [
            { cashWagesCents: w1, maxQuarterlyWagesCents: d(400) },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(400) },
          ],
        });
        expect(overrideAbove?.futaTaxableWagesCents).toBe(Math.min(w1, cap) + Math.min(lowW, cap));
        expect(overrideAbove?.futaQuarterlyExempt).toBe(false);
      },
    });
  });
});

describe("Form 1099-Q MFS filtering, multi-form SECURE 2.0 cap and Schedule 1/2 export", () => {
  it("excludes spouse 1099-Qs on non-joint returns", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "mfs", d(50_000)),
      form1099Qs: [{ owner: "spouse", box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000) }],
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form1099Q).toBeUndefined();
  });

  it("aggregates the $7,000 annual Roth cap across all 529 forms including rothRolled529", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(50_000)),
      form1099Qs: [
        { box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000), rothRolloverCents: d(5_000) },
        { accountType: "rothRolled529", box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000), rothRolloverCents: d(5_000) },
      ],
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(5_000));
    expect(result.federal.form1099Q?.forms[1]?.eligibleRothRolloverCents).toBe(d(2_000));
    expect(result.federal.form1099Q?.forms[1]?.excessRothRolloverCents).toBe(d(3_000));
    expect(result.federal.form1099Q?.totalTaxableEarningsCents).toBe(d(6_500));
  });

  it("exports taxable earnings on Schedule 1 Line 8z as Form 1099-Q and additional tax on Schedule 2 Line 8", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(50_000)),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(20_000),
          box2EarningsCents: d(4_000),
          box3BasisCents: d(16_000),
          qualifiedEducationExpensesCents: d(10_000),
          educationCreditClaimedExpensesCents: d(2_000),
          penaltyExceptionAmountCents: d(400),
        },
      ],
    };
    const result = calculateReturn(input);
    const parsed = TaxReturnInputSchema.parse(input);
    const s1 = mapSchedule1Fields(parsed, result);
    expect(s1.text[SCHEDULE_1_FIELDS.line8zDescription]).toBe("Form 1099-Q");
    expect(parseDollarsToCents(s1.text[SCHEDULE_1_FIELDS.line8zOtherIncome])).toBe(d(2_400));
    const s2 = mapSchedule2Fields(parsed, result);
    expect(s2.divergence).toBeUndefined();
    expect(parseDollarsToCents(s2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax])).toBe(d(200));
    expect(scheduleTwoPartTwoTaxCents(result.federal)).toBe(d(200));
  });
});

describe("Form 8962 Part V gating, 2026 cliff and allocated PDF rows", () => {
  const altYear = {
    marriageMonth: 7,
    taxpayerPreMarriageMagiCents: d(20_000),
    taxpayerPreMarriageFamilySize: 1,
    spousePreMarriageMagiCents: d(20_000),
    spousePreMarriageFamilySize: 1,
  };
  const months12 = Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: d(600), slcspCents: d(500), aptcCents: 0 }));

  it("never runs Part V for MFS or qualifying surviving spouse", () => {
    const mfs = calculateReturn({
      ...base(2024, "mfs", d(60_000)),
      form8962: { familySize: 2, months: months12, alternativeMarriageYear: altYear },
    });
    expect(mfs.federal.form8962?.alternativeMarriageYearPtcCents).toBeUndefined();
    const qss = calculateReturn({
      ...base(2024, "mfj", d(60_000)),
      qualifyingSurvivingSpouse: true,
      form8962: { familySize: 2, months: months12, alternativeMarriageYear: altYear },
    });
    expect(qss.federal.form8962?.alternativeMarriageYearPtcCents).toBeUndefined();
    expect(qss.invariants).toEqual([]);
  });

  it("applies the 2026 400% FPL cliff in Part V (spouse above cliff is ineligible, not 0%)", () => {
    const low = calculateReturn({
      ...base(2026, "mfj", d(60_000)),
      form8962: { familySize: 2, months: months12, alternativeMarriageYear: altYear },
    });
    const cliff = calculateReturn({
      ...base(2026, "mfj", d(60_000)),
      form8962: { familySize: 2, months: months12, alternativeMarriageYear: { ...altYear, spousePreMarriageMagiCents: d(100_000) } },
    });
    expect(low.federal.form8962?.alternativeMarriageYearPtcCents).toBe(d(2_748));
    expect(cliff.federal.form8962?.alternativeMarriageYearPtcCents).toBe(d(1_458));
  });

  it("requires months (not annual-only) for Part IV/V readiness and rejects duplicate allocation months", () => {
    const annualOnly: TaxReturnInputDraft = {
      ...base(2024, "mfj", d(60_000)),
      form8962: {
        familySize: 2,
        annual: { enrollmentPremiumsCents: d(7_200), slcspCents: d(6_000), aptcCents: 0 },
        alternativeMarriageYear: altYear,
      },
    };
    expect(scopeFences(annualOnly, calculateReturn(annualOnly)).reasons.map((r) => r.code)).toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
    const dup: TaxReturnInputDraft = {
      ...base(2024, "single", d(30_000)),
      form8962: {
        familySize: 1,
        months: [{ ...MONTH }],
        sharedPolicyAllocation: true,
        sharedPolicyAllocations: [
          { month: 1, taxpayerAllocationBps: 5_000 },
          { month: 1, taxpayerAllocationBps: 5_000 },
        ],
      },
    };
    expect(scopeFences(dup, calculateReturn(dup)).reasons.map((r) => r.code)).toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
  });

  it("writes allocated monthly rows to the PDF table reconciling to lines 24/25", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(30_000)),
      form8962: {
        familySize: 1,
        months: Array.from({ length: 12 }, () => ({ ...MONTH })),
        sharedPolicyAllocations: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, taxpayerAllocationBps: 5_000 })),
      },
    };
    const result = calculateReturn(input);
    const parsed = TaxReturnInputSchema.parse(input);
    const fields = mapForm8962Fields(parsed, result);
    const rowField = (row: number, col: number) =>
      `topmostSubform[0].Page1[0].Part2Table2[0].BodyRow${row}[0].f1_${19 + (row - 1) * 6 + col}[0]`;
    let ptcSum = 0;
    let aptcSum = 0;
    for (let r = 1; r <= 12; r++) {
      expect(parseDollarsToCents(fields.text[rowField(r, 0)])).toBe(d(300));
      ptcSum += parseDollarsToCents(fields.text[rowField(r, 4)]);
      aptcSum += parseDollarsToCents(fields.text[rowField(r, 5)]);
    }
    expect(ptcSum).toBe(result.federal.form8962?.totalPtcCents);
    expect(aptcSum).toBe(result.federal.form8962?.totalAptcCents);
    expect(parseDollarsToCents(fields.text["topmostSubform[0].Page1[0].f1_91[0]"])).toBe(result.federal.form8962?.totalPtcCents);
  });
});

describe("Form 2210 quarterlyAnnualizedIncomeCents Box C PDF export", () => {
  it("checks Box C, triggers Form 2210 and fills Schedule AI from annualized income", () => {
    const input: TaxReturnInputDraft = {
      ...base(2024, "single", d(40_000)),
      form2210: {
        priorYearTaxCents: d(100_000),
        priorYearAgiCents: 0,
        quarterlyAnnualizedIncomeCents: [d(5_000), d(10_000), d(20_000), d(40_000)],
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form2210?.scheduleAI?.annualizedTaxCents[0]).toBe(d(540));
    const parsed = TaxReturnInputSchema.parse(input);
    expect(form2210Triggered(parsed, result)).toBe(true);
    const fields = mapForm2210Fields(parsed, result);
    expect(fields.checkboxes[FORM_2210_FIELDS.boxC]).toBe(true);
    expect(parseDollarsToCents(fields.text[FORM_2210_FIELDS.scheduleAi.line19AnnualizedTax[0]!])).toBe(d(540));
    expect(fields.divergence).toBeUndefined();
  });
});
