import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
type SupportedTaxYear = (typeof TAX_YEARS)[number];

const SINGLE_STANDARD_DEDUCTION_CENTS: Record<SupportedTaxYear, number> = {
  2022: 1_295_000,
  2023: 1_385_000,
  2024: 1_460_000,
  2025: 1_575_000,
  2026: 1_610_000,
};

const SINGLE_2026_TOP_BRACKET_START_CENTS = 64_060_000;
const SINGLE_2026_NON_ITEMIZER_CHARITY_CAP_CENTS = 100_000;

const dollars = (n: number) => n * 100;

const singleW2 = (wagesCents: number) => [
  { id: "w1", employer: "Employer", owner: "primary" as const, box1WagesCents: wagesCents, box2FedWithheldCents: 0 },
];

const k1Charity = (charitableCashCents: number) => [
  { id: "k1-charity", entityName: "Alpha Partners LP", form: "1065" as const, materialParticipation: true, charitableCashCents },
];

function roundHalfUpCents(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (2n * den));
}

function oracleSingleDeduction(taxYear: SupportedTaxYear, agiCents: number, lumpSumItemizedCents: number, k1CharityCents: number) {
  const positiveAgi = Math.max(0, agiCents);
  const floorCents = taxYear >= 2026 ? roundHalfUpCents(BigInt(positiveAgi), 200n) : 0;
  const agi60CapCents = roundHalfUpCents(BigInt(positiveAgi) * 3n, 5n);
  const deductibleK1CharityCents = Math.min(Math.max(0, k1CharityCents - floorCents), agi60CapCents);
  const itemizedBeforeSection68Cents = lumpSumItemizedCents + deductibleK1CharityCents;
  const topBracketExcessCents = taxYear >= 2026 ? Math.max(0, positiveAgi - SINGLE_2026_TOP_BRACKET_START_CENTS) : 0;
  const section68ReductionCents =
    taxYear >= 2026 ? roundHalfUpCents(BigInt(Math.min(itemizedBeforeSection68Cents, topBracketExcessCents)) * 2n, 37n) : 0;
  const itemizedDeductionsCents = itemizedBeforeSection68Cents - section68ReductionCents;
  const standardDeductionCents = SINGLE_STANDARD_DEDUCTION_CENTS[taxYear];
  const nonItemizerCharityCents = taxYear >= 2026 ? Math.min(k1CharityCents, SINGLE_2026_NON_ITEMIZER_CHARITY_CAP_CENTS, agi60CapCents) : 0;
  const useItemized = itemizedDeductionsCents > standardDeductionCents + nonItemizerCharityCents;
  return {
    deductibleK1CharityCents,
    section68ReductionCents,
    deductionUsed: useItemized ? ("itemized" as const) : ("standard" as const),
    deductionCents: useItemized ? itemizedDeductionsCents : standardDeductionCents,
    obbbDeductionsCents: useItemized ? 0 : nonItemizerCharityCents,
    totalDeductionBenefitCents: useItemized ? itemizedDeductionsCents : standardDeductionCents + nonItemizerCharityCents,
  };
}

describe("Schedule K-1 charity with lump-sum itemized deductions (IRC 702(a)(4))", () => {
  it("preserves lump-sum itemized deductions and adds deductible K-1 cash charity across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const wagesCents = dollars(150_000);
      const lumpSumCents = dollars(30_000);
      const charityCents = dollars(1_000);

      const withoutK1 = calculateReturn({
        taxYear,
        filingStatus: "single",
        w2s: singleW2(wagesCents),
        itemizedDeductionsCents: lumpSumCents,
      });
      const withK1 = calculateReturn({
        taxYear,
        filingStatus: "single",
        w2s: singleW2(wagesCents),
        itemizedDeductionsCents: lumpSumCents,
        scheduleK1s: k1Charity(charityCents),
      });

      const expected = oracleSingleDeduction(taxYear, wagesCents, lumpSumCents, charityCents);
      expect(withK1.invariants).toEqual([]);
      expect(withK1.federal.deductionUsed).toBe("itemized");
      expect(withK1.federal.deductionCents).toBe(expected.deductionCents);
      expect(withK1.federal.deductionCents).toBeGreaterThan(withoutK1.federal.deductionCents);
      expect(withK1.federal.totalTaxCents).toBeLessThan(withoutK1.federal.totalTaxCents);
    }
  });

  it("matches direct structured scheduleA charitable cash when input.scheduleA is provided", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.integer({ min: 40_000, max: 300_000 }).map(dollars),
        fc.integer({ min: 15_000, max: 40_000 }).map(dollars),
        fc.integer({ min: 0, max: 15_000 }).map(dollars),
        fc.integer({ min: 100, max: 15_000 }).map(dollars),
        (taxYear, wagesCents, mortgageInterestCents, directCharityCents, k1CharityCents) => {
          const viaK1 = calculateReturn({
            taxYear,
            filingStatus: "single",
            w2s: singleW2(wagesCents),
            scheduleA: { mortgageInterestCents, charitableCashCents: directCharityCents },
            scheduleK1s: k1Charity(k1CharityCents),
          });
          const direct = calculateReturn({
            taxYear,
            filingStatus: "single",
            w2s: singleW2(wagesCents),
            scheduleA: { mortgageInterestCents, charitableCashCents: directCharityCents + k1CharityCents },
          });

          expect(viaK1.federal.deductionUsed).toBe(direct.federal.deductionUsed);
          expect(viaK1.federal.deductionCents).toBe(direct.federal.deductionCents);
          expect(viaK1.federal.obbbDeductionsCents).toBe(direct.federal.obbbDeductionsCents);
          expect(viaK1.federal.totalTaxCents).toBe(direct.federal.totalTaxCents);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("keeps synthesizing scheduleA when itemizedDeductionsCents is zero and input.scheduleA is omitted", () => {
    for (const taxYear of TAX_YEARS) {
      const wagesCents = dollars(100_000);
      const charityCents = dollars(80_000);
      const result = calculateReturn({ taxYear, filingStatus: "single", w2s: singleW2(wagesCents), scheduleK1s: k1Charity(charityCents) });
      const expected = oracleSingleDeduction(taxYear, wagesCents, 0, charityCents);
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleA?.charitableCashDeductibleCents).toBe(expected.deductibleK1CharityCents);
      expect(result.federal.deductionUsed).toBe("itemized");
      expect(result.federal.deductionCents).toBe(expected.deductionCents);
    }
  });

  it("enforces the 2026 0.5% AGI floor, 60% AGI cash cap, and Section 68 2/37 reduction on combined lump-sum itemized and K-1 charity", () => {
    const agiFloorCase = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      w2s: singleW2(dollars(200_000)),
      itemizedDeductionsCents: dollars(25_000),
      scheduleK1s: k1Charity(dollars(800)),
    });
    expect(agiFloorCase.federal.deductionUsed).toBe("itemized");
    expect(agiFloorCase.federal.deductionCents).toBe(dollars(25_000));

    const capCase = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      w2s: singleW2(dollars(100_000)),
      itemizedDeductionsCents: dollars(20_000),
      scheduleK1s: k1Charity(dollars(80_000)),
    });
    expect(capCase.federal.deductionUsed).toBe("itemized");
    expect(capCase.federal.deductionCents).toBe(dollars(20_000 + 60_000));

    const section68Wages = dollars(800_000);
    const section68LumpSum = dollars(40_000);
    const section68Charity = dollars(20_000);
    const section68Case = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      w2s: singleW2(section68Wages),
      itemizedDeductionsCents: section68LumpSum,
      scheduleK1s: k1Charity(section68Charity),
    });
    const expectedSection68 = oracleSingleDeduction(2026, section68Wages, section68LumpSum, section68Charity);
    expect(expectedSection68.section68ReductionCents).toBeGreaterThan(0);
    expect(section68Case.federal.deductionUsed).toBe("itemized");
    expect(section68Case.federal.deductionCents).toBe(expectedSection68.deductionCents);
  });

  it("matches the independent IRC 702(a)(4) oracle and is monotone in K-1 charity across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.integer({ min: 20_000, max: 900_000 }).map(dollars),
        fc.integer({ min: 0, max: 60_000 }).map(dollars),
        fc.integer({ min: 0, max: 120_000 }).map(dollars),
        (taxYear, wagesCents, lumpSumItemizedCents, k1CharityCents) => {
          const withoutK1 = calculateReturn({
            taxYear,
            filingStatus: "single",
            w2s: singleW2(wagesCents),
            itemizedDeductionsCents: lumpSumItemizedCents,
          });
          const withK1 = calculateReturn({
            taxYear,
            filingStatus: "single",
            w2s: singleW2(wagesCents),
            itemizedDeductionsCents: lumpSumItemizedCents,
            ...(k1CharityCents > 0 && { scheduleK1s: k1Charity(k1CharityCents) }),
          });

          const expected = oracleSingleDeduction(taxYear, wagesCents, lumpSumItemizedCents, k1CharityCents);
          expect(withK1.invariants).toEqual([]);
          expect(withK1.federal.deductionUsed).toBe(expected.deductionUsed);
          expect(withK1.federal.deductionCents).toBe(expected.deductionCents);
          expect(withK1.federal.obbbDeductionsCents).toBe(expected.obbbDeductionsCents);
          expect(withK1.federal.deductionCents + withK1.federal.obbbDeductionsCents).toBeGreaterThanOrEqual(
            withoutK1.federal.deductionCents + withoutK1.federal.obbbDeductionsCents,
          );
          expect(withK1.federal.totalTaxCents).toBeLessThanOrEqual(withoutK1.federal.totalTaxCents);
        },
      ),
      { numRuns: 100 },
    );
  });
});

const CHARITY_SENSITIVE_STATES = ["MA", "AZ", "VT", "WI", "OR", "KY"] as const;

describe("Schedule K-1 charity reaches state returns for lump-sum itemizers", () => {
  it("lowers state tax as a direct charitable gift would and warns about the added amount", () => {
    for (const state of CHARITY_SENSITIVE_STATES) {
      const base = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state,
        w2s: singleW2(dollars(150_000)),
        itemizedDeductionsCents: dollars(30_000),
      };
      const withoutK1 = calculateReturn(base);
      const withK1 = calculateReturn({ ...base, scheduleK1s: k1Charity(dollars(5_000)) });

      expect(withK1.state?.totalTaxCents).toBeLessThan(withoutK1.state?.totalTaxCents ?? 0);
      expect(withK1.warnings.map((w) => w.code)).toContain("K1_CHARITY_ADDED_TO_ITEMIZED_SUBTOTAL");
      expect(withoutK1.warnings.map((w) => w.code)).not.toContain("K1_CHARITY_ADDED_TO_ITEMIZED_SUBTOTAL");
    }
  });
});

const FEDERAL_ELECTION_BOUND_STATES = ["DC", "GA", "MD", "OK", "VA"] as const;

describe("Schedule K-1 charity in states bound to the federal itemizing election", () => {
  it("never raises state tax for lump-sum itemizers", () => {
    for (const state of FEDERAL_ELECTION_BOUND_STATES) {
      const base = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state,
        w2s: singleW2(dollars(150_000)),
        itemizedDeductionsCents: dollars(30_000),
      };
      const withoutK1 = calculateReturn(base);
      const withK1 = calculateReturn({ ...base, scheduleK1s: k1Charity(dollars(5_000)) });
      expect(withK1.state?.totalTaxCents).toBeLessThanOrEqual(withoutK1.state?.totalTaxCents ?? 0);
    }
  });
});
