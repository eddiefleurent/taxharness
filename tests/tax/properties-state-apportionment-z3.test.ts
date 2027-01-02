import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type StateResidency, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateApportionedStateReturns } from "../../src/tax/states/apportionment.js";
import { apportionmentInputConflict } from "../../src/tax/states/apportionment-input-conflict.js";
import { buildNcLines, summarizeMultiStateReturns } from "../../src/tax/states/apportionment-summary.js";
import type { ApportionedStateReturn, StateFederalContext, StateModuleResolver, StateReturnResult } from "../../src/tax/states/types.js";

const agiCents = 100_000;
const federal = { agiCents } as StateFederalContext;
const compare = (entry: StateResidency, num = 1n, den = 2n) => apportionmentInputConflict(entry, { num, den }, federal, undefined);

describe("apportionment input disagreement", () => {
  const sourceEntry = { state: "SC", residency: "nonresident", apportionmentRatio: 0.5 } as const;

  it("keeps both edges of the 500-cent tolerance quiet and warns immediately beyond either edge", () => {
    for (const direction of [-1, 1]) {
      for (const [distance, warnings] of [
        [0, 0],
        [499, 0],
        [500, 0],
        [501, 1],
        [503, 1],
      ] as const) {
        expect(compare({ ...sourceEntry, stateSourceIncomeCents: 50_000 + direction * distance })).toHaveLength(warnings);
      }
    }
  });

  it("does not warn without two comparable inputs or for full-year residents", () => {
    expect(compare({ ...sourceEntry, residency: "full_year", stateSourceIncomeCents: 0 })).toEqual([]);
    expect(compare({ ...sourceEntry, apportionmentRatio: undefined, stateSourceIncomeCents: 0 })).toEqual([]);
    expect(compare({ ...sourceEntry, stateSourceFederalAgiCents: 0 })).toEqual([]);
  });

  it("names the Virginia part-year AGI field and reports both displayed percentages", () => {
    const va = { ...sourceEntry, state: "VA", residency: "part_year", stateSourceIncomeCents: 50_000 } as const;
    expect(compare({ ...va, stateSourceFederalAgiCents: 12_545 })).toEqual([
      {
        code: "STATE_APPORTIONMENT_INPUTS_DISAGREE",
        message:
          "VA: the apportionmentRatio entered works out to 50.0%, but the stateSourceFederalAgiCents entered is 12.6% of total income. Tax is prorated with the ratio. Remove the one that is wrong.",
      },
    ]);
    expect(compare({ ...va, residency: "nonresident", stateSourceFederalAgiCents: 12_545 })).toEqual([]);
  });
});

describe("apportionment summary", () => {
  const paidReturn = (withholdingCents: number): ApportionedStateReturn =>
    ({
      apportionedTaxBeforeCreditsCents: 600,
      otherStateTaxCreditCents: 100,
      totalTaxCents: 500,
      withholdingCents,
      estimatedPaymentsCents: 75,
      refundableCreditsCents: 30,
      paymentsAdjustmentCents: -5,
      localWithholdingCents: 10,
      refundCents: 0,
      amountOwedCents: 0,
    }) as ApportionedStateReturn;

  it("preserves the signed balance under permutations and additional payments", () => {
    for (const amount of [0, 20, 500, 1_000]) {
      const first = paidReturn(300);
      const second = paidReturn(amount);
      const summary = summarizeMultiStateReturns([first, second]);
      expect(summary.netBalanceCents).toBe(amount - 480);
      expect(summarizeMultiStateReturns([second, first])).toEqual(summary);
      expect(summarizeMultiStateReturns([first, paidReturn(amount + 1)]).netBalanceCents).toBe(summary.netBalanceCents + 1);
    }
  });

  it("reports no liability, payments or balance when there are no returns", () => {
    expect(summarizeMultiStateReturns([])).toMatchObject({ stateCount: 0, totalTaxCents: 0, totalPaymentsCents: 0, netBalanceCents: 0 });
  });

  it("rejects a withholding total outside safe integer cents", () => {
    expect(() => summarizeMultiStateReturns([paidReturn(Number.MAX_SAFE_INTEGER), paidReturn(1)])).toThrow(RangeError);
  });

  it("replaces stale NC payment lines and emits exactly one signed settlement line", () => {
    const state = {
      lines: [
        { line: "15", label: "Gross tax", amountCents: 10_000 },
        { line: "28", label: "Stale overpayment", amountCents: 123 },
      ],
    } as StateReturnResult;
    for (const [balance, number, amount] of [
      [-4, "27", 4],
      [0, "28", 0],
      [7, "28", 7],
    ] as const) {
      const lines = buildNcLines({ state, totalPaymentsCents: 100 }, 0, [], 10_000, balance);
      expect(lines.map(({ line }) => line)).toEqual(["15", "20", number]);
      expect(lines.at(-1)?.amountCents).toBe(amount);
    }
  });
});

describe("apportionment orchestration", () => {
  const math = makeLineMath("cents");
  const context = { agiCents: 100_000, wagesCents: 0 } as StateFederalContext;
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "UT", roundingMode: "cents" });
  const modules =
    (tax: number, withholding: number): StateModuleResolver =>
    (code) => ({
      code,
      calculate: () => ({
        nc: null,
        state: {
          code,
          name: code,
          status: "calculated",
          formName: `${code} return`,
          taxableIncomeCents: 100_000,
          totalTaxCents: tax,
          withholdingCents: withholding,
          estimatedPaymentsCents: 0,
          refundCents: 0,
          amountOwedCents: 0,
          warnings: [],
          lines: [],
        },
      }),
    });

  it("preserves one-state cash flow for apportioned half-year tax under varied payments", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50_000 }), fc.integer({ min: 0, max: 100_000 }), (halfTax, paid) => {
        const result = calculateApportionedStateReturns(
          input,
          [{ state: "CO", residency: "part_year", apportionmentRatio: 0.5 }],
          context,
          math,
          modules(2 * halfTax, paid),
        );
        expect(result.state).toMatchObject({ code: "CO", totalTaxCents: halfTax });
        expect(result.state.refundCents - result.state.amountOwedCents).toBe(paid - halfTax);
        expect(result.state.refundCents * result.state.amountOwedCents).toBe(0);
        expect(result.summary.netBalanceCents).toBe(paid - halfTax);
      }),
    );
  });

  it("uses the requested admitted state regardless of entry order", () => {
    const co = { state: "CO", residency: "full_year" } as const;
    const ut = { state: "UT", residency: "full_year" } as const;
    for (const entries of [
      [co, ut],
      [ut, co],
    ]) {
      const result = calculateApportionedStateReturns(input, entries, context, math, modules(200, 80));
      expect(result.state.code).toBe("UT");
      expect(result.summary.netBalanceCents).toBe(-240);
    }
  });

  it("does not produce a state return for invalid dates or missing apportionment inputs", () => {
    const empty = calculateApportionedStateReturns(input, [], context, math, modules(0, 0));
    expect(empty).toMatchObject({ state: { code: "none" }, stateReturns: [], warnings: [] });
    const invalid = calculateApportionedStateReturns(
      input,
      [
        { state: "UT", residency: "part_year", apportionmentRatio: 0.5, startDate: "2025-12-31", endDate: "2025-01-01" },
        { state: "CO", residency: "nonresident" },
      ],
      context,
      math,
      modules(1_000, 0),
    );
    expect(invalid.state.code).toBe("none");
    expect(invalid.stateReturns).toEqual([]);
    expect(invalid.multiStateWarnings.filter((w) => w.code === "STATE_APPORTIONMENT_INCOMPLETE").map((w) => w.message)).toEqual([
      expect.stringContaining("dates are invalid for UT"),
      expect.stringContaining("ratio for CO"),
    ]);
  });
});
