import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const cents = (dollars: number) => Math.round(dollars * 100);

function ohioCredit(taxYear: TaxYear, wages: number, both: number) {
  const draft: TaxReturnInputDraft = {
    taxYear,
    filingStatus: "single",
    state: "OH",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wages), box2FedWithheldCents: 0 }],
    partYearStates: [
      {
        state: "OH",
        residency: "full_year",
        otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: cents(both), actualOtherStateTaxPaidCents: cents(200_000) }],
      },
      { state: "NY", residency: "nonresident", stateSourceIncomeCents: cents(both) },
    ],
  };
  const row = calculateReturn(draft).stateReturns?.find((state) => state.code === "OH");
  const credit = (row?.otherStateTaxCreditCents ?? 0) / 100;
  return { credit, tax: (row?.totalTaxCents ?? 0) / 100 + credit };
}

describe("Ohio IT RC line 4: carry the ratio to four digits without rounding", () => {
  it("uses 0.6666, not 0.6667, for $600,000 of $900,000", () => {
    const { credit, tax } = ohioCredit(2025, 900_000, 600_000);
    expect(credit).toBe(Math.floor(tax * 0.6666 + 0.5));
    expect(credit).toBeLessThan(Math.floor(tax * 0.6667 + 0.5));
  });

  it("drops the digits after the fourth for every ratio", () => {
    runProperty({
      name: "OH_IT_RC_LINE_4",
      runs: 40,
      baseSeed: 0x17c_0004,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(200_000, 1_500_000), room: rng.next() }),
      check: ({ taxYear, wages, room }) => {
        const both = Math.floor(wages * (0.1 + 0.8 * room));
        const { credit, tax } = ohioCredit(taxYear, wages, both);
        const fourDigits = Math.floor((both * 10_000) / wages);
        expect(credit).toBe(Math.floor((tax * fourDigits * 2 + 10_000) / 20_000));
      },
    });
  });
});
