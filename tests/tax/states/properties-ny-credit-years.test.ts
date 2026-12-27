import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;
type Result = ReturnType<typeof calculateReturn>;

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);

function ny(taxYear: TaxYear, wages: number, extra: Extra = {}): Result {
  return calculateReturn({
    taxYear,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
    ...extra,
  });
}

const line = (result: Result, key: string) => (result.state.lines.find((row) => row.line === key)?.amountCents ?? 0) / 100;
const warns = (result: Result, code: string) => result.state.warnings.some((warning) => warning.code === code);

describe("New York City rate schedule at $65,000 and above", () => {
  it("rounds the printed schedule once", () => {
    expect(line(ny(2025, 79_375, { nyLocalResidency: { nycFullYearResident: true } }), "47a")).toBe(2_641);
  });

  it("matches the printed single row for every whole-dollar amount tried", () => {
    runProperty({
      name: "NYC_SCHEDULE_ONE_ROUNDING",
      runs: 80,
      baseSeed: 0x4759_0001,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), taxable: rng.int(65_000, 400_000) }),
      check: ({ taxYear, taxable }) => {
        const result = ny(taxYear, taxable + 8_000, { nyLocalResidency: { nycFullYearResident: true } });
        const taxMicros = BigInt(taxable - 50_000) * 38_760n;
        expect(line(result, "47a")).toBe(1_813 + Number((taxMicros + 500_000n) / 1_000_000n));
      },
    });
  });
});

describe("Form IT-119 STAR credit underpayment", () => {
  it.each([2022, 2023, 2024, 2025] as const)("is refunded on line 71 for %i", (taxYear) => {
    const base = ny(taxYear, 50_000);
    const claimed = ny(taxYear, 50_000, { nyStarCreditCents: 45_600 });
    expect(line(claimed, "71")).toBe(456);
    expect(base.state.amountOwedCents - claimed.state.amountOwedCents).toBe(45_600);
    expect(warns(claimed, "NY_STAR_CREDIT_NOT_ON_RETURN")).toBe(false);
  });

  it("is left out of a 2026 return, with a warning, because the form was discontinued", () => {
    const base = ny(2026, 50_000);
    const claimed = ny(2026, 50_000, { nyStarCreditCents: 45_600 });
    expect(line(claimed, "71")).toBe(0);
    expect(claimed.state.amountOwedCents).toBe(base.state.amountOwedCents);
    expect(warns(claimed, "NY_STAR_CREDIT_NOT_ON_RETURN")).toBe(true);
    expect(warns(base, "NY_STAR_CREDIT_NOT_ON_RETURN")).toBe(false);
  });
});

describe("Form IT-214 before 2025", () => {
  const claim: Extra = {
    nyRealPropertyTaxCredit: { tenure: "renter", rentPaidCents: 480_000, monthsRentPaid: 12, occupiedSixMonthsOrMore: true },
  };

  it.each([2022, 2023, 2024] as const)("says that the %i credit is not calculated", (taxYear) => {
    const result = ny(taxYear, 9_000, claim);
    expect(line(result, "67")).toBe(0);
    expect(warns(result, "NY_IT214_PRE_2025_MANUAL")).toBe(true);
    expect(warns(ny(taxYear, 9_000), "NY_IT214_PRE_2025_MANUAL")).toBe(false);
  });

  it("does not warn for a year whose credit is calculated", () => {
    expect(line(ny(2025, 9_000, claim), "67")).toBe(70);
    expect(warns(ny(2025, 9_000, claim), "NY_IT214_PRE_2025_MANUAL")).toBe(false);
  });
});

describe("part-year New York City resident credits use resident-period income", () => {
  const family = (residency: TaxReturnInputDraft["nyLocalResidency"], careDollars = 0): Extra => ({
    filingStatus: "hoh",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ age: 2, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    },
    earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
    dependentCareExpensesCents: careDollars * 100,
    dependentCareQualifyingPersons: careDollars > 0 ? 1 : 0,
    nyLocalResidency: residency,
  });

  it("prorates the earned income credit by New York income earned in the city (Form IT-215, Worksheet C, line 8)", () => {
    runProperty({
      name: "NYC_PART_YEAR_EIC_INCOME_RATIO",
      runs: 40,
      baseSeed: 0x4759_0002,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(12_000, 38_000), percent: rng.int(0, 110) }),
      check: ({ taxYear, wages, percent }) => {
        const cityIncome = Math.floor((wages * percent) / 100);
        const full = ny(taxYear, wages, family({ nycFullYearResident: true }));
        const part = ny(
          taxYear,
          wages,
          family({ nycPartYearResident: true, nycMonthsResident: 2, nycPartYearNyAgiCents: cityIncome * 100 }),
        );
        const ratio = halfUp((Math.min(cityIncome, wages) / wages) * 10_000) / 10_000;
        expect(line(part, "70")).toBe(halfUp(line(full, "70") * ratio));
      },
    });
  });

  it("gives the whole earned income credit when a loss outside the city leaves no full-year income", () => {
    const loss: Extra = { priorShortTermLossCarryforwardCents: 300_000 };
    const full = ny(2025, 2_900, { ...family({ nycFullYearResident: true }), ...loss });
    const partWith = (cityIncomeCents: number) =>
      ny(2025, 2_900, { ...family({ nycPartYearResident: true, nycMonthsResident: 6, nycPartYearNyAgiCents: cityIncomeCents }), ...loss });
    expect(full.federal.agiCents).toBe(-10_000);
    expect(line(full, "70")).toBeGreaterThan(0);
    expect(line(partWith(100_000), "70")).toBe(line(full, "70"));
    expect(line(partWith(-100_000), "70")).toBe(0);
  });

  it("prorates the leftover child care credit by federal income earned in the city (Form IT-216, line 26)", () => {
    const wages = 27_401;
    const byMonths = ny(2025, wages, family({ nycPartYearResident: true, nycMonthsResident: 6 }, 3_000));
    const byIncome = ny(
      2025,
      wages,
      family({ nycPartYearResident: true, nycMonthsResident: 6, nycPartYearFederalAgiCents: 2_055_075 }, 3_000),
    );
    expect(line(byMonths, "64") - line(byIncome, "64")).toBe(halfUp(106 * 0.5) - halfUp(106 * 0.75));
  });
});
