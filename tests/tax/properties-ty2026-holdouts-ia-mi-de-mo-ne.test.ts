import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

function roundDollars(cents: number): number {
  return Math.round(cents / 100) * 100;
}

function runState(input: Record<string, unknown>) {
  const parsed = TaxReturnInputSchema.parse(input);
  return calculateReturnWithState(parsed, resolveSyncStateModule);
}

function independentDeScheduleTaxCents(taxableCents: number): number {
  const bands: ReadonlyArray<readonly [number, number]> = [
    [200_000, 0],
    [500_000, 0.022],
    [1_000_000, 0.039],
    [2_000_000, 0.048],
    [2_500_000, 0.052],
    [6_000_000, 0.0555],
    [Number.POSITIVE_INFINITY, 0.066],
  ];
  let prev = 0;
  let total = 0;
  for (const [top, rate] of bands) {
    if (taxableCents <= prev) break;
    total += (Math.min(taxableCents, top) - prev) * rate;
    prev = top;
  }
  return roundDollars(total);
}

function independentMo2026TaxCents(taxableCents: number): number {
  if (taxableCents <= 134_800) return 0;
  if (taxableCents <= 269_600) return roundDollars((taxableCents - 134_800) * 0.02);
  if (taxableCents <= 404_400) return roundDollars(2_700 + (taxableCents - 269_600) * 0.025);
  if (taxableCents <= 539_200) return roundDollars(6_100 + (taxableCents - 404_400) * 0.03);
  if (taxableCents <= 674_000) return roundDollars(10_100 + (taxableCents - 539_200) * 0.035);
  if (taxableCents <= 808_800) return roundDollars(14_800 + (taxableCents - 674_000) * 0.04);
  if (taxableCents <= 943_600) return roundDollars(20_200 + (taxableCents - 808_800) * 0.045);
  return roundDollars(26_300 + (taxableCents - 943_600) * 0.047);
}

function independentNe2026TaxCents(status: "single" | "mfj" | "hoh", taxableCents: number): number {
  const table = {
    single: { b1: 413_000, b2: 2_476_000, b3: 3_990_000, t1: 10_160, t2: 82_571, t3: 151_458 },
    mfj: { b1: 825_000, b2: 4_953_000, b3: 7_980_000, t1: 20_295, t2: 165_188, t3: 302_916 },
    hoh: { b1: 770_000, b2: 3_962_000, b3: 5_916_000, t1: 18_942, t2: 130_981, t3: 219_888 },
  }[status];
  if (taxableCents <= table.b1) return roundDollars(taxableCents * 0.0246);
  if (taxableCents <= table.b2) return roundDollars(table.t1 + (taxableCents - table.b1) * 0.0351);
  if (taxableCents <= table.b3) return roundDollars(table.t2 + (taxableCents - table.b2) * 0.0455);
  return roundDollars(table.t3 + (taxableCents - table.b3) * 0.0455);
}

describe("TY2026 state booklet statutory properties: IA, MI, DE, MO, NE", () => {
  it("matches Iowa 2026 3.8% flat tax, exemption credits, and combined school/EMS surtax", () => {
    for (const wagesDollars of [40_000, 75_000, 120_000]) {
      const r = runState({
        taxYear: 2026,
        filingStatus: "mfj",
        state: "IA",
        roundingMode: "wholeDollar",
        iaSchoolDistrictSurtaxRate: 0.05,
        iaEmsSurtaxRate: 0.01,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "IA Co",
            box1WagesCents: wagesDollars * 100,
            box2FedWithheldCents: 0,
            state: "IA",
            box16StateWagesCents: wagesDollars * 100,
            box17StateWithheldCents: 0,
          },
        ],
      });
      const expectedTaxable = Math.max(0, wagesDollars * 100 - 3_220_000);
      const expectedAfterExemption = Math.max(0, roundDollars(expectedTaxable * 0.038) - 8_000);
      const expectedSurtax = roundDollars(expectedAfterExemption * 0.06);
      expect(r.invariants).toEqual([]);
      expect(r.state.taxableIncomeCents).toBe(expectedTaxable);
      expect(r.state.localTaxCents).toBe(expectedSurtax);
      expect(r.state.totalTaxCents).toBe(expectedAfterExemption + expectedSurtax);
    }
  });

  it("matches Michigan 2026 $5,900 exemption, 4.25% rate, and PA 4 full pension subtraction", () => {
    for (const pensionDollars of [15_000, 50_000, 67_610]) {
      const r = runState({
        taxYear: 2026,
        filingStatus: "single",
        state: "MI",
        roundingMode: "wholeDollar",
        primaryAge: 68,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "MI Co",
            box1WagesCents: 25_000 * 100,
            box2FedWithheldCents: 0,
            state: "MI",
            box16StateWagesCents: 25_000 * 100,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "MI Pension",
            box1GrossDistributionCents: pensionDollars * 100,
            box2aTaxableAmountCents: pensionDollars * 100,
            box7DistributionCode: "7",
          },
        ],
      });
      const expectedPensionSub = Math.min(pensionDollars * 100, 6_761_000);
      const expectedTaxable = 2_500_000 + pensionDollars * 100 - expectedPensionSub - 590_000;
      expect(r.invariants).toEqual([]);
      expect(r.state.taxableIncomeCents).toBe(expectedTaxable);
      expect(r.state.totalTaxCents).toBe(roundDollars(expectedTaxable * 0.0425));
    }
  });

  it("matches Delaware 2026 PIT-RES rate schedule, personal credits, and combined-separate election", () => {
    for (const wagesDollars of [35_000, 75_000, 140_000]) {
      const r = runState({
        taxYear: 2026,
        filingStatus: "single",
        state: "DE",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "DE Co",
            box1WagesCents: wagesDollars * 100,
            box2FedWithheldCents: 0,
            state: "DE",
            box16StateWagesCents: wagesDollars * 100,
            box17StateWithheldCents: 0,
          },
        ],
      });
      const expectedTaxable = wagesDollars * 100 - 325_000;
      expect(r.invariants).toEqual([]);
      expect(r.state.taxableIncomeCents).toBe(expectedTaxable);
      expect(r.state.totalTaxCents).toBe(Math.max(0, independentDeScheduleTaxCents(expectedTaxable) - 11_000));
    }
    const split = runState({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "DE",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "DE Co",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          state: "DE",
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 0,
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "DE Clinic",
          box1WagesCents: 4_000_000,
          box2FedWithheldCents: 0,
          state: "DE",
          box16StateWagesCents: 4_000_000,
          box17StateWithheldCents: 0,
        },
      ],
    });
    const jointTax = independentDeScheduleTaxCents(11_350_000);
    const sepTax = independentDeScheduleTaxCents(7_675_000) + independentDeScheduleTaxCents(3_675_000);
    expect(sepTax).toBeLessThan(jointTax);
    expect(split.state.totalTaxCents).toBe(sepTax - 22_000);
  });

  it("matches Missouri 2026 4.7% tax chart examples, federal tax deduction percentages, and HB 594 cap-gain subtraction", () => {
    const r = runState({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MO",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "MO Co",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 0,
          state: "MO",
          box16StateWagesCents: 9_000_000,
          box17StateWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "c1",
          source: "1099-b",
          broker: "MO Broker",
          owner: "primary",
          description: "Index Fund",
          term: "long",
          covered: true,
          dateAcquired: "2020-01-15",
          dateSold: "2026-06-15",
          proceedsCents: 5_500_000,
          costBasisCents: 3_000_000,
        },
      ],
    });
    expect(r.invariants).toEqual([]);
    const expectedFedTaxDed = roundDollars(r.federal.incomeTaxCents * 0.15);
    const expectedTaxable = 9_000_000 - 3_220_000 - expectedFedTaxDed;
    expect(r.state.taxableIncomeCents).toBe(expectedTaxable);
    expect(r.state.totalTaxCents).toBe(independentMo2026TaxCents(expectedTaxable));
  });

  it("matches Nebraska 2026 Tax Calculation Schedule across Single, MFJ, and HOH", () => {
    const scenarios = [
      { status: "single" as const, wages: 7_500_000, stdDed: 885_000, credits: 17_600 },
      { status: "mfj" as const, wages: 13_000_000, stdDed: 1_770_000, credits: 35_200 },
      { status: "hoh" as const, wages: 6_500_000, stdDed: 1_295_000, credits: 17_600 },
    ];
    for (const s of scenarios) {
      const r = runState({
        taxYear: 2026,
        filingStatus: s.status,
        state: "NE",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "NE Co",
            box1WagesCents: s.wages,
            box2FedWithheldCents: 0,
            state: "NE",
            box16StateWagesCents: s.wages,
            box17StateWithheldCents: 0,
          },
        ],
      });
      const expectedTaxable = s.wages - s.stdDed;
      expect(r.invariants).toEqual([]);
      expect(r.state.taxableIncomeCents).toBe(expectedTaxable);
      expect(r.state.totalTaxCents).toBe(Math.max(0, independentNe2026TaxCents(s.status, expectedTaxable) - s.credits));
    }
  });
});
