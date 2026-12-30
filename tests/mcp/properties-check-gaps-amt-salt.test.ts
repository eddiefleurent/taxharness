import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";

type GapsPayload = {
  itemizedGap: {
    currentItemizedCents: number;
    remainingToBeatStandardCents: number;
    likelyItemizing: boolean;
    unenteredStateWithholdingCents?: number;
    note?: string;
  };
  opportunities: Array<{ id: string; reason: string; status: string }>;
};

const SINGLE_2025_STANDARD_DOLLARS = 15_750;
const cents = (dollars: number) => dollars * 100;

async function checkGaps(withheldDollars: number, isoBargainDollars: number, extra: Record<string, unknown> = {}): Promise<GapsPayload> {
  const res = await dispatchReasoningTool("taxharness_check_gaps", {
    input: {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: cents(245_000),
          box2FedWithheldCents: cents(55_000),
          box17StateWithheldCents: cents(withheldDollars),
          state: "CA",
        },
      ],
      ...(isoBargainDollars > 0 && { isoBargainElementCents: cents(isoBargainDollars) }),
      ...extra,
    },
  });
  expect(res.isError).not.toBe(true);
  return JSON.parse(res.content[0]?.text ?? "{}") as GapsPayload;
}

const withheldAboveStandard = fc.integer({ min: SINGLE_2025_STANDARD_DOLLARS + 1, max: 39_000 });
const itemizedOpportunity = (gaps: GapsPayload) => gaps.opportunities.find((opp) => opp.id === "itemized");

describe("Property: taxharness_check_gaps does not tout SALT that AMT adds back", () => {
  it("does not recommend itemizing withholding with no federal benefit under AMT", async () => {
    await fc.assert(
      fc.asyncProperty(withheldAboveStandard, fc.integer({ min: 200_000, max: 400_000 }), async (withheld, iso) => {
        const gaps = await checkGaps(withheld, iso);
        expect(gaps.itemizedGap.likelyItemizing).toBe(false);
        expect(gaps.itemizedGap.currentItemizedCents).toBe(0);
        expect(gaps.itemizedGap.remainingToBeatStandardCents).toBe(cents(SINGLE_2025_STANDARD_DOLLARS));
        expect(gaps.itemizedGap.unenteredStateWithholdingCents).toBe(cents(withheld));
        expect(gaps.itemizedGap.note).toContain("would not lower federal tax");
        expect(itemizedOpportunity(gaps)).toBe(undefined);
      }),
      { numRuns: 20 },
    );
  });

  it("explains the AMT offset for $21,200 of unentered withholding", async () => {
    const gaps = await checkGaps(21_200, 200_000);
    expect(gaps.itemizedGap.likelyItemizing).toBe(false);
    expect(gaps.itemizedGap.currentItemizedCents).toBe(0);
    expect(gaps.itemizedGap.remainingToBeatStandardCents).toBe(1_575_000);
    expect(gaps.itemizedGap.note).toContain("alternative minimum tax");
  });

  it("keeps the ordinary shortfall when withholding alone cannot beat the standard deduction", async () => {
    const gaps = await checkGaps(8_000, 200_000);
    expect(gaps.itemizedGap.remainingToBeatStandardCents).toBe(cents(7_750));
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: SINGLE_2025_STANDARD_DOLLARS }),
        fc.integer({ min: 200_000, max: 400_000 }),
        async (withheld, iso) => {
          const below = await checkGaps(withheld, iso);
          expect(below.itemizedGap.currentItemizedCents).toBe(cents(withheld));
          expect(below.itemizedGap.remainingToBeatStandardCents).toBe(cents(SINGLE_2025_STANDARD_DOLLARS - withheld));
          expect(below.itemizedGap.likelyItemizing).toBe(false);
          expect(below.itemizedGap.note).toBe(undefined);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("still recommends itemizing the same withholding without AMT", async () => {
    await fc.assert(
      fc.asyncProperty(withheldAboveStandard, async (withheld) => {
        const gaps = await checkGaps(withheld, 0);
        expect(gaps.itemizedGap.likelyItemizing).toBe(true);
        expect(gaps.itemizedGap.note).toBe(undefined);
        expect(itemizedOpportunity(gaps)?.reason).toContain("not yet on Schedule A");
      }),
      { numRuns: 20 },
    );
  });

  it("keeps itemizing for AMT filers whose other deductions beat the standard deduction", async () => {
    await fc.assert(
      fc.asyncProperty(withheldAboveStandard, fc.integer({ min: 16_000, max: 30_000 }), async (withheld, mortgage) => {
        const gaps = await checkGaps(withheld, 300_000, { scheduleA: { mortgageInterestCents: cents(mortgage) } });
        expect(gaps.itemizedGap.likelyItemizing).toBe(true);
        expect(gaps.itemizedGap.currentItemizedCents).toBe(cents(mortgage));
        expect(itemizedOpportunity(gaps)?.status).toBe("entered");
        expect(itemizedOpportunity(gaps)?.reason).not.toContain("enter the full");
      }),
      { numRuns: 20 },
    );
  });
});
