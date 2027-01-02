import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  form1040BalanceLines,
  form1040Line1aCents,
  form1040Line38PenaltyCents,
  form1040NetBalanceCents,
} from "../../src/tax/form-1040-balance.js";
import type { Federal1040Result } from "../../src/tax/results.js";

function makeFederalStub(overrides: {
  wagesCents?: number;
  totalPaymentsCents?: number;
  totalTaxCents?: number;
  refundOrOwedCents?: number;
  roundingMode?: "cents" | "wholeDollar";
  form2441Benefits?: number;
  form4137Tips?: number;
  form8919Wages?: number;
  excessDeferrals?: number;
  clergyHousing?: number;
  estimatedPenaltyCents?: number;
  letIrsCalculatePenalty?: boolean;
}): Federal1040Result {
  const totalPaymentsCents = overrides.totalPaymentsCents ?? 0;
  const totalTaxCents = overrides.totalTaxCents ?? 0;
  return {
    wagesCents: overrides.wagesCents ?? 0,
    totalPaymentsCents,
    totalTaxCents,
    refundOrOwedCents: overrides.refundOrOwedCents ?? totalPaymentsCents - totalTaxCents,
    roundingMode: overrides.roundingMode ?? "cents",
    form2441: overrides.form2441Benefits !== undefined ? { taxableEmployerBenefitsCents: overrides.form2441Benefits } : undefined,
    form4137: overrides.form4137Tips !== undefined ? { unreportedTipsIncomeCents: overrides.form4137Tips } : undefined,
    form8919: overrides.form8919Wages !== undefined ? { totalWagesCents: overrides.form8919Wages } : undefined,
    electiveDeferrals: overrides.excessDeferrals !== undefined ? { totalTaxableExcessAddBackCents: overrides.excessDeferrals } : undefined,
    clergyTax: overrides.clergyHousing !== undefined ? { taxableExcessHousingAllowanceCents: overrides.clergyHousing } : undefined,
    form2210:
      overrides.estimatedPenaltyCents !== undefined || overrides.letIrsCalculatePenalty !== undefined
        ? { estimatedPenaltyCents: overrides.estimatedPenaltyCents ?? 0, letIrsCalculatePenalty: overrides.letIrsCalculatePenalty ?? false }
        : undefined,
  } as unknown as Federal1040Result;
}

describe("form-1040-balance independent properties", () => {
  it("form1040Line1aCents reconciles Form 1040 Line 1z minus non-1a wage components", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (wagesCents, form2441Benefits, form4137Tips, form8919Wages, excessDeferrals, clergyHousing) => {
          const stub = makeFederalStub({ wagesCents, form2441Benefits, form4137Tips, form8919Wages, excessDeferrals, clergyHousing });
          const line1a = form1040Line1aCents(stub);
          expect(line1a + form2441Benefits + form4137Tips + form8919Wages + excessDeferrals + clergyHousing).toBe(wagesCents);
        },
      ),
    );

    expect(form1040Line1aCents(makeFederalStub({ wagesCents: 12_345_600 }))).toBe(12_345_600);
  });

  it("form1040Line38PenaltyCents and form1040NetBalanceCents gate Line 38 penalty on letIrsCalculatePenalty", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5_000_000, max: 5_000_000 }),
        fc.integer({ min: -100_000, max: 500_000 }),
        fc.boolean(),
        (refundOrOwedCents, estimatedPenaltyCents, letIrsCalculatePenalty) => {
          const stub = makeFederalStub({ refundOrOwedCents, estimatedPenaltyCents, letIrsCalculatePenalty });
          const penalty = form1040Line38PenaltyCents(stub);
          const net = form1040NetBalanceCents(stub);
          expect(penalty).toBeGreaterThanOrEqual(0);
          if (letIrsCalculatePenalty || estimatedPenaltyCents <= 0) {
            expect(penalty).toBe(0);
          } else {
            expect(penalty).toBe(estimatedPenaltyCents);
          }
          expect(net).toBe(refundOrOwedCents - penalty);
        },
      ),
    );
  });

  it("form1040BalanceLines preserves conservation, mutual exclusivity, whole-dollar alignment, and monotonicity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: -50_000, max: 500_000 }),
        fc.boolean(),
        fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
        (totalPaymentsCents, totalTaxCents, estimatedPenaltyCents, letIrsCalculatePenalty, roundingMode) => {
          const stub = makeFederalStub({ totalPaymentsCents, totalTaxCents, estimatedPenaltyCents, letIrsCalculatePenalty, roundingMode });
          const lines = form1040BalanceLines(stub);
          expect(lines.overpaymentCents).toBeGreaterThanOrEqual(0);
          expect(lines.refundCents).toBeGreaterThanOrEqual(0);
          expect(lines.owedCents).toBeGreaterThanOrEqual(0);
          expect(lines.penaltyCents).toBeGreaterThanOrEqual(0);
          expect(lines.refundCents === 0 || lines.owedCents === 0).toBe(true);
          expect(lines.refundCents - lines.owedCents).toBe(lines.balanceCents - lines.penaltyCents);
          if (roundingMode === "wholeDollar") {
            expect(Math.abs(lines.balanceCents) % 100).toBe(0);
            expect(lines.overpaymentCents % 100).toBe(0);
            expect(lines.refundCents % 100).toBe(0);
            expect(lines.owedCents % 100).toBe(0);
            expect(lines.penaltyCents % 100).toBe(0);
          }

          const morePayments = form1040BalanceLines(
            makeFederalStub({
              totalPaymentsCents: totalPaymentsCents + 10_000,
              totalTaxCents,
              estimatedPenaltyCents,
              letIrsCalculatePenalty,
              roundingMode,
            }),
          );
          expect(morePayments.refundCents).toBeGreaterThanOrEqual(lines.refundCents);
          expect(morePayments.owedCents).toBeLessThanOrEqual(lines.owedCents);
        },
      ),
    );
  });
});
