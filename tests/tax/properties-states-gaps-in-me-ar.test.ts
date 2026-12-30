import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FederalDependent, FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

type State = "IN" | "ME" | "AR";

function draft(
  state: State,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wages: number,
  dependents: FederalDependent[] = [],
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    roundingMode: "cents",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents },
    w2s: [{ id: "w", employer: "Example", owner: "primary", state, box1WagesCents: wages, box2FedWithheldCents: 0 }],
  };
}

const eligibleDependent = { tin: "work_ssn", meetsCitizenshipRequirement: true } as const;

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

describe("Indiana Schedule IN-DEP", () => {
  it("applies the base and additional exemption by relationship, age, and student status", () => {
    const examples: readonly (readonly [FederalDependent, number])[] = [
      [{ age: 18, eicDetails: { relationship: "stepdaughter" } }, 2_500],
      [{ age: 18, eicDetails: { relationship: "grandchild" } }, 1_000],
      [{ age: 21, eicDetails: { relationship: "son", studentUnder24: true } }, 2_500],
      [{ age: 21, eicDetails: { relationship: "daughter", studentUnder24: false } }, 1_000],
      [{ age: 23, eicDetails: { relationship: "ward", studentUnder24: true } }, 2_500],
      [{ age: 24, eicDetails: { relationship: "stepson", studentUnder24: true } }, 1_000],
      [{ age: 12, eicDetails: { relationship: "foster child", monthsInUs: 12 } }, 2_500],
      [{ age: 12, eicDetails: { relationship: "foster child", monthsInUs: 11 } }, 1_000],
      [{ age: 75, eicDetails: { relationship: "parent" } }, 1_000],
      [{}, 2_500],
    ];
    runProperty({
      name: "IN-DEP statutory examples across incomes and years",
      baseSeed: 0x1a_2500,
      runs: 40,
      generate: (rng) => ({ wages: rng.int(d(35_000), d(250_000)), status: rng.pick(["single", "mfj", "hoh", "mfs"] as const) }),
      check: ({ wages, status }) => {
        for (const year of TAX_YEARS) {
          const base = calculateReturn(draft("IN", year, status, wages)).state;
          for (const [dependent, expected] of examples) {
            const adjusted = calculateReturn(draft("IN", year, status, wages, [dependent])).state;
            expect(base.taxableIncomeCents - adjusted.taxableIncomeCents).toBe(d(expected));
          }
        }
      },
    });
  });

  it("emits IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED only for unresolved 19-23 qualifying-child students", () => {
    const hasWarning = (year: TaxYear, dep: FederalDependent) =>
      calculateReturn(draft("IN", year, "single", d(60_000), [dep])).state.warnings.some(
        (w) => w.code === "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED",
      );
    expect(hasWarning(2025, { age: 20 })).toBe(true);
    expect(hasWarning(2025, { age: 21, eicDetails: { relationship: "daughter" } })).toBe(true);
    expect(hasWarning(2025, { eicDetails: { birthYear: 2005, relationship: "son" } })).toBe(true);
    expect(hasWarning(2025, { eicDetails: { birthYear: 2002 } })).toBe(true);
    expect(hasWarning(2025, { age: 19, eicDetails: { relationship: "foster child", monthsInUs: 12 } })).toBe(true);
    expect(hasWarning(2025, { age: 21, eicDetails: { relationship: "daughter", studentUnder24: true } })).toBe(false);
    expect(hasWarning(2025, { age: 21, eicDetails: { relationship: "daughter", studentUnder24: false } })).toBe(false);
    expect(hasWarning(2025, { age: 18, eicDetails: { relationship: "son" } })).toBe(false);
    expect(hasWarning(2025, { age: 24, eicDetails: { relationship: "son" } })).toBe(false);
    expect(hasWarning(2025, { age: 21, eicDetails: { relationship: "grandchild" } })).toBe(false);
    expect(hasWarning(2025, { age: 21, eicDetails: { relationship: "foster child", monthsInUs: 11 } })).toBe(false);
  });
});

describe("Maine dependent exemption tax credit", () => {
  it("applies each year's indexed credit and phase-out, including fractional bands", () => {
    const cases = [
      { year: 2022, starts: [200_000, 200_000, 200_000, 400_000], credit: 30_000, width: 100_000, second: 28_500 },
      { year: 2023, starts: [200_000, 200_000, 200_000, 400_000], credit: 30_000, width: 100_000, second: 28_500 },
      { year: 2024, starts: [200_000, 200_000, 200_000, 400_000], credit: 30_000, width: 100_000, second: 28_500 },
      { year: 2025, starts: [100_000, 125_000, 75_000, 150_000], credit: 30_500, width: 50_000, second: 26_500 },
      { year: 2026, starts: [102_350, 127_950, 76_750, 153_500], credit: 31_500, width: 50_000, second: 27_500 },
    ] as const;
    const statuses = ["single", "hoh", "mfs", "mfj"] as const;
    runProperty({
      name: "Maine phase-out samples within a statutory band",
      baseSeed: 0x4d45_5219,
      runs: 50,
      generate: (rng) => ({ row: rng.pick(cases), statusIndex: rng.int(0, 3), fraction: rng.int(1, 50_000) }),
      check: ({ row, statusIndex, fraction }) => {
        const start = d(row.starts[statusIndex]!);
        const creditAt = (wages: number) =>
          lineAmount(calculateReturn(draft("ME", row.year, statuses[statusIndex]!, wages, [{ ...eligibleDependent, age: 6 }])), "25d");
        expect(creditAt(start)).toBe(row.credit);
        expect(creditAt(start + row.width + 1)).toBe(row.second);
        expect(creditAt(start + row.width + fraction)).toBe(row.second);
        expect(creditAt(start + d(45_000))).toBe(0);
      },
    });
  });

  it("uses the Maine AGI and doubles the credit for eligible children under six starting in 2025", () => {
    const input = draft("ME", 2025, "single", d(100_000), [
      { ...eligibleDependent, age: 5 },
      { ...eligibleDependent, age: 42 },
      { ...eligibleDependent, age: 5, tin: "none" },
      { ...eligibleDependent, age: 6, meetsCitizenshipRequirement: false },
    ]);
    const interest = { id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(1_500) };
    const exempt = calculateReturn({ ...input, form1099Ints: [interest] });
    const taxable = calculateReturn({
      ...input,
      form1099Ints: [{ ...interest, box1InterestCents: d(1_500), box3UsTreasuryInterestCents: 0 }],
    });
    expect(lineAmount(exempt, "25d")).toBe(d(915));
    expect(lineAmount(taxable, "25d")).toBe(d(855));
  });

  it("reflects the 2024 refundability change and limits nonresident credits to available tax", () => {
    for (const [year, expectedRefund] of [
      [2022, 0],
      [2023, 0],
      [2024, 300],
      [2025, 610],
      [2026, 630],
    ] as const) {
      const input = draft("ME", year, "mfs", d(8_000), [{ ...eligibleDependent, age: 5 }]);
      const resident = calculateReturn(input);
      const partYear = calculateReturn({
        ...input,
        partYearStates: [{ state: "ME", residency: "part_year", stateSourceIncomeCents: d(4_000) }],
        form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(2_000) }],
      });
      const nonresident = calculateReturn({
        ...input,
        partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: d(4_000) }],
      });
      expect(resident.state.refundCents).toBe(d(expectedRefund));
      expect(partYear.stateReturns?.[0]?.refundCents).toBe(d(expectedRefund / 2));
      expect(nonresident.stateReturns?.[0]?.refundCents).toBe(0);
      expect(resident.invariants).toEqual([]);
    }
  });
});

describe("Arkansas income tax tables", () => {
  it("honors the last zero-tax and low-income band in each 2025 AR1000F household tier", () => {
    const cases = [
      ["single", 0, 14_643, 17_500, d(133)],
      ["hoh", 1, 20_820, 25_300, d(334)],
      ["hoh", 2, 24_818, 29_000, d(444)],
      ["mfj", 0, 24_695, 29_000, d(352)],
      ["mfj", 2, 29_722, 36_100, d(674)],
    ] as const;
    for (const [status, count, zeroMax, ceiling, netTaxCents] of cases) {
      const deps = Array.from({ length: count }, () => eligibleDependent);
      const tax = (income: number) => calculateReturn(draft("AR", 2025, status, income, deps)).state.totalTaxCents;
      expect(tax(d(zeroMax))).toBe(0);
      expect(tax(d(ceiling))).toBe(netTaxCents);
      expect(tax(d(ceiling) + 1)).toBeGreaterThanOrEqual(netTaxCents);
    }
  });

  it("uses confirmed 2026 Form AR1000F rates across adjustment and upper-income boundaries", () => {
    const examples = [
      [97_500, 322_700],
      [97_501, 323_800],
      [97_600, 323_800],
      [97_601, 325_100],
      [100_400, 362_100],
      [100_401, 363_500],
      [100_500, 363_500],
      [100_501, 363_504],
      [110_000, 398_650],
    ] as const;
    for (const [taxable, grossTax] of examples) {
      const result = calculateReturn(draft("AR", 2026, "single", d(taxable + 2_540)));
      expect(lineAmount(result, "6")).toBe(grossTax);
      expect(result.invariants).toEqual([]);
    }
    runProperty({
      name: "Act 1 transition never reduces tax at adjustment-band boundaries",
      baseSeed: 0xa2_2026,
      runs: 40,
      generate: (rng) => rng.int(0, 30),
      check: (band) => {
        const wages = d(100_040 + band * 100);
        const before = calculateReturn(draft("AR", 2026, "single", wages)).state.totalTaxCents;
        const after = calculateReturn(draft("AR", 2026, "single", wages + 1)).state.totalTaxCents;
        expect(after).toBeGreaterThanOrEqual(before);
      },
    });
  });

  it("suppresses AR_LOW_INCOME_TABLE_2026_ESTIMATE now that the 2026 low-income tables are confirmed", () => {
    const has2026LowIncomeWarning = (year: TaxYear, wages: number) =>
      calculateReturn(draft("AR", year, "single", wages)).state.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_2026_ESTIMATE");
    expect(has2026LowIncomeWarning(2026, d(14_000))).toBe(false);
    expect(has2026LowIncomeWarning(2025, d(14_000))).toBe(false);
    expect(has2026LowIncomeWarning(2026, d(50_000))).toBe(false);
  });
});
