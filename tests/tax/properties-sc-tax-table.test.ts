import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const publishedRows = [
  [2022, 3_200, 3_250, 1],
  [2022, 6_950, 7_000, 113],
  [2022, 7_000, 7_100, 116],
  [2023, 6_950, 7_000, 109],
  [2023, 7_000, 7_100, 112],
  [2023, 16_700, 16_800, 402],
  [2024, 6_950, 7_000, 105],
  [2024, 7_000, 7_100, 108],
  [2024, 17_700, 17_800, 442],
  [2024, 18_200, 18_300, 472],
  [2025, 6_950, 7_000, 102],
  [2025, 7_000, 7_100, 105],
  [2025, 36_700, 36_800, 1_563],
  [2025, 36_800, 36_900, 1_569],
  [2025, 36_900, 37_000, 1_575],
] as const;

const schedule = {
  2022: { lastRow: 5_839, atCeiling: 5_842, basisPoints: 650 },
  2023: { lastRow: 5_727, atCeiling: 5_730, basisPoints: 640 },
  2024: { lastRow: 5_538, atCeiling: 5_541, basisPoints: 620 },
  2025: { lastRow: 5_355, atCeiling: 5_358, basisPoints: 600 },
  2026: { lastRow: 4_241, atCeiling: 4_244, basisPoints: 521 },
} as const;

function calculate(taxYear: TaxYear, filingStatus: FilingStatus, roundingMode: RoundingMode, wagesCents: number) {
  return calculateReturn({
    taxYear,
    state: "SC",
    filingStatus,
    roundingMode,
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    form1099Ints: [{ id: "t", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 20_000_000 }],
  }).state;
}

function taxAt(taxYear: TaxYear, roundingMode: RoundingMode = "cents", filingStatus: FilingStatus = "single") {
  const anchor = 5_000_000;
  const offset = anchor - calculate(taxYear, filingStatus, roundingMode, anchor).taxableIncomeCents;
  return (taxableCents: number) => {
    const result = calculate(taxYear, filingStatus, roundingMode, taxableCents + offset);
    expect(result.taxableIncomeCents).toBe(taxableCents);
    return result.totalTaxCents;
  };
}

describe("South Carolina SC1040 tax table", () => {
  it.each(publishedRows)("matches the %i published row from $%i to $%i", (year, lower, upper, tax) => {
    const cents = taxAt(year);
    expect(cents(lower * 100)).toBe(tax * 100);
    expect(cents((lower + upper) * 50)).toBe(tax * 100);
    expect(cents(upper * 100 - 1)).toBe(tax * 100);
    expect(taxAt(year, "wholeDollar")(upper * 100 - 100)).toBe(tax * 100);
  });

  it.each(["cents", "wholeDollar"] as const)("returns 156900 cents on $36,808 taxable income in 2025 (%s)", (mode) => {
    expect(taxAt(2025, mode)(3_680_800)).toBe(156_900);
  });

  it.each(TAX_YEARS)("uses one whole-dollar amount per taxable-income band in %i", (year) => {
    const cents = taxAt(year);
    const dollars = taxAt(year, "wholeDollar", "mfj");
    runProperty({
      name: `SC ${year} table row constancy`,
      runs: 60,
      baseSeed: 0x5c_1040,
      generate: (rng) => ({ lower: rng.pick([rng.int(0, 139) * 50, rng.int(70, 999) * 100]), offset: rng.int(0, 4_999) }),
      check: ({ lower, offset }) => {
        const upper = lower + (lower < 7_000 ? 50 : 100);
        const midpointTax = cents((lower + upper) * 50);
        expect(midpointTax % 100).toBe(0);
        expect(cents(lower * 100 + offset)).toBe(midpointTax);
        expect(cents(upper * 100 - 1)).toBe(midpointTax);
        expect(dollars(lower * 100)).toBe(midpointTax);
      },
    });
  });

  it.each(TAX_YEARS)("switches to the continuous rate at $100,000 in %i", (year) => {
    const cents = taxAt(year);
    const { lastRow, atCeiling, basisPoints } = schedule[year];
    expect(cents(9_999_999)).toBe(lastRow * 100);
    expect(cents(10_000_000)).toBe(atCeiling * 100);
    runProperty({
      name: `SC ${year} continuous schedule`,
      runs: 30,
      baseSeed: 0x5c_1000,
      generate: (rng) => rng.int(0, 50_000_000),
      check: (excessCents) => {
        const excessTax = cents(10_000_000 + excessCents) - atCeiling * 100;
        expect(excessTax).toBe(Math.round((excessCents * basisPoints) / 10_000));
      },
    });
  });
});
