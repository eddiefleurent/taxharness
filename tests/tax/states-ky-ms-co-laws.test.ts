import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { kyModifiedGrossIncomeCents } from "../../src/tax/states/jurisdictions/ky.js";
import { runProperty } from "../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const pensionR = (id: string, owner: "primary" | "spouse", cents: number, code = "7", recipientUnderAge59Half?: boolean) => ({
  id,
  payer: "Pension",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: code,
  iraSepSimple: false,
  ...(recipientUnderAge59Half !== undefined ? { recipientUnderAge59Half } : {}),
});

const scheduleA = (overrides: Partial<NonNullable<TaxReturnInputDraft["scheduleA"]>>) => ({
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 0,
  realEstateTaxesCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
  ...overrides,
});

const childDep = (age: number) => ({ age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

function draft(state: StateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

type Result = ReturnType<typeof calculateReturn>;
const labelLine = (result: Result, fragment: string) =>
  result.state.lines.find((row) => row.label.toLowerCase().includes(fragment.toLowerCase()))?.amountCents;
const codes = (items: readonly { code: string }[] | undefined) => (items ?? []).map((item) => item.code);
const muniInt = (cents: number) => ({
  id: "i",
  payer: "Bank",
  box1InterestCents: 0,
  box3UsTreasuryInterestCents: 0,
  box8TaxExemptInterestCents: cents,
});

describe("CO MFS zero-standard addback and deduction addback interaction", () => {
  const coItemized = (filingStatus: "single" | "mfs", spouseItemizes = false): Result =>
    calculateReturn(
      draft("CO", 2025, {
        filingStatus,
        spouseItemizes,
        w2s: [w2("p", "primary", d(100_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(8_000), mortgageInterestCents: d(12_000) }),
      }),
    );

  it("MFS measures excess over $0 only when spouse itemizes, and over $15,750 otherwise", () => {
    expect(labelLine(coItemized("single"), "state income tax addback")).toBe(d(20_000) - d(15_750));
    expect(labelLine(coItemized("mfs", false), "state income tax addback")).toBe(d(20_000) - d(15_750));
    expect(labelLine(coItemized("mfs", true), "state income tax addback")).toBe(d(8_000));
  });

  it("state income tax addback reduces the high-income federal deduction addback dollar for dollar", () => {
    const result = calculateReturn(
      draft("CO", 2025, {
        w2s: [w2("p", "primary", d(350_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(8_000), mortgageInterestCents: d(30_000) }),
      }),
    );
    expect(labelLine(result, "state income tax addback")).toBe(d(8_000));
    expect(labelLine(result, "Federal deduction addback")).toBe(d(38_000) - d(12_000) - d(8_000));
    const ids = result.state.lines.map((row) => row.line);
    expect(new Set(ids).size).toBe(ids.length);
    expect(labelLine(result, "U.S. obligation")).toBe(0);
    expect(result.state.lines.find((row) => row.label.includes("state income tax addback"))?.line).not.toBe("2");
  });
});

describe("KY MGI negative federal AGI floor", () => {
  it("floors federal AGI at zero before adding tax-exempt interest", () => {
    expect(kyModifiedGrossIncomeCents(d(-2_000), d(3_000), 0)).toBe(d(3_000));
    expect(kyModifiedGrossIncomeCents(d(-2_000), d(3_000), d(5_000))).toBe(d(5_000));
    expect(kyModifiedGrossIncomeCents(d(10_000), d(3_000), d(5_000))).toBe(d(13_000));
  });

  it("negative-AGI return with muni interest still computes and warns", () => {
    const result = calculateReturn(draft("KY", 2025, { scheduleCNetProfitCents: d(-2_000), form1099Ints: [muniInt(d(3_000))] }));
    expect(result.federal.agiCents).toBe(d(-2_000));
    expect(codes(result.state.warnings)).toContain("KY_MGI_MUNICIPAL_BOND_REVIEW");
    expect(result.state.totalTaxCents).toBe(0);
  });
});

describe("MS checkbox-only 65-or-older fallback", () => {
  it("primary checkbox maps to age 65 for the retirement subtraction and ignores early-distribution status", () => {
    const result = calculateReturn(
      draft("MS", 2025, { obbbDeductions: { primaryAge65OrOlder: true }, form1099Rs: [pensionR("r", "primary", d(20_000), "1", true)] }),
    );
    expect(labelLine(result, "retirement income subtraction")).toBe(d(20_000));
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("spouse checkbox maps to age 65 on a joint return", () => {
    const result = calculateReturn(
      draft("MS", 2025, {
        filingStatus: "mfj",
        obbbDeductions: { spouseAge65OrOlder: true },
        w2s: [w2("p", "primary", d(10_000))],
        form1099Rs: [pensionR("r", "spouse", d(20_000), "1", true)],
      }),
    );
    expect(labelLine(result, "retirement income subtraction")).toBe(d(20_000));
  });
});

describe("observable property laws for NM, CO, VA, MS and KY", () => {
  it("NM centenarian exemption: 100% for single/MFS/both spouses, half for one joint spouse", () => {
    runProperty({
      name: "NM centenarian tax zero and MFS full exemption",
      runs: 24,
      baseSeed: 0x4e4d_0101,
      generate: (rng) => ({ wagesDollars: rng.int(5_000, 60_000), mode: rng.int(0, 3) }),
      check: ({ wagesDollars, mode }) => {
        const wages = d(wagesDollars);
        const cases = [
          draft("NM", 2025, { primaryAge: 100, w2s: [w2("p", "primary", wages)] }),
          draft("NM", 2025, { filingStatus: "mfs", primaryAge: 100, w2s: [w2("p", "primary", wages)] }),
          draft("NM", 2025, { filingStatus: "mfj", primaryAge: 100, spouseAge: 70, w2s: [w2("p", "primary", wages)] }),
          draft("NM", 2025, { filingStatus: "mfj", primaryAge: 100, spouseAge: 101, w2s: [w2("p", "primary", wages)] }),
        ];
        const result = calculateReturn(cases[mode]!);
        const exemption = result.state.lines.find((row) => row.label.toLowerCase().includes("age 100 or older"))?.amountCents ?? 0;
        if (mode === 2) {
          expect(exemption).toBe(wages / 2);
        } else {
          expect(exemption).toBe(wages);
          expect(result.state.totalTaxCents).toBe(0);
        }
      },
    });
  });

  it("CO state income tax addback stays within state tax paid and the federal deduction", () => {
    runProperty({
      name: "CO addback bounds",
      runs: 24,
      baseSeed: 0x434f_0101,
      generate: (rng) => ({
        wagesDollars: rng.int(80_000, 200_000),
        stateTaxDollars: rng.int(0, 15_000),
        mortgageDollars: rng.int(15_000, 40_000),
      }),
      check: ({ wagesDollars, stateTaxDollars, mortgageDollars }) => {
        const result = calculateReturn(
          draft("CO", 2025, {
            w2s: [w2("p", "primary", d(wagesDollars))],
            scheduleA: scheduleA({ stateAndLocalTaxesCents: d(stateTaxDollars), mortgageInterestCents: d(mortgageDollars) }),
          }),
        );
        const addback = labelLine(result, "state income tax addback") ?? 0;
        expect(addback).toBeGreaterThanOrEqual(0);
        expect(addback).toBeLessThanOrEqual(d(stateTaxDollars));
        expect(addback).toBeLessThanOrEqual(result.federal.deductionCents);
        if (addback > 0) expect(result.federal.deductionUsed).toBe("itemized");
      },
    });
  });

  it("VA part-year refundable EITC credit never exceeds 20% of the federal EITC", () => {
    runProperty({
      name: "VA part-year EITC credit cap",
      runs: 24,
      baseSeed: 0x5641_0101,
      generate: (rng) => ({ wagesDollars: rng.int(6_000, 24_000) }),
      check: ({ wagesDollars }) => {
        const result = calculateReturn(
          draft("VA", 2025, {
            roundingMode: "wholeDollar",
            w2s: [w2("p", "primary", d(wagesDollars))],
            earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
            federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6)] },
            partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(wagesDollars) }],
          }),
        );
        const row = result.stateReturns?.[0] ?? result.state;
        const credit = row.lines.find((line) => line.line === "23")?.amountCents ?? 0;
        const maxVeitc = Math.round(((result.federal.earnedIncomeCreditCents ?? 0) * 20) / 100) + 100;
        expect(credit).toBeLessThanOrEqual(maxVeitc);
        expect(row.refundableCreditsCents ?? 0).toBeLessThanOrEqual(maxVeitc);
        expect(row.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("MS early distributions are excluded from the retirement subtraction while normal distributions are not", () => {
    runProperty({
      name: "MS early distribution exclusion",
      runs: 24,
      baseSeed: 0x4d53_0101,
      generate: (rng) => ({ pensionDollars: rng.int(5_000, 30_000), age: rng.int(60, 60) }),
      check: ({ pensionDollars, age }) => {
        const early = calculateReturn(
          draft("MS", 2025, { primaryAge: age, form1099Rs: [pensionR("r", "primary", d(pensionDollars), "1", true)] }),
        );
        const normal = calculateReturn(
          draft("MS", 2025, { primaryAge: age, form1099Rs: [pensionR("r", "primary", d(pensionDollars), "7")] }),
        );
        expect(labelLine(early, "retirement income subtraction")).toBeUndefined();
        expect(labelLine(normal, "retirement income subtraction")).toBe(d(pensionDollars));
        expect(early.state.totalTaxCents).toBeGreaterThanOrEqual(normal.state.totalTaxCents);
      },
    });
  });

  it("KY tax is monotone nondecreasing as tax-exempt interest raises MGI", () => {
    runProperty({
      name: "KY family size and MGI monotonicity",
      runs: 16,
      baseSeed: 0x4b59_0101,
      generate: (rng) => ({ wagesDollars: rng.int(10_000, 30_000) }),
      check: ({ wagesDollars }) => {
        const taxes = [0, 3_000, 6_000, 12_000, 20_000].map(
          (muniDollars) =>
            calculateReturn(
              draft("KY", 2025, {
                w2s: [w2("p", "primary", d(wagesDollars))],
                form1099Ints: muniDollars > 0 ? [muniInt(d(muniDollars))] : [],
              }),
            ).state.totalTaxCents,
        );
        for (let index = 1; index < taxes.length; index += 1) {
          expect(taxes[index]!).toBeGreaterThanOrEqual(taxes[index - 1]!);
        }
      },
    });
  });
});
