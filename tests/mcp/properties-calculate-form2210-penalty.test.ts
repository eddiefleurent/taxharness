import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type CalculatePayload = {
  federal: {
    totalTaxCents: number;
    totalPaymentsCents: number;
    refundOrOwedCents: number;
    estimatedTaxPenaltyCents?: number;
    amountDueWithPenaltyCents?: number;
  };
};

function calculate(input: TaxReturnInputDraft): CalculatePayload {
  const result = dispatchToolCall("taxharness_calculate", { input });
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return result.structuredContent as CalculatePayload;
}

function penaltyInput(roundingMode: "cents" | "wholeDollar", priorYearDollars: number, withheldDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 150_000_00,
        box2FedWithheldCents: withheldDollars * 100,
      },
    ],
    form2210: {
      priorYearTaxCents: priorYearDollars * 100,
      priorYearAgiCents: 120_000_00,
      penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
    },
  };
}

function noPenaltyInput(
  mode: "none" | "letIrs",
  roundingMode: "cents" | "wholeDollar",
  wagesDollars: number,
  withheldDollars: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: withheldDollars * 100,
      },
    ],
    ...(mode === "letIrs"
      ? {
          form2210: {
            priorYearTaxCents: 20_000_00,
            priorYearAgiCents: 120_000_00,
            letIrsCalculatePenalty: true as const,
            penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
          },
        }
      : {}),
  };
}

describe("taxharness_calculate Form 2210 penalty summary", () => {
  it("exposes the Form 2210 penalty and the full amount due when a balance is owed", async () => {
    const rounding = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">;
    const caseArb = fc
      .tuple(rounding, fc.integer({ min: 1_000, max: 20_000 }), fc.integer({ min: 0, max: 100 }))
      .map(([mode, priorYearDollars, ratio]) => ({
        mode,
        priorYearDollars,
        withheldDollars: Math.floor((priorYearDollars * ratio) / 200),
      }));
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ mode, priorYearDollars, withheldDollars }) => {
        const input = penaltyInput(mode, priorYearDollars, withheldDollars);
        const federal = calculate(input).federal;
        const engine = calculateReturn(input).federal;
        expect(federal.estimatedTaxPenaltyCents).toBeGreaterThan(0);
        expect(federal.refundOrOwedCents).toBe(
          federal.totalPaymentsCents - federal.totalTaxCents - (federal.estimatedTaxPenaltyCents ?? 0),
        );
        expect(federal.refundOrOwedCents).toBeLessThan(engine.refundOrOwedCents);
        expect(federal.amountDueWithPenaltyCents).toBe(-federal.refundOrOwedCents);
        expect(federal.amountDueWithPenaltyCents).toBeGreaterThan(-engine.refundOrOwedCents);
      }),
      { numRuns: 40 },
    );
  });

  it("omits the penalty and adds no penalty when none applies", async () => {
    const modeArb = fc.constantFrom("none", "letIrs") as fc.Arbitrary<"none" | "letIrs">;
    const roundingArb = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">;
    const caseArb = fc.tuple(modeArb, roundingArb, fc.integer({ min: 10_000, max: 250_000 }), fc.integer({ min: 0, max: 30_000 }));
    await fc.assert(
      fc.asyncProperty(caseArb, async ([mode, rounding, wagesDollars, withheldDollars]) => {
        const input = noPenaltyInput(mode, rounding, wagesDollars, withheldDollars);
        const federal = calculate(input).federal;
        const engine = calculateReturn(input).federal;
        expect(federal.refundOrOwedCents).toBe(engine.refundOrOwedCents);
        expect(federal.refundOrOwedCents).toBe(federal.totalPaymentsCents - federal.totalTaxCents);
        expect(federal.estimatedTaxPenaltyCents ?? 0).toBe(0);
        expect(federal.amountDueWithPenaltyCents).toBeUndefined();
      }),
      { numRuns: 40 },
    );
  });
});
