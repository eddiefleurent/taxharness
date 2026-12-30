import { describe, expect, it } from "vitest";
import { MN_M1_FIELDS, mapMnM1Fields } from "../../src/export/states/wi-mn-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";
import { makeDependent } from "../helpers/state-wage-return.js";

function w2(owner: "primary" | "spouse", wagesCents: number, state: string) {
  return { id: `w-${owner}`, owner, employer: "Synthetic Employer", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function lineCents(result: ReturnType<typeof calculateReturn>, id: string): number {
  return result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
}

function maReturn(status: "single" | "hoh" | "mfj", wagesDollars: number, dependents: number): TaxReturnInputDraft {
  const deps = Array.from({ length: dependents }, (_, index) => ({ ...makeDependent(true), id: `dep-${index}`, age: 8 }));
  return {
    taxYear: 2025,
    state: "MA",
    filingStatus: status,
    roundingMode: "cents",
    w2s: [w2("primary", d(wagesDollars), "MA")],
    ...(dependents > 0 ? { federalDependentCredits: { primaryTin: "work_ssn", dependents: deps } } : {}),
  };
}

function mnReturn(
  taxYear: TaxYear,
  primaryWagesDollars: number,
  spouseWagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    state: "MN",
    filingStatus: "mfj",
    roundingMode: "cents",
    w2s: [w2("primary", d(primaryWagesDollars), "MN"), ...(spouseWagesDollars > 0 ? [w2("spouse", d(spouseWagesDollars), "MN")] : [])],
    ...extra,
  };
}

describe("State tax round 4 audit fixes", () => {
  it("property: Ohio 2025 and 2026 base tax constants match ORC 5747.02(A)(3)", () => {
    runProperty({
      name: "OH_2025_2026_BASE_CONSTANTS",
      runs: 24,
      baseSeed: 0x4f48_5242,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2025, 2026] as const), wagesDollars: rng.int(35_000, 90_000) }),
      check: ({ taxYear, wagesDollars }) => {
        const result = calculateReturn({
          taxYear,
          state: "OH",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [w2("primary", d(wagesDollars), "OH")],
        });
        const exemption = wagesDollars <= 40_000 ? d(2_400) : wagesDollars <= 80_000 ? d(2_150) : d(1_900);
        const taxableCents = d(wagesDollars) - exemption;
        const baseCents = taxYear === 2025 ? 34_200 : 33_200;
        const expectedTaxCents = baseCents + Math.floor(((taxableCents - d(26_050)) * 275 + 5_000) / 10_000);
        expect(result.state.taxableIncomeCents).toBe(taxableCents);
        expect(result.state.totalTaxCents).toBe(expectedTaxCents);
        expect(result.invariants).toEqual([]);
      },
    });
    expect(
      calculateReturn({ taxYear: 2025, state: "OH", filingStatus: "single", roundingMode: "cents", w2s: [w2("primary", d(50_000), "OH")] })
        .state.totalTaxCents,
    ).toBe(94_150);
    expect(
      calculateReturn({ taxYear: 2026, state: "OH", filingStatus: "single", roundingMode: "cents", w2s: [w2("primary", d(50_000), "OH")] })
        .state.totalTaxCents,
    ).toBe(93_150);
  });

  it("property: Massachusetts No Tax Status and Limited Income Credit add dependent thresholds for HoH and MFJ only", () => {
    runProperty({
      name: "MA_NTS_LIC_DEPENDENT_ADDONS",
      runs: 24,
      baseSeed: 0x4d41_4e54,
      generate: (rng: SeededRng) => ({ status: rng.pick(["hoh", "mfj"] as const), dependents: rng.int(1, 3), atLimit: rng.bool() }),
      check: ({ status, dependents, atLimit }) => {
        const baseNts = status === "hoh" ? 14_400 : 16_400;
        const baseLicCeiling = status === "hoh" ? 25_200 : 28_700;
        const ntsThreshold = baseNts + dependents * 1_000;
        const licCeiling = baseLicCeiling + dependents * 1_750;
        const wagesDollars = atLimit ? ntsThreshold : ntsThreshold + 1_000;
        expect(wagesDollars).toBeLessThanOrEqual(licCeiling);
        const result = calculateReturn(maReturn(status, wagesDollars, dependents));
        if (atLimit) {
          expect(result.state.totalTaxCents).toBe(0);
        } else {
          const expectedCapCents = Math.floor((d(1_000) * 100_000 + 500_000) / 1_000_000);
          expect(result.state.totalTaxCents).toBe(expectedCapCents);
        }
      },
    });
    expect(calculateReturn(maReturn("hoh", 15_500, 0)).state.totalTaxCents).toBe(11_000);
    expect(calculateReturn(maReturn("hoh", 16_400, 2)).state.totalTaxCents).toBe(0);
    expect(calculateReturn(maReturn("mfj", 20_000, 0)).state.totalTaxCents).toBe(36_000);
    expect(calculateReturn(maReturn("mfj", 20_000, 1)).state.totalTaxCents).toBe(26_000);
    expect(calculateReturn(maReturn("single", 9_000, 0)).state.totalTaxCents).toBe(10_000);
    expect(calculateReturn(maReturn("single", 9_000, 1)).state.totalTaxCents).toBe(10_000);
  });

  it("property: Minnesota Marriage Credit uses Schedule M1MA line 5 income components and official Part 1/Part 2 schedules", () => {
    const creditOf = (input: TaxReturnInputDraft): number => {
      const result = calculateReturn(input);
      return lineCents(result, "10") - result.state.totalTaxCents;
    };
    expect(creditOf(mnReturn(2024, 62_150, 39_000))).toBe(14_200);
    expect(creditOf(mnReturn(2022, 41_900, 26_000))).toBe(1_600);
    expect(creditOf(mnReturn(2026, 80_000, 31_000))).toBe(1_200);
    const spousePension = mnReturn(2024, 60_000, 0, {
      form1099Rs: [
        {
          id: "spouse-pension",
          payer: "Synthetic Pension Trust",
          owner: "spouse",
          box1GrossDistributionCents: d(40_000),
          box2aTaxableAmountCents: d(40_000),
          box7DistributionCode: "7",
        },
      ],
    });
    const spouseWages = mnReturn(2024, 60_000, 40_000);
    const pensionResult = calculateReturn(spousePension);
    expect(mapMnM1Fields(spousePension, pensionResult.state, pensionResult).text[MN_M1_FIELDS.nonrefundableCredits]).toBe("171");
    const wagesResult = calculateReturn(spouseWages);
    expect(pensionResult.state.totalTaxCents).toBe(wagesResult.state.totalTaxCents);
    expect(lineCents(pensionResult, "10") - pensionResult.state.totalTaxCents).toBe(17_100);
    const spouseSelfEmployed = mnReturn(2025, 80_000, 0, { scheduleCNetProfitCents: d(32_000), scheduleCOwner: "spouse" });
    const selfEmployedResult = calculateReturn(spouseSelfEmployed);
    expect(lineCents(selfEmployedResult, "10") - selfEmployedResult.state.totalTaxCents).toBe(0);
    const spouseSocialSecurity = mnReturn(2025, 80_000, 20_000, { ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "spouse" }] });
    const ssResult = calculateReturn(spouseSocialSecurity);
    expect(lineCents(ssResult, "10") - ssResult.state.totalTaxCents).toBeGreaterThan(0);
    const caps: Record<TaxYear, number> = { 2022: 159_600, 2023: 171_000, 2024: 180_100, 2025: 185_100, 2026: 189_400 };
    runProperty({
      name: "MN_M1MA_THRESHOLD_AND_CAP_BOUNDS",
      runs: 30,
      baseSeed: 0x4d4e_4d41,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        primaryWagesDollars: rng.int(20_000, 220_000),
        spouseWagesDollars: rng.int(20_000, 220_000),
      }),
      check: ({ taxYear, primaryWagesDollars, spouseWagesDollars }) => {
        const result = calculateReturn(mnReturn(taxYear, primaryWagesDollars, spouseWagesDollars));
        const creditCents = lineCents(result, "10") - result.state.totalTaxCents;
        const minSpouse = taxYear === 2022 ? 26_000 : taxYear <= 2024 ? 28_000 : 31_000;
        const lowerIncome = Math.min(primaryWagesDollars, spouseWagesDollars);
        expect(creditCents).toBeGreaterThanOrEqual(0);
        expect(creditCents).toBeLessThanOrEqual(caps[taxYear]);
        if (lowerIncome < minSpouse) expect(creditCents).toBe(0);
      },
    });
  });

  it("property: New York 2022-2025 IT-216 limitation table and qualifying-person care caps", () => {
    for (const taxYear of [2022, 2023, 2024, 2025] as const) {
      const careReturn = (wagesDollars: number, persons: number, expensesDollars: number): TaxReturnInputDraft => ({
        taxYear,
        state: "NY",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [w2("primary", d(wagesDollars), "NY")],
        dependentCareExpensesCents: d(expensesDollars),
        dependentCareQualifyingPersons: persons,
      });
      expect(lineCents(calculateReturn(careReturn(50_000, 3, 7_500)), "64")).toBe(150_000);
      expect(lineCents(calculateReturn(careReturn(50_000, 4, 8_500)), "64")).toBe(170_000);
      expect(lineCents(calculateReturn(careReturn(50_000, 5, 9_000)), "64")).toBe(180_000);
      expect(lineCents(calculateReturn(careReturn(30_000, 1, 3_000)), "64")).toBe(86_427);
      expect(lineCents(calculateReturn(careReturn(30_000, 3, 7_500)), "64")).toBe(216_068);
    }
  });

  it("property: New York 2026 Tax Law 606(c-2) standalone refundable child and dependent care credit", () => {
    const careReturn = (
      wagesDollars: number,
      persons: number,
      expensesDollars: number,
      extra: Partial<TaxReturnInputDraft> = {},
    ): TaxReturnInputDraft => ({
      taxYear: 2026,
      state: "NY",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(wagesDollars), "NY")],
      dependentCareExpensesCents: d(expensesDollars),
      dependentCareQualifyingPersons: persons,
      ...extra,
    });
    expect(lineCents(calculateReturn(careReturn(100_000, 2, 6_000)), "64")).toBe(202_500);
    expect(lineCents(calculateReturn(careReturn(300_000, 5, 9_000)), "64")).toBe(36_000);
    expect(lineCents(calculateReturn(careReturn(2_000, 1, 3_000)), "64")).toBe(110_000);
    expect(lineCents(calculateReturn(careReturn(750_999, 1, 3_000)), "64")).toBe(12_000);
    expect(lineCents(calculateReturn(careReturn(751_000, 1, 3_000)), "64")).toBe(10_000);
    runProperty({
      name: "NY_2026_CDCC_HIGH_INCOME_REDUCTION",
      runs: 20,
      baseSeed: 0x4e59_3236,
      generate: (rng: SeededRng) => ({ wagesDollars: rng.int(730_000, 760_000) }),
      check: ({ wagesDollars }) => {
        const creditCents = lineCents(calculateReturn(careReturn(wagesDollars, 1, 3_000)), "64");
        const excessThousands = Math.floor(Math.max(0, wagesDollars - 750_000) / 1_000);
        expect(creditCents).toBe(Math.max(0, 12_000 - excessThousands * 2_000));
      },
    });
    const fullYear = calculateReturn(careReturn(100_000, 2, 6_000));
    expect(fullYear.state.refundableCreditsCents).toBe(lineCents(fullYear, "64"));
    expect(fullYear.invariants).toEqual([]);
    for (const residency of ["part_year", "nonresident"] as const) {
      const entry = { state: "NY" as const, residency, apportionmentRatio: 0.5 };
      const bare = calculateReturn(careReturn(100_000, 0, 0, { partYearStates: [entry] }));
      const withCare = calculateReturn(careReturn(100_000, 2, 6_000, { partYearStates: [entry] }));
      expect(withCare.state.totalTaxCents).toBe(bare.state.totalTaxCents);
      expect(withCare.state.refundableCreditsCents ?? 0).toBe(0);
      const row = withCare.stateReturns?.[0];
      expect(row?.refundableCreditsCents ?? 0).toBe(0);
      expect(row?.lines.some((entryLine) => entryLine.line === "64" && entryLine.amountCents > 0)).toBe(false);
    }
    const nycInput = careReturn(20_000, 1, 3_000, {
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ ...makeDependent(true), age: 2 }] },
      nyLocalResidency: { nycFullYearResident: true },
    });
    const withoutNyc = { ...nycInput, nyLocalResidency: undefined };
    const withNycResult = calculateReturn(nycInput);
    const withoutNycResult = calculateReturn(withoutNyc);
    expect(lineCents(withoutNycResult, "64")).toBe(161_250);
    expect(lineCents(withNycResult, "64")).toBe(282_188);
    expect(lineCents(withNycResult, "64") - lineCents(withoutNycResult, "64")).toBe(120_938);
    expect(withNycResult.invariants).toEqual([]);
  });
});
