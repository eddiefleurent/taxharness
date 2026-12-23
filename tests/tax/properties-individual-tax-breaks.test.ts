import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { makeRandomReturn, ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const dollars = (amount: number): number => amount * 100;

const EDUCATOR_CAP_DOLLARS: Record<TaxYear, number> = { 2022: 300, 2023: 300, 2024: 300, 2025: 300, 2026: 350 };
const ADOPTION_MAX_DOLLARS: Record<TaxYear, number> = { 2022: 14_890, 2023: 15_950, 2024: 16_810, 2025: 17_280, 2026: 17_670 };
const ADOPTION_PHASEOUT_START_DOLLARS: Record<TaxYear, number> = {
  2022: 223_410,
  2023: 239_230,
  2024: 252_150,
  2025: 259_190,
  2026: 265_080,
};
const ADOPTION_REFUNDABLE_CAP_DOLLARS: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: 0, 2025: 5_000, 2026: 5_120 };
const STUDENT_LOAN_START_DOLLARS: Record<TaxYear, { other: number; joint: number }> = {
  2022: { other: 70_000, joint: 145_000 },
  2023: { other: 75_000, joint: 155_000 },
  2024: { other: 80_000, joint: 165_000 },
  2025: { other: 85_000, joint: 170_000 },
  2026: { other: 85_000, joint: 175_000 },
};
const STUDENT_LOAN_END_DOLLARS: Record<TaxYear, { other: number; joint: number }> = {
  2022: { other: 85_000, joint: 175_000 },
  2023: { other: 90_000, joint: 185_000 },
  2024: { other: 95_000, joint: 195_000 },
  2025: { other: 100_000, joint: 200_000 },
  2026: { other: 100_000, joint: 205_000 },
};
const SAVERS_FIFTY_PERCENT_LIMIT_DOLLARS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 20_500, hoh: 30_750, mfj: 41_000, mfs: 20_500 },
  2023: { single: 21_750, hoh: 32_625, mfj: 43_500, mfs: 21_750 },
  2024: { single: 23_000, hoh: 34_500, mfj: 46_000, mfs: 23_000 },
  2025: { single: 23_750, hoh: 35_625, mfj: 47_500, mfs: 23_750 },
  2026: { single: 24_250, hoh: 36_375, mfj: 48_500, mfs: 24_250 },
};
const SAVERS_TEN_PERCENT_LIMIT_DOLLARS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 34_000, hoh: 51_000, mfj: 68_000, mfs: 34_000 },
  2023: { single: 36_500, hoh: 54_750, mfj: 73_000, mfs: 36_500 },
  2024: { single: 38_250, hoh: 57_375, mfj: 76_500, mfs: 38_250 },
  2025: { single: 39_500, hoh: 59_250, mfj: 79_000, mfs: 39_500 },
  2026: { single: 40_250, hoh: 60_375, mfj: 80_500, mfs: 40_250 },
};

function draft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

const run = (input: TaxReturnInputDraft): TaxCalculationResult => calculateReturn(input);
const warningCodes = (result: TaxCalculationResult): string[] => result.warnings.map((w) => w.code);
const thresholdKind = (status: FilingStatus): "joint" | "other" => (status === "mfj" ? "joint" : "other");

describe("individual tax break parameters", () => {
  it("cites the Revenue Procedure and retirement notice for every supported year", () => {
    expect(TAX_YEARS.map((year) => individualBreaksParamsFor(year).sources)).toEqual([
      { revenueProcedure: "Rev. Proc. 2021-45", retirementNotice: "Notice 2021-61" },
      { revenueProcedure: "Rev. Proc. 2022-38", retirementNotice: "Notice 2022-55" },
      { revenueProcedure: "Rev. Proc. 2023-34", retirementNotice: "Notice 2023-75" },
      { revenueProcedure: "Rev. Proc. 2024-40", retirementNotice: "Notice 2024-80" },
      { revenueProcedure: "Rev. Proc. 2025-32", retirementNotice: "Notice 2025-67" },
    ]);
  });

  it("stores each status table explicitly and matches the published IRS amounts", () => {
    for (const year of TAX_YEARS) {
      const p = individualBreaksParamsFor(year);
      expect(p.educatorExpenseCapCents).toBe(dollars(EDUCATOR_CAP_DOLLARS[year]));
      expect(p.adoption.maxCreditCents).toBe(dollars(ADOPTION_MAX_DOLLARS[year]));
      expect(p.adoption.phaseoutStartCents).toBe(dollars(ADOPTION_PHASEOUT_START_DOLLARS[year]));
      expect(p.adoption.phaseoutEndCents - p.adoption.phaseoutStartCents).toBe(dollars(40_000));
      expect(p.adoption.refundableCapCents).toBe(dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]));
      expect(p.studentLoanPhaseout.mfs).toBeNull();
      for (const status of STATUSES) {
        expect(p.saversCredit[status].fiftyPercentCents).toBe(dollars(SAVERS_FIFTY_PERCENT_LIMIT_DOLLARS[year][status]));
        expect(p.saversCredit[status].tenPercentCents).toBe(dollars(SAVERS_TEN_PERCENT_LIMIT_DOLLARS[year][status]));
        if (status === "mfs") continue;
        const kind = thresholdKind(status);
        expect(p.studentLoanPhaseout[status]).toEqual({
          startCents: dollars(STUDENT_LOAN_START_DOLLARS[year][kind]),
          endCents: dollars(STUDENT_LOAN_END_DOLLARS[year][kind]),
        });
      }
    }
  });
});

describe("educator expense deduction", () => {
  const generate = (rng: SeededRng) => ({
    year: rng.pick(TAX_YEARS),
    status: rng.pick(STATUSES),
    mode: rng.pick(ROUNDING_MODES),
    wages: rng.cents(20_000, 90_000),
    primary: rng.cents(0, 900),
    spouse: rng.cents(0, 900),
  });

  it("deducts at most the per-educator cap and lowers AGI by exactly the deduction", () => {
    runProperty({
      name: "educator cap and AGI",
      runs: 120,
      baseSeed: 41_001,
      generate,
      check: ({ year, status, mode, wages, primary, spouse }) => {
        const extra = { roundingMode: mode };
        const baseline = run(draft(year, status, wages, extra));
        const result = run(
          draft(year, status, wages, { ...extra, educatorExpenses: { primaryExpensesCents: primary, spouseExpensesCents: spouse } }),
        );
        const cap = dollars(EDUCATOR_CAP_DOLLARS[year]);
        const eligible = status === "mfj" ? 2 : 1;
        const deduction = result.federal.individualBreaks?.educatorExpenses?.deductionCents ?? -1;
        expect(deduction).toBeGreaterThanOrEqual(0);
        expect(deduction).toBeLessThanOrEqual(cap * eligible);
        expect(deduction).toBeLessThanOrEqual(primary + (status === "mfj" ? spouse : 0) + 100);
        expect(baseline.federal.agiCents - result.federal.agiCents).toBe(deduction);
        expect(result.federal.adjustmentsCents - baseline.federal.adjustmentsCents).toBe(deduction);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("applies the 2026 cap of $350 and the 2022-2025 cap of $300 per educator", () => {
    const deductionFor = (year: TaxYear, status: FilingStatus, spouseExpenses = 0): number =>
      run(
        draft(year, status, dollars(60_000), {
          educatorExpenses: { primaryExpensesCents: dollars(1_000), spouseExpensesCents: spouseExpenses },
        }),
      ).federal.individualBreaks?.educatorExpenses?.deductionCents ?? -1;
    expect(deductionFor(2025, "single")).toBe(dollars(300));
    expect(deductionFor(2026, "single")).toBe(dollars(350));
    expect(deductionFor(2026, "mfj", dollars(1_000))).toBe(dollars(700));
    expect(deductionFor(2025, "mfj", dollars(1_000))).toBe(dollars(600));
    expect(deductionFor(2026, "hoh", dollars(1_000))).toBe(dollars(350));
    expect(deductionFor(2026, "mfs", dollars(1_000))).toBe(dollars(350));
  });

  it("is monotone in expenses and honors the eligibility flags", () => {
    runProperty({
      name: "educator monotone",
      runs: 60,
      baseSeed: 41_201,
      generate: (rng) => ({ year: rng.pick(TAX_YEARS), low: rng.cents(0, 200), extra: rng.cents(0, 400) }),
      check: ({ year, low, extra }) => {
        const at = (expenses: number) =>
          run(draft(year, "mfj", dollars(80_000), { educatorExpenses: { primaryExpensesCents: expenses } })).federal.individualBreaks
            ?.educatorExpenses?.deductionCents ?? -1;
        expect(at(low + extra)).toBeGreaterThanOrEqual(at(low));
      },
    });
    const ineligible = run(
      draft(2026, "mfj", dollars(80_000), {
        educatorExpenses: { primaryExpensesCents: dollars(500), primaryEligibleEducator: false, spouseExpensesCents: dollars(500) },
      }),
    );
    expect(ineligible.federal.individualBreaks?.educatorExpenses?.deductionCents).toBe(dollars(350));
  });
});

describe("student loan interest deduction", () => {
  it("pins the phaseout boundaries and midpoint for every year and status", () => {
    for (const year of TAX_YEARS) {
      for (const status of ["single", "hoh", "mfj"] as const) {
        const kind = thresholdKind(status);
        const start = STUDENT_LOAN_START_DOLLARS[year][kind];
        const end = STUDENT_LOAN_END_DOLLARS[year][kind];
        const at = (magiDollars: number): number =>
          run(draft(year, status, dollars(magiDollars), { studentLoanInterest: { interestPaidCents: dollars(3_000) } })).federal
            .individualBreaks?.studentLoanInterest?.deductionCents ?? -1;
        expect(at(start)).toBe(dollars(2_500));
        expect(at((start + end) / 2)).toBe(dollars(1_250));
        expect(at(start + (end - start) * 0.75)).toBe(dollars(625));
        expect(at(end)).toBe(0);
        expect(at(end + 10_000)).toBe(0);
      }
    }
  });

  it("measures MAGI before the deduction itself and lowers AGI by the deduction", () => {
    const wages = dollars(92_500);
    const result = run(draft(2025, "single", wages, { studentLoanInterest: { interestPaidCents: dollars(2_500) } }));
    expect(result.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(wages);
    expect(result.federal.agiCents).toBe(wages - dollars(1_250));
    expect(result.federal.adjustmentsCents).toBe(dollars(1_250));
  });

  it("never exceeds $2,500, never goes negative, and never increases with income", () => {
    runProperty({
      name: "student loan monotone and bounded",
      runs: 150,
      baseSeed: 42_001,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        mode: rng.pick(ROUNDING_MODES),
        interest: rng.cents(0, 6_000),
        lowWages: rng.cents(40_000, 200_000),
        extraWages: rng.cents(0, 40_000),
      }),
      check: ({ year, status, mode, interest, lowWages, extraWages }) => {
        const at = (wages: number): number =>
          run(draft(year, status, wages, { roundingMode: mode, studentLoanInterest: { interestPaidCents: interest } })).federal
            .individualBreaks?.studentLoanInterest?.deductionCents ?? -1;
        const low = at(lowWages);
        const high = at(lowWages + extraWages);
        expect(low).toBeGreaterThanOrEqual(0);
        expect(low).toBeLessThanOrEqual(Math.min(interest + 100, dollars(2_500)));
        expect(high).toBeGreaterThanOrEqual(0);
        expect(high).toBeLessThanOrEqual(low);
      },
    });
  });

  it("disallows the deduction for married filing separately and warns", () => {
    for (const year of TAX_YEARS) {
      const result = run(draft(year, "mfs", dollars(20_000), { studentLoanInterest: { interestPaidCents: dollars(2_000) } }));
      expect(result.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(0);
      expect(result.federal.individualBreaks?.studentLoanInterest?.disallowedReason).toBe("married_filing_separately");
      expect(result.federal.adjustmentsCents).toBe(0);
      expect(warningCodes(result)).toContain("STUDENT_LOAN_INTEREST_MFS_DISALLOWED");
      expect(result.invariants).toEqual([]);
    }
  });

  it("does not feed the student loan deduction back into passive loss MAGI", () => {
    const rental = { scheduleEOrdinaryIncomeCents: dollars(-20_000), scheduleEActiveRentalParticipation: true };
    const withLoan = run(
      draft(2025, "single", dollars(118_000), { ...rental, studentLoanInterest: { interestPaidCents: dollars(2_500) } }),
    );
    const without = run(draft(2025, "single", dollars(118_000), rental));
    expect(withLoan.federal.passiveLossAllowedCents).toBe(without.federal.passiveLossAllowedCents);
    expect(withLoan.federal.scheduleEOrdinaryIncomeCents).toBe(without.federal.scheduleEOrdinaryIncomeCents);
  });
});

describe("retirement savings contributions credit", () => {
  it("pins the 50%, 20%, 10%, and zero rate boundaries by year and status", () => {
    for (const year of TAX_YEARS) {
      for (const status of STATUSES) {
        const fifty = SAVERS_FIFTY_PERCENT_LIMIT_DOLLARS[year][status];
        const ten = SAVERS_TEN_PERCENT_LIMIT_DOLLARS[year][status];
        const rateAt = (agiDollars: number): number =>
          run(draft(year, status, dollars(agiDollars), { saversCredit: { primary: { contributionsCents: dollars(2_000) } } })).federal
            .individualBreaks?.saversCredit?.ratePercent ?? -1;
        expect(rateAt(fifty)).toBe(50);
        expect(rateAt(fifty + 1)).toBe(20);
        expect(rateAt(ten)).toBe(10);
        expect(rateAt(ten + 1)).toBe(0);
      }
    }
  });

  it("caps each contributor's base at $2,000, nets distributions, and respects eligibility", () => {
    const at = (saversCredit: NonNullable<TaxReturnInputDraft["saversCredit"]>, status: FilingStatus = "mfj") =>
      run(draft(2026, status, dollars(40_000), { saversCredit })).federal.individualBreaks?.saversCredit;
    expect(
      at({ primary: { contributionsCents: dollars(9_000) }, spouse: { contributionsCents: dollars(9_000) } })?.tentativeCreditCents,
    ).toBe(dollars(4_000) * 0.5);
    expect(at({ primary: { contributionsCents: dollars(2_000), distributionsCents: dollars(1_500) } })?.contributionBaseCents).toBe(
      dollars(500),
    );
    expect(
      at({ primary: { contributionsCents: dollars(2_000), ineligible: true }, spouse: { contributionsCents: dollars(1_000) } })
        ?.contributionBaseCents,
    ).toBe(dollars(1_000));
    expect(
      at({ primary: { contributionsCents: dollars(2_000) }, spouse: { contributionsCents: dollars(2_000) } }, "single")
        ?.contributionBaseCents,
    ).toBe(dollars(2_000));
  });

  it("is nonrefundable: the credit equals the tax it removes and tax never goes below zero", () => {
    runProperty({
      name: "savers credit nonrefundable",
      runs: 150,
      baseSeed: 43_001,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(ROUNDING_MODES),
        wages: rng.cents(5_000, 60_000),
        contributions: rng.cents(0, 4_000),
      }),
      check: ({ year, status, mode, wages, contributions }) => {
        const extra = { roundingMode: mode };
        const baseline = run(draft(year, status, wages, extra));
        const result = run(draft(year, status, wages, { ...extra, saversCredit: { primary: { contributionsCents: contributions } } }));
        const detail = result.federal.individualBreaks?.saversCredit;
        expect(detail?.creditCents).toBeGreaterThanOrEqual(0);
        expect(detail?.creditCents).toBeLessThanOrEqual(detail?.tentativeCreditCents ?? -1);
        expect(baseline.federal.totalTaxCents - result.federal.totalTaxCents).toBe(detail?.creditCents);
        expect(result.federal.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(result.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents + (detail?.creditCents ?? 0));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("never increases as AGI rises", () => {
    runProperty({
      name: "savers credit monotone in AGI",
      runs: 120,
      baseSeed: 43_501,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(STATUSES),
        wages: rng.cents(10_000, 60_000),
        extra: rng.cents(0, 30_000),
      }),
      check: ({ year, status, wages, extra }) => {
        const tentative = (w: number) =>
          run(draft(year, status, w, { saversCredit: { primary: { contributionsCents: dollars(2_000) } } })).federal.individualBreaks
            ?.saversCredit?.tentativeCreditCents ?? -1;
        expect(tentative(wages + extra)).toBeLessThanOrEqual(tentative(wages));
      },
    });
  });
});

describe("existing returns are unchanged", () => {
  it("omits individualBreaks and every new warning when no new input is present", () => {
    runProperty({
      name: "no new inputs no new output",
      runs: 80,
      baseSeed: 45_001,
      generate: makeRandomReturn,
      check: (input) => {
        const result = run(input);
        expect(result.federal.individualBreaks).toBeUndefined();
        const newCodes = warningCodes(result).filter((code) =>
          /^(STUDENT_LOAN_INTEREST|ADOPTION_|SAVERS_CREDIT|EDUCATOR_EXPENSES)/.test(code),
        );
        expect(newCodes).toEqual([]);
      },
    });
  });

  it("accepts empty optional blocks and treats them as zero-value breaks", () => {
    const parsed = TaxReturnInputSchema.parse(
      draft(2025, "mfj", dollars(60_000), {
        educatorExpenses: {},
        studentLoanInterest: {},
        saversCredit: { primary: {} },
        adoptionCredit: {},
      }),
    );
    const baseline = run(draft(2025, "mfj", dollars(60_000)));
    const result = calculateReturn(parsed);
    expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
    expect(result.federal.agiCents).toBe(baseline.federal.agiCents);
    expect(result.federal.refundOrOwedCents).toBe(baseline.federal.refundOrOwedCents);
  });
});

describe("local discovery warnings", () => {
  const deferralW2 = (amountCents: number, employer = "Acme Corp") => ({
    id: "w1",
    owner: "primary" as const,
    employer,
    box1WagesCents: dollars(30_000),
    box2FedWithheldCents: 0,
    box12: [{ code: "D", amountCents }],
  });

  it("suggests the Saver's credit only for in-range AGI with contribution signals and no claimed input", () => {
    for (const year of TAX_YEARS) {
      const inRange = run(draft(year, "single", 0, { w2s: [deferralW2(dollars(1_500))] }));
      expect(warningCodes(inRange)).toContain("SAVERS_CREDIT_POSSIBLE");
      const tooRich = run(
        draft(year, "single", 0, {
          w2s: [{ ...deferralW2(dollars(1_500)), box1WagesCents: dollars(SAVERS_TEN_PERCENT_LIMIT_DOLLARS[year].single + 1) }],
        }),
      );
      expect(warningCodes(tooRich)).not.toContain("SAVERS_CREDIT_POSSIBLE");
      const claimed = run(
        draft(year, "single", 0, { w2s: [deferralW2(dollars(1_500))], saversCredit: { primary: { contributionsCents: dollars(1_500) } } }),
      );
      expect(warningCodes(claimed)).not.toContain("SAVERS_CREDIT_POSSIBLE");
      const noSignal = run(draft(year, "single", dollars(30_000)));
      expect(warningCodes(noSignal)).not.toContain("SAVERS_CREDIT_POSSIBLE");
    }
  });

  it("keeps advisory text free of computed dollar amounts and out of invariants", () => {
    const result = run(
      draft(2026, "single", 0, {
        w2s: [deferralW2(dollars(1_500), "Lincoln Unified School District")],
        studentLoanInterest: { form1098EReceived: true },
      }),
    );
    const codes = warningCodes(result);
    expect(codes).toEqual(
      expect.arrayContaining(["SAVERS_CREDIT_POSSIBLE", "STUDENT_LOAN_INTEREST_POSSIBLE", "EDUCATOR_EXPENSES_POSSIBLE"]),
    );
    for (const warning of result.warnings.filter((w) => /POSSIBLE$/.test(w.code))) {
      expect(warning.message).not.toMatch(/\$\s?\d|\d\s?cents/);
    }
    expect(result.invariants).toEqual([]);
  });

  it("suppresses student loan discovery for MFS, high MAGI, and entered interest", () => {
    const signal = { studentLoanInterest: { form1098EReceived: true } };
    expect(warningCodes(run(draft(2025, "mfs", dollars(30_000), signal)))).not.toContain("STUDENT_LOAN_INTEREST_POSSIBLE");
    expect(warningCodes(run(draft(2025, "single", dollars(100_000), signal)))).not.toContain("STUDENT_LOAN_INTEREST_POSSIBLE");
    expect(
      warningCodes(
        run(draft(2025, "single", dollars(30_000), { studentLoanInterest: { form1098EReceived: true, interestPaidCents: dollars(900) } })),
      ),
    ).not.toContain("STUDENT_LOAN_INTEREST_POSSIBLE");
    expect(warningCodes(run(draft(2025, "single", dollars(30_000), signal)))).toContain("STUDENT_LOAN_INTEREST_POSSIBLE");
  });
});

describe("Schedule 1, Schedule 3, and Form 1040 reconciliation", () => {
  const full = (year: TaxYear, status: FilingStatus) =>
    TaxReturnInputSchema.parse(
      draft(year, status, dollars(150_000), {
        educatorExpenses: { primaryExpensesCents: dollars(400), spouseExpensesCents: dollars(250) },
        studentLoanInterest: { interestPaidCents: dollars(1_800) },
        saversCredit: { primary: { contributionsCents: dollars(1_000) } },
        adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: dollars(20_000) }] },
      }),
    );

  it("adds Part II lines 11 and 21 to line 26 without a Schedule 1 divergence", () => {
    for (const year of TAX_YEARS) {
      for (const status of STATUSES) {
        const input = full(year, status);
        const result = calculateReturn(input);
        const s1 = mapSchedule1Fields(input, result);
        const breaks = result.federal.individualBreaks;
        expect(s1.divergence).toBeUndefined();
        const line11 = Number(s1.text[SCHEDULE_1_FIELDS.line11EducatorExpenses]?.replaceAll(",", "") ?? 0) * 100;
        const line26 = Number(s1.text[SCHEDULE_1_FIELDS.line26Adjustments]?.replaceAll(",", "") ?? 0) * 100;
        expect(line11).toBe(breaks?.educatorExpenses?.deductionCents);
        expect(line26).toBe(result.federal.adjustmentsCents);
        expect(result.federal.adjustmentsCents).toBe(
          (breaks?.educatorExpenses?.deductionCents ?? 0) + (breaks?.studentLoanInterest?.deductionCents ?? 0),
        );
      }
    }
  });

  it("routes the credits through Schedule 3 line 4, line 6c, and Form 1040 lines 20 and 30", () => {
    for (const year of TAX_YEARS) {
      const input = full(year, "single");
      const result = calculateReturn(input);
      const s3 = mapSchedule3Fields(input, result);
      const f1040 = mapForm1040Fields(input, result);
      const credit = result.federal.individualBreaks;
      const toCents = (value: string | undefined): number => Number(value?.replaceAll(",", "") ?? 0) * 100;
      expect(toCents(s3.text[SCHEDULE_3_FIELDS.line4RetirementSavingsCredit])).toBe(credit?.saversCredit?.creditCents ?? 0);
      expect(toCents(s3.text[SCHEDULE_3_FIELDS.line6cAdoptionCredit])).toBe(credit?.adoptionCredit?.nonrefundableCreditCents ?? 0);
      expect(toCents(s3.text[SCHEDULE_3_FIELDS.line8NonrefundableCredits])).toBe(
        toCents(f1040.text[FORM_1040_FIELDS.line20Schedule3Credits]),
      );
      expect(toCents(f1040.text[FORM_1040_FIELDS.line30RefundableAdoptionCredit])).toBe(credit?.adoptionCredit?.refundableCreditCents ?? 0);
      expect(toCents(f1040.text[FORM_1040_FIELDS.line33TotalPayments])).toBe(result.federal.totalPaymentsCents);
      expect(toCents(f1040.text[FORM_1040_FIELDS.line24TotalTax])).toBe(result.federal.totalTaxCents);
    }
  });
});
