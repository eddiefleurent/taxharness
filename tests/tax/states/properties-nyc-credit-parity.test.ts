import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;
type Result = ReturnType<typeof calculateReturn>;

const cents = (dollars: number) => Math.round(dollars * 100);
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);
const fourPlaces = (value: number) => Math.floor(value * 10_000 + 0.5 + 1e-7) / 10_000;
const NYC: Extra = { nyLocalResidency: { nycFullYearResident: true } };

function ny(taxYear: TaxYear, filingStatus: FilingStatus, wagesDollars: number, ages: readonly number[], extra: Extra = NYC): Result {
  return calculateReturn({
    taxYear,
    filingStatus,
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: ages.map((age) => ({
        age,
        qualifyingChildUnder17: age < 17,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
    ...extra,
  });
}

function dollars(result: Result, line: string): number {
  return (result.state.lines.find((row) => row.line === line)?.amountCents ?? 0) / 100;
}

const interest = (amount: number): Extra => ({ form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: cents(amount) }] });

const ELIMINATION_THRESHOLDS: Record<2025 | 2026, { joint: readonly number[]; other: readonly number[] }> = {
  2025: {
    joint: [36_789, 46_350, 54_545, 61_071, 68_403, 75_204, 91_902],
    other: [31_503, 36_824, 46_512, 53_711, 59_928, 65_712, 74_565, 88_361],
  },
  2026: {
    joint: [37_765, 47_580, 55_992, 62_691, 70_218, 77_199, 94_340],
    other: [32_339, 37_801, 47_746, 55_136, 61_518, 67_455, 76_543, 90_705],
  },
};

describe("Form IT-270 New York City income tax elimination credit (Tax Law section 1310(h))", () => {
  it("wipes out city tax at or below the threshold and phases out over $5,000", () => {
    const below = ny(2025, "hoh", 30_000, [10]);
    expect(dollars(below, "54")).toBe(572);
    expect(dollars(below, "70a")).toBe(572);
    const halfway = ny(2025, "mfj", 48_850, [9, 12]);
    expect(dollars(halfway, "54")).toBe(1_012);
    expect(dollars(halfway, "70a")).toBe(506);
    expect(halfway.state.refundCents - halfway.state.amountOwedCents).toBe(
      (halfway.state.refundableCreditsCents ?? 0) - halfway.state.totalTaxCents,
    );
    expect(halfway.state.refundableCreditsCents).toBe(
      cents(dollars(halfway, "63") + 506 + dollars(halfway, "69") + dollars(halfway, "69a")),
    );
  });

  it("is unavailable before 2025, without a dependent, outside the city, above the range, or with over $10,000 of investment income", () => {
    expect(dollars(ny(2024, "hoh", 30_000, [10]), "70a")).toBe(0);
    expect(dollars(ny(2025, "single", 30_000, []), "70a")).toBe(0);
    expect(dollars(ny(2025, "hoh", 30_000, [10], {}), "70a")).toBe(0);
    expect(dollars(ny(2025, "hoh", 36_503, [10]), "70a")).toBe(0);
    expect(dollars(ny(2025, "hoh", 36_453, [10]), "70a")).toBeGreaterThan(0);
    expect(dollars(ny(2025, "hoh", 19_000, [10], { ...NYC, ...interest(10_000) }), "70a")).toBeGreaterThan(0);
    expect(dollars(ny(2025, "hoh", 19_000, [10], { ...NYC, ...interest(10_001) }), "70a")).toBe(0);
  });

  it("follows the published threshold for each family size", () => {
    runProperty({
      name: "NY_IT270_THRESHOLDS",
      runs: 60,
      baseSeed: 0x270_2025,
      generate: (rng) => {
        const taxYear = rng.pick([2025, 2026] as const);
        const status = rng.pick(["mfj", "hoh", "mfs"] as const);
        const dependents = rng.int(1, 9);
        return { taxYear, status, dependents, over: rng.int(-6_000, 5_400) };
      },
      check: ({ taxYear, status, dependents, over }) => {
        const table = ELIMINATION_THRESHOLDS[taxYear][status === "mfj" ? "joint" : "other"];
        const threshold = table[Math.min(dependents, table.length) - 1] ?? 0;
        const result = ny(
          taxYear,
          status,
          threshold + over,
          Array.from({ length: dependents }, () => 10),
        );
        const share = over >= 5_000 ? 0 : over <= 0 ? 1 : fourPlaces((5_000 - over) / 5_000);
        const cityTax = dollars(result, "54") - dollars(result, "70");
        expect(dollars(result, "70a")).toBe(halfUp(Math.max(0, cityTax) * share));
      },
    });
  });
});

const EIC_RATE_BANDS: readonly (readonly [number, number, number])[] = [
  [40_000, 42_500, 0.15],
  [20_000, 22_500, 0.2],
  [15_000, 17_500, 0.25],
  [5_000, 7_500, 0.3],
];

function cityEicRate(nyAgi: number): number {
  for (const [from, to, start] of EIC_RATE_BANDS) {
    if (nyAgi >= to) return start - 0.05;
    if (nyAgi >= from) return start - fourPlaces((nyAgi - (from - 1)) * 0.00002);
  }
  return 0.3;
}

describe("Form IT-215 Worksheet C New York City earned income credit rate", () => {
  const claim = (children: number): Extra => ({ ...NYC, earnedIncomeCredit: { qualifyingChildrenCount: children } });

  it("rounds the phase-down to four decimals from $4,999, $14,999, $19,999 and $39,999", () => {
    const result = ny(2025, "hoh", 16_047, [6, 8, 10], claim(3));
    expect(result.federal.earnedIncomeCreditCents).toBe(cents(7_211));
    expect(dollars(result, "70")).toBe(1_651);
  });

  it("matches the worksheet across every band", () => {
    runProperty({
      name: "NY_IT215_CITY_RATE",
      runs: 80,
      baseSeed: 0x215_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.pick([rng.int(5_000, 7_600), rng.int(14_900, 17_600), rng.int(19_900, 22_600), rng.int(39_900, 42_600)]),
      }),
      check: ({ taxYear, wages }) => {
        const result = ny(taxYear, "hoh", wages, [6, 8, 10], claim(3));
        const expected = halfUp((result.federal.earnedIncomeCreditCents / 100) * cityEicRate(wages));
        expect(dollars(result, "70")).toBe(expected);
      },
    });
  });
});

function careFactor(federalAgi: number): number {
  if (federalAgi <= 25_000) return 0.75;
  if (federalAgi > 30_000) return 0;
  return 0.735 - 0.03 * (Math.ceil((federalAgi - 25_000) / 200) - 1);
}

const care = (expenses: number, underFour?: number, residency: object = { nycFullYearResident: true }): Extra => ({
  dependentCareExpensesCents: cents(expenses),
  dependentCareQualifyingPersons: 1,
  nyLocalResidency: { ...residency, ...(underFour === undefined ? {} : { nycUnder4CareExpensesCents: cents(underFour) }) },
});

describe("Form IT-216 New York City child and dependent care credit", () => {
  const stateCredit = (taxYear: TaxYear, wages: number, ages: readonly number[], expenses: number) =>
    dollars(ny(taxYear, "hoh", wages, ages, { ...care(expenses), nyLocalResidency: undefined }), "64");

  it("uses the printed $200 income steps", () => {
    const result = ny(2025, "hoh", 27_401, [2], care(3_000));
    expect(stateCredit(2025, 27_401, [2], 3_000)).toBe(910);
    expect(dollars(result, "64")).toBe(1_251);
  });

  it("gives a part-year city resident a nonrefundable credit first and prorates only the rest", () => {
    const result = ny(2025, "hoh", 27_401, [2], care(3_000, undefined, { nycPartYearResident: true, nycMonthsResident: 6 }));
    expect(dollars(result, "52")).toBe(235);
    expect(dollars(result, "53")).toBe(235);
    expect(dollars(result, "54")).toBe(0);
    expect(dollars(result, "64")).toBe(963);
  });

  it("leaves no elimination credit on IT-203 once the care credit has paid the city tax", () => {
    const partYear = {
      ...care(3_000, undefined, { nycPartYearResident: true, nycMonthsResident: 6 }),
      partYearStates: [{ state: "NY" as const, residency: "part_year" as const, apportionmentRatio: 0.5 }],
    };
    const rows = ny(2025, "hoh", 27_401, [2], partYear).stateReturns?.find((entry) => entry.code === "NY")?.lines ?? [];
    expect(rows.find((row) => row.line === "52")?.amountCents).toBe(23_500);
    expect(rows.find((row) => row.line === "60b")).toBeUndefined();
  });

  it("matches the limitation table and the under-four share", () => {
    runProperty({
      name: "NY_IT216_CITY_TABLE",
      runs: 60,
      baseSeed: 0x216_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(24_000, 30_400),
        expenses: rng.int(1_000, 3_000),
        share: rng.next(),
      }),
      check: ({ taxYear, wages, expenses, share }) => {
        const underFour = Math.max(1, Math.floor(expenses * share));
        const state = stateCredit(taxYear, wages, [2, 7], expenses);
        const attributable = halfUp(state * fourPlaces(underFour / expenses));
        const expected = state + halfUp(attributable * careFactor(wages));
        expect(dollars(ny(taxYear, "hoh", wages, [2, 7], care(expenses, underFour)), "64")).toBe(expected);
      },
    });
  });
});
