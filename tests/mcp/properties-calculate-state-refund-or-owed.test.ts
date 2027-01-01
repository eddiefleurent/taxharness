import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { FilingStatus, RoundingMode, StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

type StatePayload = {
  code: string;
  status: string;
  totalTaxCents: number;
  withholdingCents: number;
  estimatedPaymentsCents: number;
  refundCents: number;
  amountOwedCents: number;
  refundOrOwedCents: number;
};

type CalculatePayload = {
  federal: { totalTaxCents: number; totalPaymentsCents: number; refundOrOwedCents: number; estimatedTaxPenaltyCents?: number };
  states: StatePayload[];
};

function calculate(input: TaxReturnInputDraft): CalculatePayload {
  const result = dispatchToolCall("taxharness_calculate", { input });
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return result.structuredContent as CalculatePayload;
}

function oracleSignedBalance(refundCents: number, amountOwedCents: number): number {
  if (refundCents > 0) return refundCents;
  if (amountOwedCents > 0) return -amountOwedCents;
  return 0;
}

function inputFor(
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  state: StateCode,
  wagesCents: number,
  federalWithheldCents: number,
  stateWithheldCents: number,
  estimatedPaymentsCents: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    roundingMode,
    state,
    ...(state === "MD" ? { mdCounty: "Montgomery" as const } : {}),
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary" as const,
        employer: "Synthetic Employer",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: federalWithheldCents,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: stateWithheldCents,
      },
    ],
    ...(estimatedPaymentsCents > 0 ? { stateEstimatedPaymentsCents: { [state]: estimatedPaymentsCents } } : {}),
  };
}

describe("taxharness_calculate state signed balance output", () => {
  it("keeps refundOrOwedCents consistent with the state refund and owed pair across generated returns", async () => {
    const stateArb = fc.constantFrom("NC", "CA", "VA", "IL", "MD", "TX") as fc.Arbitrary<StateCode>;
    const statusArb = fc.constantFrom("single", "mfj", "hoh", "mfs") as fc.Arbitrary<FilingStatus>;
    const roundingArb = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<RoundingMode>;
    const caseArb = fc.tuple(
      stateArb,
      statusArb,
      roundingArb,
      fc.integer({ min: 12_000, max: 220_000 }),
      fc.integer({ min: 0, max: 35_000 }),
      fc.integer({ min: 0, max: 16_000 }),
      fc.integer({ min: 0, max: 8_000 }),
    );
    const seenSigns = new Set<number>();
    await fc.assert(
      fc.asyncProperty(
        caseArb,
        async ([state, filingStatus, roundingMode, wagesDollars, federalWithheldDollars, stateWithheldDollars, estimatedDollars]) => {
          const input = inputFor(
            filingStatus,
            roundingMode,
            state,
            wagesDollars * 100,
            federalWithheldDollars * 100,
            stateWithheldDollars * 100,
            estimatedDollars * 100,
          );
          const payload = calculate(input);
          expect(payload.states.length).toBeGreaterThan(0);
          const federalNetCents =
            payload.federal.totalPaymentsCents - payload.federal.totalTaxCents - (payload.federal.estimatedTaxPenaltyCents ?? 0);
          expect(Math.sign(payload.federal.refundOrOwedCents)).toBe(Math.sign(federalNetCents));
          for (const stateResult of payload.states) {
            expect(Number.isInteger(stateResult.refundOrOwedCents)).toBe(true);
            expect(stateResult.refundCents === 0 || stateResult.amountOwedCents === 0).toBe(true);
            expect(stateResult.refundOrOwedCents).toBe(oracleSignedBalance(stateResult.refundCents, stateResult.amountOwedCents));
            expect(stateResult.refundOrOwedCents).toBe(stateResult.refundCents - stateResult.amountOwedCents);
            seenSigns.add(Math.sign(stateResult.refundOrOwedCents));
          }
        },
      ),
      { numRuns: 48 },
    );
    expect(seenSigns.has(1)).toBe(true);
    expect(seenSigns.has(-1)).toBe(true);
  });

  it("exposes the same signed convention for every apportioned state result", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "NJ",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic Employer",
          state: "NJ",
          box1WagesCents: 150_000_00,
          box2FedWithheldCents: 20_000_00,
          box16StateWagesCents: 150_000_00,
          box17StateWithheldCents: 6_000_00,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.4 },
        { state: "NJ", residency: "part_year", apportionmentRatio: 0.6, residentDays: 200 },
      ],
    };
    const payload = calculate(input);
    expect(payload.states.map((state) => state.code)).toEqual(["NY", "NJ"]);
    for (const state of payload.states) {
      expect(state.refundOrOwedCents).toBe(state.refundCents - state.amountOwedCents);
      expect(state.refundOrOwedCents).toBe(oracleSignedBalance(state.refundCents, state.amountOwedCents));
    }
    expect(payload.states[0]!.refundOrOwedCents).toBeLessThan(0);
    expect(payload.states[1]!.refundOrOwedCents).toBeGreaterThan(0);
  });
});
