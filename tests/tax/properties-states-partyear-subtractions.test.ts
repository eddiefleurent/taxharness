import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/index.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function draft(
  state: FilingStateCode,
  taxYear: TaxYear,
  filingStatus: (typeof FILING_STATUSES)[number],
  wagesCents: number,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s: [
      { id: "w", owner: "primary", employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
    ],
  };
}

describe("part-year and nonresident state subtraction interactions", () => {
  it("CT-1040NR/PY uses CT AGI (after CT subtractions) as ratio denominator and never double-subtracts on greater-of-source", () => {
    const exact = calculateReturn({
      ...draft("CT", 2025, "single", 8_000_000),
      form1099Ints: [{ id: "t", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 }],
      partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: 4_000_000 }],
    });
    expect(exact.federal.agiCents).toBe(10_000_000);
    expect(exact.stateReturns![0]!.apportionmentRatio).toBe(0.5);
    expect(exact.invariants).toEqual([]);

    runProperty({
      name: "CT-1040NR/PY CT AGI denominator and no double subtraction",
      runs: 30,
      baseSeed: 0x5059_6600,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(4_000_000, 30_000_000),
        treasuryCents: rng.cents(500_000, 5_000_000),
        sourceRatioBp: rng.int(1_000, 9_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, filingStatus, wagesCents, treasuryCents, sourceRatioBp, residency }) => {
        const ctSourceCents = Math.max(1, Number((BigInt(wagesCents) * BigInt(sourceRatioBp)) / 10_000n));
        const withTreasury = calculateReturn({
          ...draft("CT", taxYear, filingStatus, wagesCents),
          form1099Ints: [{ id: "t", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
          partYearStates: [{ state: "CT", residency, stateSourceIncomeCents: ctSourceCents }],
        });
        const row = withTreasury.stateReturns![0]!;
        expect(row.apportionmentRatio).toBe(Math.floor((ctSourceCents * 20_000 + wagesCents) / (2 * wagesCents)) / 10_000);
        expect(withTreasury.invariants).toEqual([]);

        const lossy = calculateReturn({
          ...draft("CT", taxYear, filingStatus, wagesCents),
          scheduleCNetProfitCents: -(wagesCents + treasuryCents),
          form1099Ints: [{ id: "t", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
          partYearStates: [{ state: "CT", residency, stateSourceIncomeCents: wagesCents }],
        });
        expect(lossy.stateReturns![0]!.totalTaxCents).toBe(
          calculateReturn(draft("CT", taxYear, filingStatus, wagesCents)).state.totalTaxCents,
        );
      },
    });
  });
});
