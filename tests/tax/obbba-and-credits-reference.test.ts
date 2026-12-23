import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";
import {
  autoLoanRows,
  obbbOf,
  overtimeRows,
  run,
  tipsRows,
  usd,
  wageReturn,
  warningCodes,
} from "../helpers/obbba-and-credits-reference-helpers.js";

describe("OBBBA step phaseouts and filing-status rules", () => {
  it("charges auto-loan interest a full step for a partial thousand, unlike tips and overtime", () => {
    const auto = obbbOf(2025, "single", 100_500, { qualifiedAutoLoanInterestCents: usd(5_000) });
    const tips = obbbOf(2025, "single", 150_500, { qualifiedTipsCents: usd(25_000) });
    const overtime = obbbOf(2025, "single", 150_500, { qualifiedOvertimeCents: usd(12_500) });
    expect([auto.totalDeductionCents, tips.totalDeductionCents, overtime.totalDeductionCents]).toEqual([
      usd(4_800),
      usd(25_000),
      usd(12_500),
    ]);
  });

  it("keeps the tips and overtime caps independent on one return", () => {
    const out = obbbOf(2025, "single", 60_000, { qualifiedTipsCents: usd(25_000), qualifiedOvertimeCents: usd(12_500) });
    expect(out).toMatchObject({ tipsDeductionCents: usd(25_000), overtimeDeductionCents: usd(12_500), totalDeductionCents: usd(37_500) });
  });

  it("denies married filing separately tips, overtime and senior deductions but keeps auto-loan interest", () => {
    const result = run(
      wageReturn(2025, "mfs", 80_000, {
        obbbDeductions: {
          qualifiedTipsCents: usd(5_000),
          qualifiedOvertimeCents: usd(5_000),
          qualifiedAutoLoanInterestCents: usd(5_000),
          primaryAge65OrOlder: true,
        },
      }),
    );
    expect(result.federal.obbbDeductions).toMatchObject({
      tipsDeductionCents: 0,
      overtimeDeductionCents: 0,
      seniorDeductionCents: 0,
      autoLoanInterestDeductionCents: usd(5_000),
    });
    expect(warningCodes(result)).toContain("OBBB_MFS_INELIGIBLE");
  });
});
describe("senior deduction, IRC 151(d)(5)", () => {
  type SeniorRow = readonly [year: TaxYear, status: FilingStatus, agi: number, primary: boolean, spouse: boolean, expected: number];
  const rows: SeniorRow[] = [
    [2025, "single", 60_000, true, false, 6_000],
    [2025, "single", 75_000, true, false, 6_000],
    [2025, "single", 75_001, true, false, 5_999.94],
    [2025, "single", 90_000, true, false, 5_100],
    [2025, "single", 174_999, true, false, 0.06],
    [2025, "single", 175_000, true, false, 0],
    [2025, "single", 90_000, false, true, 0],
    [2025, "hoh", 90_000, true, false, 5_100],
    [2025, "mfj", 100_000, true, false, 6_000],
    [2025, "mfj", 150_000, true, true, 12_000],
    [2025, "mfj", 200_000, true, true, 6_000],
    [2025, "mfj", 200_000, false, true, 3_000],
    [2025, "mfj", 246_188, true, true, 457.44],
    [2025, "mfj", 249_999, true, true, 0.12],
    [2025, "mfj", 250_000, true, true, 0],
    [2026, "single", 90_000, true, false, 5_100],
    [2026, "mfj", 200_000, true, true, 6_000],
  ];

  it.each(rows)("%i %s AGI %i primary65=%s spouse65=%s deducts %d", (year, status, agi, primary, spouse, expected) => {
    const out = obbbOf(year, status, agi, { primaryAge65OrOlder: primary, spouseAge65OrOlder: spouse });
    expect(out.seniorDeductionCents).toBe(usd(expected));
  });
});
describe("non-itemizer charitable deduction, IRC 170(p)", () => {
  type CharityRow = readonly [year: TaxYear, status: FilingStatus, cash: number, expected: number];
  const rows: CharityRow[] = [
    [2025, "single", 1_500, 0],
    [2025, "mfj", 2_500, 0],
    [2026, "single", 400, 400],
    [2026, "single", 1_500, 1_000],
    [2026, "mfj", 1_500, 1_500],
    [2026, "mfj", 2_500, 2_000],
    [2026, "hoh", 2_000, 1_000],
    [2026, "mfs", 1_800, 1_000],
  ];

  it.each(rows)("%i %s giving %i cash deducts %d", (year, status, cash, expected) => {
    const out = obbbOf(year, status, 80_000, { nonItemizerCharitableCashCents: usd(cash) });
    expect(out.nonItemizerCharitableDeductionCents).toBe(usd(expected));
  });

  it("flows through to 2026 taxable income and tax for a standard-deduction filer", () => {
    const f = run(wageReturn(2026, "single", 80_000, { obbbDeductions: { nonItemizerCharitableCashCents: usd(1_500) } })).federal;
    expect([f.deductionUsed, f.deductionCents, f.obbbDeductionsCents]).toEqual(["standard", usd(16_100), usd(1_000)]);
    expect([f.taxableIncomeCents, f.incomeTaxCents]).toEqual([usd(62_900), usd(8_550)]);
  });

  it("is forfeited when the filer itemizes instead", () => {
    const f = run(
      wageReturn(2026, "single", 100_000, {
        obbbDeductions: { nonItemizerCharitableCashCents: usd(1_500) },
        scheduleA: { otherItemizedCents: usd(30_000) },
      }),
    ).federal;
    expect([f.deductionUsed, f.obbbDeductions?.nonItemizerCharitableDeductionCents]).toEqual(["itemized", 0]);
    expect([f.deductionCents, f.taxableIncomeCents, f.incomeTaxCents]).toEqual([usd(30_000), usd(70_000), usd(10_112)]);
  });
});
describe("OBBBA deductions stacked on a full return", () => {
  it("2025 single senior with tips, overtime and auto-loan interest", () => {
    const f = run(
      wageReturn(2025, "single", 90_000, {
        obbbDeductions: {
          qualifiedTipsCents: usd(10_000),
          qualifiedOvertimeCents: usd(5_000),
          qualifiedAutoLoanInterestCents: usd(5_000),
          primaryAge65OrOlder: true,
        },
      }),
    ).federal;
    expect([f.agiCents, f.deductionCents, f.obbbDeductionsCents]).toEqual([usd(90_000), usd(17_750), usd(25_100)]);
    expect([f.taxableIncomeCents, f.incomeTaxCents]).toEqual([usd(47_150), usd(5_419.5)]);
  });

  it("2025 joint seniors above the senior phaseout start", () => {
    const f = run(
      wageReturn(2025, "mfj", 180_000, {
        obbbDeductions: {
          qualifiedTipsCents: usd(6_000),
          qualifiedOvertimeCents: usd(4_000),
          primaryAge65OrOlder: true,
          spouseAge65OrOlder: true,
        },
      }),
    ).federal;
    expect([f.deductionCents, f.obbbDeductions?.seniorDeductionCents, f.obbbDeductionsCents]).toEqual([
      usd(34_700),
      usd(8_400),
      usd(18_400),
    ]);
    expect([f.taxableIncomeCents, f.incomeTaxCents]).toEqual([usd(126_900), usd(17_746)]);
  });

  it("uses AGI after above-the-line adjustments as the phaseout income", () => {
    const out = run(
      wageReturn(2025, "single", 152_000, {
        adjustmentsToIncomeCents: usd(1_000),
        obbbDeductions: { qualifiedOvertimeCents: usd(12_500) },
      }),
    ).federal.obbbDeductions;
    expect(out?.overtimeDeductionCents).toBe(usd(12_400));
  });
});
describe("student loan interest deduction, IRC 221", () => {
  type SliRow = readonly [year: TaxYear, status: FilingStatus, magi: number, interest: number, expected: number];
  const rows: SliRow[] = [
    [2025, "single", 60_000, 2_500, 2_500],
    [2025, "single", 85_000, 2_500, 2_500],
    [2025, "single", 87_000, 2_500, 2_166.67],
    [2025, "single", 92_500, 2_500, 1_250],
    [2025, "single", 99_999, 2_500, 0.17],
    [2025, "single", 100_000, 2_500, 0],
    [2025, "single", 92_500, 1_800, 900],
    [2025, "single", 60_000, 4_000, 2_500],
    [2025, "single", 60_000, 1_234.56, 1_234.56],
    [2025, "hoh", 90_000, 2_500, 1_666.67],
    [2025, "mfj", 170_000, 2_500, 2_500],
    [2025, "mfj", 172_000, 2_500, 2_333.33],
    [2025, "mfj", 185_000, 2_500, 1_250],
    [2025, "mfj", 200_000, 2_500, 0],
    [2026, "single", 92_500, 2_500, 1_250],
    [2026, "mfj", 172_000, 2_500, 2_500],
    [2026, "mfj", 180_000, 2_500, 2_083.33],
    [2026, "mfj", 190_000, 2_500, 1_250],
    [2026, "mfj", 205_000, 2_500, 0],
  ];

  it.each(rows)("%i %s MAGI %i with %i interest deducts %d", (year, status, magi, interest, expected) => {
    const federal = run(wageReturn(year, status, magi, { studentLoanInterest: { interestPaidCents: usd(interest) } })).federal;
    expect(federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(usd(expected));
    expect(federal.agiCents).toBe(usd(magi) - usd(expected));
  });

  it("measures MAGI before the student loan deduction but after the educator deduction", () => {
    const federal = run(
      wageReturn(2025, "single", 86_000, {
        educatorExpenses: { primaryExpensesCents: usd(300) },
        studentLoanInterest: { interestPaidCents: usd(2_500) },
      }),
    ).federal;
    expect(federal.individualBreaks?.studentLoanInterest).toMatchObject({ magiCents: usd(85_700), deductionCents: usd(2_383.33) });
    expect(federal.agiCents).toBe(usd(86_000) - usd(300) - usd(2_383.33));
  });

  it("disallows married filing separately and disqualified borrowers, naming the reason", () => {
    const loan = (status: FilingStatus, disqualified: boolean) =>
      run(wageReturn(2025, status, 40_000, { studentLoanInterest: { interestPaidCents: usd(2_500), disqualified } })).federal;
    expect(loan("mfs", false).individualBreaks?.studentLoanInterest).toMatchObject({
      deductionCents: 0,
      disallowedReason: "married_filing_separately",
    });
    expect(loan("mfs", false).agiCents).toBe(usd(40_000));
    expect(loan("single", true).individualBreaks?.studentLoanInterest).toMatchObject({
      deductionCents: 0,
      disallowedReason: "disqualified",
    });
  });
});
describe("educator expense deduction, IRC 62(a)(2)(D)", () => {
  type EducatorRow = readonly [year: TaxYear, status: FilingStatus, primary: number, spouse: number, expected: number];
  const rows: EducatorRow[] = [
    [2024, "single", 450, 0, 300],
    [2025, "single", 250, 0, 250],
    [2025, "single", 300, 0, 300],
    [2025, "single", 301, 0, 300],
    [2025, "single", 450, 0, 300],
    [2025, "mfj", 450, 280, 580],
    [2025, "mfj", 450, 450, 600],
    [2026, "single", 300, 0, 300],
    [2026, "single", 350, 0, 350],
    [2026, "single", 450, 0, 350],
    [2026, "single", 100, 500, 100],
    [2026, "mfj", 500, 500, 700],
    [2026, "mfj", 500, 100, 450],
    [2026, "mfs", 400, 0, 350],
  ];

  it.each(rows)("%i %s expenses %i/%i deduct %d", (year, status, primary, spouse, expected) => {
    const federal = run(
      wageReturn(year, status, 50_000, { educatorExpenses: { primaryExpensesCents: usd(primary), spouseExpensesCents: usd(spouse) } }),
    ).federal;
    expect(federal.individualBreaks?.educatorExpenses?.deductionCents).toBe(usd(expected));
    expect(federal.agiCents).toBe(usd(50_000) - usd(expected));
  });

  it("gives nothing to an ineligible educator and keeps the eligible spouse's deduction", () => {
    const educatorExpenses = { primaryExpensesCents: usd(500), spouseExpensesCents: usd(200), primaryEligibleEducator: false };
    const federal = run(wageReturn(2025, "mfj", 90_000, { educatorExpenses })).federal;
    expect(federal.individualBreaks?.educatorExpenses).toMatchObject({
      primaryDeductionCents: 0,
      spouseDeductionCents: usd(200),
      deductionCents: usd(200),
    });
  });
});

describe.each([
  ["qualified tips, IRC 224 (P.L. 119-21 sec. 70201)", "qualifiedTipsCents", "tipsDeductionCents", tipsRows],
  ["qualified overtime, IRC 225 (P.L. 119-21 sec. 70202)", "qualifiedOvertimeCents", "overtimeDeductionCents", overtimeRows],
  ["passenger vehicle loan interest, IRC 163(h)(4)", "qualifiedAutoLoanInterestCents", "autoLoanInterestDeductionCents", autoLoanRows],
] as const)("%s", (_label, claimKey, resultKey, rows) => {
  it.each(rows)("%i %s AGI %i claiming %i deducts %d", (year, status, agi, claimed, expected) => {
    const out = obbbOf(year, status, agi, { [claimKey]: usd(claimed) });
    expect(out[resultKey]).toBe(usd(expected));
    expect(out.totalDeductionCents).toBe(usd(expected));
  });
});
