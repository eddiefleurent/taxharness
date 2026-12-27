import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function credit(
  wages: number,
  scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>,
  taxYear: TaxYear = 2026,
  filingStatus: "single" | "mfj" = "single",
): number {
  const result = calculateReturn({
    taxYear,
    filingStatus,
    state: "WI",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        state: "WI",
        box1WagesCents: d(wages),
        box2FedWithheldCents: 0,
        box16StateWagesCents: d(wages),
      },
    ],
    scheduleA,
  });
  expect(result.invariants).toEqual([]);
  return result.state.lines.find((row) => row.line === "13")?.amountCents ?? 0;
}

describe("Wisconsin 2026 itemized deduction credit under the December 31, 2022 Internal Revenue Code", () => {
  it("does not take the federal 0.5% floor off gifts to charity", () => {
    const gifts = { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(10_000), charitableCashCents: d(10_000) };
    expect(credit(100_000, gifts)).toBe(d(Math.round((20_000 - 4_344) * 0.05)));
  });

  it("caps cash gifts at 50% of income instead of 60%", () => {
    const gifts = { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(10_000), charitableCashCents: d(70_000) };
    expect(credit(100_000, gifts)).toBe(d(Math.round((60_000 - 4_344) * 0.05)));
  });

  it("allows interest on up to $1,000,000 of home debt and leaves out mortgage insurance", () => {
    const home = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: d(40_000),
      mortgageAverageBalanceCents: d(950_000),
      charitableCashCents: 0,
    };
    expect(credit(200_000, home)).toBe(d(2_000));
    expect(credit(200_000, { ...home, mortgageAverageBalanceCents: d(1_250_000) })).toBe(d(1_600));
    expect(credit(95_000, { ...home, mortgageInsurancePremiumsCents: d(1_000) })).toBe(credit(95_000, home));
    expect(credit(200_000, home, 2025)).toBe(d(1_578));
  });

  it("applies the section 68 worksheets above the 2026 income thresholds", () => {
    const items = {
      stateAndLocalTaxesCents: d(25_000),
      realEstateTaxesCents: d(5_000),
      mortgageInterestCents: d(20_000),
      charitableCashCents: d(10_000),
    };
    expect(credit(340_600, items)).toBe(d(1_500));
    expect(credit(440_600, items)).toBe(d(30_000 * 0.95 * 0.05));
    expect(credit(408_750, items, 2026, "mfj")).toBe(d(1_500));
    expect(credit(508_750, items, 2026, "mfj")).toBe(d(30_000 * 0.95 * 0.05));
    expect(credit(3_000_000, items)).toBe(d(30_000 * 0.2 * 0.05));
    expect(credit(440_600, items, 2025)).toBe(d(1_500));
  });
});
