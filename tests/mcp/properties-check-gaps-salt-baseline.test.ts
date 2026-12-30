import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";

type GapsPayload = {
  itemizedGap: {
    standardDeductionCents: number;
    currentItemizedCents: number;
    remainingToBeatStandardCents: number;
    likelyItemizing: boolean;
    unenteredStateWithholdingCents?: number;
  };
  opportunities: Array<{ id: string; reason: string; status: string }>;
};

const SINGLE_2025_STANDARD_DOLLARS = 15_750;
const SALT_CAP_2025_DOLLARS = 40_000;
const cents = (dollars: number) => dollars * 100;

function checkGaps(withheldDollars: number, extra: Record<string, unknown> = {}): GapsPayload {
  const res = dispatchReasoningTool("taxharness_check_gaps", {
    input: {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: cents(150_000),
          box2FedWithheldCents: cents(25_000),
          box17StateWithheldCents: cents(withheldDollars),
          state: "NY",
        },
      ],
      ...extra,
    },
  });
  expect(res.isError).not.toBe(true);
  return JSON.parse(res.content[0]?.text ?? "{}") as GapsPayload;
}

describe("Property: taxharness_check_gaps counts state tax withholding in the itemized baseline", () => {
  it("reports $7,900 of NY withholding instead of $0", () => {
    expect(checkGaps(7_900).itemizedGap).toEqual({
      standardDeductionCents: cents(SINGLE_2025_STANDARD_DOLLARS),
      currentItemizedCents: cents(7_900),
      remainingToBeatStandardCents: cents(SINGLE_2025_STANDARD_DOLLARS - 7_900),
      likelyItemizing: false,
      unenteredStateWithholdingCents: cents(7_900),
    });
  });

  it("counts withholding up to the SALT cap and marks an unclaimed benefit as available", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 60_000 }), (withheld) => {
        const gaps = checkGaps(withheld);
        const expected = Math.min(withheld, SALT_CAP_2025_DOLLARS);
        expect(gaps.itemizedGap.currentItemizedCents).toBe(cents(expected));
        expect(gaps.itemizedGap.likelyItemizing).toBe(expected > SINGLE_2025_STANDARD_DOLLARS);
        const opportunity = gaps.opportunities.find((opp) => opp.id === "itemized");
        if (expected > SINGLE_2025_STANDARD_DOLLARS) {
          expect(opportunity?.status).toBe("available");
          expect(opportunity?.reason).toContain("not yet on Schedule A");
        }
      }),
      { numRuns: 25 },
    );
  });

  it("adds withholding to other Schedule A amounts under one shared SALT cap", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 45_000 }),
        fc.integer({ min: 1, max: 45_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        (withheld, propertyTax, mortgage) => {
          const gaps = checkGaps(withheld, {
            scheduleA: { realEstateTaxesCents: cents(propertyTax), mortgageInterestCents: cents(mortgage) },
          });
          expect(gaps.itemizedGap.currentItemizedCents).toBe(cents(Math.min(withheld + propertyTax, SALT_CAP_2025_DOLLARS) + mortgage));
        },
      ),
      { numRuns: 20 },
    );
  });

  it("does not double count entered state taxes or override a lump-sum itemized total", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30_000 }), fc.integer({ min: 1, max: 30_000 }), (withheld, entered) => {
        const detailed = checkGaps(withheld, { scheduleA: { stateAndLocalTaxesCents: cents(entered) } });
        expect(detailed.itemizedGap.currentItemizedCents).toBe(cents(entered));
        expect(detailed.itemizedGap.unenteredStateWithholdingCents).toBe(undefined);
        const lumpSum = checkGaps(withheld, { itemizedDeductionsCents: cents(entered) });
        expect(lumpSum.itemizedGap.currentItemizedCents).toBe(cents(entered));
      }),
      { numRuns: 20 },
    );
  });

  it("tells a sales-tax elector to enter the full withholding, not the increase over sales tax", () => {
    const gaps = checkGaps(12_000, { scheduleA: { stateAndLocalGeneralSalesTaxCents: cents(5_000) } });
    expect(gaps.itemizedGap.currentItemizedCents).toBe(cents(12_000));
    const reason = gaps.opportunities.find((opp) => opp.id === "itemized")?.reason ?? "";
    expect(reason).toContain("$12,000");
    expect(reason).not.toContain("$7,000");
  });

  it("states the full withheld amount for any sales tax below withholding", () => {
    fc.assert(
      fc.property(fc.integer({ min: 16_000, max: 39_000 }), fc.integer({ min: 1, max: 15_999 }), (withheld, salesTax) => {
        const gaps = checkGaps(withheld, { scheduleA: { stateAndLocalGeneralSalesTaxCents: cents(salesTax) } });
        const reason = gaps.opportunities.find((opp) => opp.id === "itemized")?.reason ?? "";
        expect(reason).toContain(`$${withheld.toLocaleString("en-US")}`);
      }),
      { numRuns: 20 },
    );
  });

  it("still reports $0 with no SALT and no itemized fields", () => {
    const gaps = checkGaps(0);
    expect(gaps.itemizedGap.currentItemizedCents).toBe(0);
    expect(gaps.itemizedGap.likelyItemizing).toBe(false);
    expect(gaps.opportunities.map((opp) => opp.id)).not.toContain("itemized");
  });
});
