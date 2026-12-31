import { describe, expect, it } from "vitest";
import type { FilingStatus, StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { filingReadiness } from "../../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

const usd = (dollars: number) => dollars * 100;
const w2 = (dollars: number, state: StateResidency["state"]) => [
  {
    id: "w1",
    owner: "primary" as const,
    employer: "Synthetic Employer",
    state,
    box1WagesCents: usd(dollars),
    box2FedWithheldCents: usd(Math.floor(dollars * 0.2)),
    box16StateWagesCents: usd(dollars),
    box17StateWithheldCents: usd(Math.floor(dollars * 0.06)),
  },
];
const pension = (dollars: number) => [
  {
    id: "r1",
    payer: "Synthetic Pension",
    box1GrossDistributionCents: usd(dollars),
    box2aTaxableAmountCents: usd(dollars),
    box4FedWithheldCents: usd(Math.floor(dollars * 0.1)),
  },
];
const ssa = (dollars: number) => [{ id: "s1", recipient: "primary" as const, box5NetBenefitsCents: usd(dollars) }];
const muni = (dollars: number) => [
  { id: "i1", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: usd(dollars), box8BondState: "HOME" },
];
const readyRoster = { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [] };
const hasCode = (draft: TaxReturnInputDraft, code: string): boolean => {
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  const stateWarnings = result.stateReturns?.flatMap((row) => row.warnings) ?? result.state.warnings;
  return stateWarnings.some((warning) => warning.code === code);
};
const withResidency = (
  state: StateResidency["state"],
  other: StateResidency["state"],
  residency: "full_year" | "part_year" | "nonresident",
  extra: Partial<StateResidency> = {},
): Pick<TaxReturnInputDraft, "state" | "partYearStates"> => {
  if (residency === "full_year") return { state };
  if (residency === "nonresident") {
    return {
      state: other,
      partYearStates: [
        { state: other, residency: "full_year" },
        { state, residency: "nonresident", apportionmentRatio: 0.5, ...extra },
      ],
    };
  }
  return {
    state,
    partYearStates: [
      { state, residency: "part_year", apportionmentRatio: 0.5, ...extra },
      { state: other, residency: "part_year", apportionmentRatio: 0.5 },
    ],
  };
};

describe("OR retirement income credit (code 811, ORS 316.157)", () => {
  it("warns only when age >= 62, taxable retirement > 0, tax > 0, household < $22.5k/$45k, and SS < $7.5k/$15k", () => {
    runProperty({
      name: "or-credit-811-advisory",
      runs: 120,
      baseSeed: 20261241,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        age: rng.pick([61, 62, 65, 72]),
        pensionDollars: rng.pick([0, 12_000, 19_000, 22_000, 35_000, 46_000]),
        ssDollars: rng.pick([0, 5_000, 7_500, 12_000, 15_000]),
        muniDollars: rng.pick([0, 2_000, 12_000]),
      }),
      check: ({ taxYear, status, age, pensionDollars, ssDollars, muniDollars }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          state: "OR",
          filingStatus: status,
          roundingMode: "cents",
          primaryAge: age,
          ...(status === "mfj" ? { spouseAge: 60 } : {}),
          form1099Rs: pensionDollars > 0 ? pension(pensionDollars) : [],
          ssa1099s: ssDollars > 0 ? ssa(ssDollars) : [],
          form1099Ints: muniDollars > 0 ? muni(muniDollars) : [],
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        const householdLimit = status === "mfj" ? 45_000 : 22_500;
        const ssLimit = status === "mfj" ? 15_000 : 7_500;
        const expected =
          age >= 62 &&
          pensionDollars > 0 &&
          result.state.totalTaxCents > 0 &&
          pensionDollars + muniDollars < householdLimit &&
          ssDollars < ssLimit;
        expect(result.state.warnings.some((w) => w.code === "OR_RETIREMENT_INCOME_CREDIT_REVIEW")).toBe(expected);
      },
    });
  });

  it("includes positive-tax part-year/nonresident OR returns and drops the warning when apportioned OR tax is zero", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      primaryAge: 64,
      form1099Rs: pension(18_000),
      federalDependentCredits: readyRoster,
      ...withResidency("OR", "WA", "nonresident"),
    };
    const positiveNr = calculateReturn(base);
    expect(
      positiveNr.stateReturns?.find((r) => r.code === "OR")?.warnings.some((w) => w.code === "OR_RETIREMENT_INCOME_CREDIT_REVIEW"),
    ).toBe(true);
    expect(filingReadiness(base, positiveNr).status).toBe("ready");
    const zeroNrDraft: TaxReturnInputDraft = { ...base, ...withResidency("OR", "WA", "nonresident", { apportionmentRatio: 0 }) };
    expect(hasCode(zeroNrDraft, "OR_RETIREMENT_INCOME_CREDIT_REVIEW")).toBe(false);
  });
});

describe("Property tax relief advisory warnings (ME, WV, RI, MO, MT, MA)", () => {
  it("ME: warns for full-year and part-year residents (not MFS or nonresident) within 2022–2026 PTFC income limits", () => {
    const meLimit = (year: TaxYear, status: FilingStatus, senior: boolean) => {
      if (year === 2022) return status === "single" ? 55_000 : 86_250;
      if (year === 2023) return status === "single" ? 57_500 : 92_500;
      if (year === 2024) return senior ? 100_000 : status === "single" ? 61_250 : 97_500;
      if (year === 2025) return senior ? 102_500 : status === "single" ? 63_750 : 101_250;
      return senior ? 105_000 : status === "single" ? 65_000 : 103_750;
    };
    runProperty({
      name: "me-ptfc-advisory",
      runs: 120,
      baseSeed: 20261242,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        age: rng.pick([40, 65]),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        wageDollars: rng.pick([54_000, 58_000, 62_000, 66_000, 95_000, 102_000, 106_000]),
      }),
      check: ({ taxYear, status, age, residency, wageDollars }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status,
          roundingMode: "cents",
          primaryAge: age,
          w2s: w2(wageDollars, "ME"),
          ...withResidency("ME", "NH", residency),
        };
        const expected = residency !== "nonresident" && status !== "mfs" && wageDollars <= meLimit(taxYear, status, age >= 65);
        expect(hasCode(draft, "ME_PROPERTY_TAX_FAIRNESS_CREDIT_REVIEW")).toBe(expected);
      },
    });
  });

  it("WV: warns for residents at or below 300% of federal poverty guidelines and never for nonresidents", () => {
    const fpgBase: Record<TaxYear, readonly [number, number]> = {
      2022: [13_590, 4_720],
      2023: [14_580, 5_140],
      2024: [15_060, 5_380],
      2025: [15_650, 5_500],
      2026: [15_960, 5_680],
    };
    runProperty({
      name: "wv-heptc-advisory",
      runs: 100,
      baseSeed: 20261243,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        deps: rng.int(0, 2),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        deltaDollars: rng.pick([-500, 0, 1, 5_000]),
      }),
      check: ({ taxYear, status, deps, residency, deltaDollars }) => {
        const [base1, perExtra] = fpgBase[taxYear];
        const size = (status === "mfj" ? 2 : 1) + deps;
        const limit = (base1 + perExtra * (size - 1)) * 3;
        const wages = Math.max(0, limit + deltaDollars);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status,
          roundingMode: "cents",
          w2s: w2(wages, "WV"),
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: Array.from({ length: deps }, () => ({ age: 8, qualifyingChildUnder17: true })),
          },
          ...withResidency("WV", "TX", residency),
        };
        expect(hasCode(draft, "WV_PROPERTY_TAX_RELIEF_REVIEW")).toBe(residency !== "nonresident" && wages <= limit);
      },
    });
  });

  it("RI: warns only for full-year residents age 65+ or disabled within 2022–2026 Form RI-1040H income limits", () => {
    const riLimits: Record<TaxYear, number> = { 2022: 35_000, 2023: 37_870, 2024: 39_275, 2025: 40_730, 2026: 41_425 };
    runProperty({
      name: "ri-1040h-advisory",
      runs: 100,
      baseSeed: 20261244,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        age: rng.pick([50, 64, 65]),
        disabled: rng.bool(),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        deltaDollars: rng.pick([-1_000, 0, 1]),
      }),
      check: ({ taxYear, age, disabled, residency, deltaDollars }) => {
        const limit = riLimits[taxYear];
        const wages = limit + deltaDollars;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          primaryAge: age,
          ...(disabled ? { scheduleR: { primaryDisabled: true } } : {}),
          w2s: w2(wages, "RI"),
          ...withResidency("RI", "TX", residency),
        };
        const expected = residency === "full_year" && (age >= 65 || disabled) && wages <= limit;
        expect(hasCode(draft, "RI_PROPERTY_TAX_RELIEF_REVIEW")).toBe(expected);
      },
    });
  });

  it("MO: warns only for full-year residents age 65+, disabled, or QSS age 60+ within 2022–2026 MO-PTC limits", () => {
    runProperty({
      name: "mo-ptc-advisory",
      runs: 120,
      baseSeed: 20261245,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "qss"] as const),
        age: rng.pick([59, 60, 65]),
        residency: rng.pick(["full_year", "part_year"] as const),
        wageDollars: rng.pick([28_000, 30_000, 32_000, 34_000, 42_200, 53_800, 55_000]),
      }),
      check: ({ taxYear, status, age, residency, wageDollars }) => {
        const limit = taxYear === 2026 ? (status === "mfj" ? 53_800 : 42_200) : status === "mfj" ? 34_000 : 30_000;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status === "qss" ? "mfj" : status,
          ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode: "cents",
          primaryAge: age,
          w2s: w2(wageDollars, "MO"),
          ...withResidency("MO", "TX", residency),
        };
        const qualified = age >= 65 || (status === "qss" && age >= 60);
        expect(hasCode(draft, "MO_PROPERTY_TAX_CREDIT_REVIEW")).toBe(residency === "full_year" && qualified && wageDollars <= limit);
      },
    });
  });

  it("MT: warns for age 62+ with >= 9 months MT residency and household income under $45,000", () => {
    runProperty({
      name: "mt-2ec-advisory",
      runs: 100,
      baseSeed: 20261246,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        age: rng.pick([61, 62, 68]),
        months: rng.pick(["full", 10, 9, 8, "nr"] as const),
        wageDollars: rng.pick([30_000, 44_999, 45_000]),
        muniDollars: rng.pick([0, 2_000]),
      }),
      check: ({ taxYear, age, months, wageDollars, muniDollars }) => {
        const residencyFields =
          months === "full"
            ? withResidency("MT", "TX", "full_year")
            : months === "nr"
              ? withResidency("MT", "TX", "nonresident")
              : withResidency("MT", "TX", "part_year", { residentMonths: months });
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          primaryAge: age,
          w2s: w2(wageDollars, "MT"),
          form1099Ints: muniDollars > 0 ? muni(muniDollars) : [],
          ...residencyFields,
        };
        const residencyOk = months === "full" || (typeof months === "number" && months >= 9);
        expect(hasCode(draft, "MT_ELDERLY_HOMEOWNER_RENTER_CREDIT_REVIEW")).toBe(
          residencyOk && age >= 62 && wageDollars + muniDollars < 45_000,
        );
      },
    });
  });

  it("MA: warns for age 65+ full-year/part-year residents (not MFS, not claimable) within 2022–2026 Schedule CB limits", () => {
    const maLimits: Record<TaxYear, Record<"single" | "hoh" | "mfj", number>> = {
      2022: { single: 64_000, hoh: 80_000, mfj: 96_000 },
      2023: { single: 69_000, hoh: 86_000, mfj: 103_000 },
      2024: { single: 72_000, hoh: 91_000, mfj: 109_000 },
      2025: { single: 75_000, hoh: 94_000, mfj: 112_000 },
      2026: { single: 77_000, hoh: 96_000, mfj: 115_000 },
    };
    runProperty({
      name: "ma-schedule-cb-advisory",
      runs: 120,
      baseSeed: 20261247,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "hoh", "mfj", "mfs"] as const),
        age: rng.pick([64, 65]),
        claimable: rng.bool(),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        deltaDollars: rng.pick([-2_000, 0, 2_000]),
      }),
      check: ({ taxYear, status, age, claimable, residency, deltaDollars }) => {
        const limit = status === "mfs" ? 0 : maLimits[taxYear][status];
        const wages = Math.max(20_000, (limit || 60_000) + deltaDollars);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status,
          roundingMode: "cents",
          primaryAge: age,
          primaryClaimable: claimable,
          ...(status === "mfj" ? { spouseClaimable: claimable } : {}),
          w2s: w2(wages, "MA"),
          ...withResidency("MA", "NH", residency, residency === "part_year" ? { residentDays: 180 } : {}),
        };
        const expected = residency !== "nonresident" && status !== "mfs" && !claimable && age >= 65 && wages <= limit;
        expect(hasCode(draft, "MA_SENIOR_CIRCUIT_BREAKER_REVIEW")).toBe(expected);
      },
    });
  });
});

describe("CO senior housing (C.R.S. § 39-22-544) and IN elderly (IC 6-3-3-9) advisory warnings", () => {
  it("CO: warns only in 2022 (<= $75k all statuses) and 2024 (<= $75k / $125k MFJ) for age 65+ residents", () => {
    runProperty({
      name: "co-senior-housing-advisory",
      runs: 120,
      baseSeed: 20261248,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        age: rng.pick([64, 65]),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        wageDollars: rng.pick([50_000, 75_000, 75_001, 125_000, 125_001]),
      }),
      check: ({ taxYear, status, age, residency, wageDollars }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status,
          roundingMode: "cents",
          primaryAge: age,
          w2s: w2(wageDollars, "CO"),
          ...withResidency("CO", "TX", residency),
        };
        const activeYear = taxYear === 2022 || taxYear === 2024;
        const limit = taxYear === 2024 && status === "mfj" ? 125_000 : 75_000;
        expect(hasCode(draft, "CO_SENIOR_HOUSING_CREDIT_REVIEW")).toBe(
          activeYear && residency !== "nonresident" && age >= 65 && wageDollars <= limit,
        );
      },
    });
  });

  it("IN: warns only for age 65+ residents (>= 6 months) with federal AGI under $10,000 and not MFS living together", () => {
    runProperty({
      name: "in-elderly-credit-advisory",
      runs: 120,
      baseSeed: 20261249,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "mfs"] as const),
        mfsLivedApart: rng.pick([true, false, undefined] as const),
        age: rng.pick([64, 65]),
        months: rng.pick(["full", 6, 5, "nr"] as const),
        wageDollars: rng.pick([5_000, 9_999, 10_000]),
      }),
      check: ({ taxYear, status, mfsLivedApart, age, months, wageDollars }) => {
        const residencyFields =
          months === "full"
            ? withResidency("IN", "TX", "full_year")
            : months === "nr"
              ? withResidency("IN", "TX", "nonresident")
              : withResidency("IN", "TX", "part_year", { residentMonths: months });
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: status,
          ...(status === "mfs" && mfsLivedApart !== undefined ? { mfsLivedApartAllYear: mfsLivedApart } : {}),
          inCounty: "Marion",
          roundingMode: "cents",
          primaryAge: age,
          w2s: w2(wageDollars, "IN"),
          ...residencyFields,
        };
        const residencyOk = months === "full" || (typeof months === "number" && months >= 6);
        const statusOk = !(status === "mfs" && mfsLivedApart === false);
        expect(hasCode(draft, "IN_ELDERLY_CREDIT_REVIEW")).toBe(residencyOk && statusOk && age >= 65 && wageDollars < 10_000);
      },
    });
  });

  it("keeps all 9 new credit advisory warnings non-blocking in filingReadiness", () => {
    const scenarios: Array<{ code: string; draft: TaxReturnInputDraft }> = [
      {
        code: "OR_RETIREMENT_INCOME_CREDIT_REVIEW",
        draft: {
          taxYear: 2025,
          state: "OR",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 65,
          form1099Rs: pension(18_000),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "ME_PROPERTY_TAX_FAIRNESS_CREDIT_REVIEW",
        draft: {
          taxYear: 2025,
          state: "ME",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          w2s: w2(40_000, "ME"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "WV_PROPERTY_TAX_RELIEF_REVIEW",
        draft: {
          taxYear: 2025,
          state: "WV",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          w2s: w2(35_000, "WV"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "RI_PROPERTY_TAX_RELIEF_REVIEW",
        draft: {
          taxYear: 2025,
          state: "RI",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 68,
          w2s: w2(30_000, "RI"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "MO_PROPERTY_TAX_CREDIT_REVIEW",
        draft: {
          taxYear: 2025,
          state: "MO",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 70,
          w2s: w2(25_000, "MO"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "MT_ELDERLY_HOMEOWNER_RENTER_CREDIT_REVIEW",
        draft: {
          taxYear: 2025,
          state: "MT",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 63,
          w2s: w2(30_000, "MT"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "MA_SENIOR_CIRCUIT_BREAKER_REVIEW",
        draft: {
          taxYear: 2025,
          state: "MA",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 67,
          w2s: w2(50_000, "MA"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "CO_SENIOR_HOUSING_CREDIT_REVIEW",
        draft: {
          taxYear: 2024,
          state: "CO",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 66,
          w2s: w2(50_000, "CO"),
          federalDependentCredits: readyRoster,
        },
      },
      {
        code: "IN_ELDERLY_CREDIT_REVIEW",
        draft: {
          taxYear: 2025,
          state: "IN",
          inCounty: "Marion",
          filingStatus: "single",
          roundingMode: "wholeDollar",
          primaryAge: 67,
          w2s: w2(7_000, "IN"),
          federalDependentCredits: readyRoster,
        },
      },
    ];
    for (const { code, draft } of scenarios) {
      const result = calculateReturn(draft);
      expect(result.invariants, code).toEqual([]);
      expect(
        result.state.warnings.map((w) => w.code),
        code,
      ).toContain(code);
      expect(filingReadiness(draft, result).status, code).toBe("ready");
    }
  });
});

describe("OK Schedule 511-D personal property taxes (68 O.S. § 2358)", () => {
  it("combines real estate and personal property taxes under the federal SALT limit and Oklahoma $17k cap", () => {
    runProperty({
      name: "ok-511d-personal-property-tax",
      runs: 120,
      baseSeed: 20261250,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "mfs"] as const),
        realEstate: rng.int(0, 12_000),
        personalProperty: rng.int(0, 8_000),
        mortgage: rng.int(2_000, 14_000),
        charity: rng.int(1_000, 12_000),
        incomeTax: rng.int(0, 10_000),
      }),
      check: ({ taxYear, status, realEstate, personalProperty, mortgage, charity, incomeTax }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          state: "OK",
          filingStatus: status,
          roundingMode: "cents",
          electItemized: true,
          w2s: w2(150_000, "OK"),
          scheduleA: {
            stateAndLocalTaxesCents: usd(incomeTax),
            realEstateTaxesCents: usd(realEstate),
            personalPropertyTaxesCents: usd(personalProperty),
            mortgageInterestCents: usd(mortgage),
            charitableCashCents: usd(charity),
          },
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        const saltCap = taxYear >= 2025 ? (status === "mfs" ? 20_000 : 40_000) : status === "mfs" ? 5_000 : 10_000;
        const allowedProperty = Math.min(saltCap, realEstate + personalProperty);
        const deductibleCharity = Math.max(0, charity - (taxYear >= 2026 ? 750 : 0));
        const okItemized = deductibleCharity + Math.min(17_000, mortgage + allowedProperty);
        const okStandard = status === "mfj" ? 12_700 : 6_350;
        const expectedDeduction = Math.max(okStandard, okItemized);
        const deductionLine = result.state.lines.find((row) => row.line === "3")?.amountCents ?? 0;
        expect(deductionLine).toBe(usd(expectedDeduction));
      },
    });
  });
});
