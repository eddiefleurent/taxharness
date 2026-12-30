import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const WARNING = "FORM_2210_ANNUAL_TOTALS_ONLY";
const MISSED = "FORM_2210_SAFE_HARBOR_MISSED";

const wagesDollars = fc.integer({ min: 80_000, max: 400_000 });
const basisPoints = fc.integer({ min: 0, max: 10_000 });

function draft(wagesCents: number, withheldCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
    ...extra,
  };
}

function totalTaxFor(wagesCents: number): number {
  return calculateReturn(draft(wagesCents, 0)).federal.totalTaxCents;
}

function codesFor(input: TaxReturnInputDraft): string[] {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return result.warnings.map((warning) => warning.code);
}

function between(low: number, high: number, share: number): number {
  return low + Math.floor(((high - low) * share) / 10_000);
}

describe("Form 2210 annual-totals warning and withholding safe harbor", () => {
  it("stays silent when withholding covers 90% of current-year tax", async () => {
    await fc.assert(
      fc.asyncProperty(wagesDollars, basisPoints, fc.integer({ min: 0, max: 5_000 }), async (dollars, share, estimatedDollars) => {
        const wagesCents = dollars * 100;
        const taxCents = totalTaxFor(wagesCents);
        const withheldCents = between(Math.ceil((taxCents * 9) / 10), taxCents, share);
        const codes = codesFor(
          draft(wagesCents, withheldCents, {
            fedEstimatedPaymentsCents: estimatedDollars * 100,
            form2210: { priorYearTaxCents: taxCents * 2, priorYearAgiCents: 100_000_00 },
          }),
        );
        expect(codes).not.toContain(WARNING);
        expect(codes).not.toContain(MISSED);
      }),
      { numRuns: 40 },
    );
  });

  it("stays silent when withholding covers the 100% or 110% prior-year amount", async () => {
    await fc.assert(
      fc.asyncProperty(
        wagesDollars,
        fc.integer({ min: 20, max: 70 }),
        fc.boolean(),
        basisPoints,
        fc.integer({ min: 0, max: 5_000 }),
        async (dollars, priorPercent, highIncome, share, estimatedDollars) => {
          const wagesCents = dollars * 100;
          const taxCents = totalTaxFor(wagesCents);
          const priorTaxCents = Math.floor((taxCents * priorPercent) / 10_000) * 100;
          const requiredCents = highIncome ? (priorTaxCents / 100) * 110 : priorTaxCents;
          const withheldCents = between(requiredCents, Math.floor((taxCents * 89) / 100), share);
          const codes = codesFor(
            draft(wagesCents, withheldCents, {
              fedEstimatedPaymentsCents: estimatedDollars * 100,
              form2210: { priorYearTaxCents: priorTaxCents, priorYearAgiCents: highIncome ? 200_000_00 : 100_000_00 },
            }),
          );
          expect(codes).not.toContain(WARNING);
          expect(codes).not.toContain(MISSED);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("stays silent when the balance after withholding is under $1,000", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30_000, max: 400_000 }), fc.integer({ min: 0, max: 99_999 }), async (dollars, dueCents) => {
        const wagesCents = dollars * 100;
        const taxCents = totalTaxFor(wagesCents);
        const codes = codesFor(
          draft(wagesCents, Math.max(0, taxCents - dueCents), {
            form2210: { priorYearTaxCents: taxCents * 2, priorYearAgiCents: 100_000_00 },
          }),
        );
        expect(codes).not.toContain(WARNING);
      }),
      { numRuns: 40 },
    );
  });

  it("still warns when undated estimated payments are needed to reach the safe harbor", async () => {
    await fc.assert(
      fc.asyncProperty(
        wagesDollars,
        fc.boolean(),
        basisPoints,
        fc.boolean(),
        async (dollars, highIncome, share, viaQuarterlyWithholding) => {
          const wagesCents = dollars * 100;
          const taxCents = totalTaxFor(wagesCents);
          const priorTaxCents = Math.floor(taxCents / 200) * 100;
          const requiredCents = highIncome ? (priorTaxCents / 100) * 110 : priorTaxCents;
          const withheldCents = between(0, requiredCents - 1, share);
          const quarter = Math.floor(withheldCents / 4);
          const codes = codesFor(
            draft(wagesCents, withheldCents, {
              fedEstimatedPaymentsCents: requiredCents - withheldCents,
              form2210: {
                priorYearTaxCents: priorTaxCents,
                priorYearAgiCents: highIncome ? 200_000_00 : 100_000_00,
                ...(viaQuarterlyWithholding && { quarterlyWithholdingCents: [quarter, quarter, quarter, withheldCents - 3 * quarter] }),
              },
            }),
          );
          expect(codes).toContain(WARNING);
          expect(codes).not.toContain(MISSED);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("warns on an undated estimated payment only when quarterly withholding arrives too late", async () => {
    await fc.assert(
      fc.asyncProperty(
        wagesDollars,
        basisPoints,
        fc.integer({ min: 1, max: 500_000 }),
        fc.boolean(),
        async (dollars, share, estimatedCents, frontLoaded) => {
          const wagesCents = dollars * 100;
          const taxCents = totalTaxFor(wagesCents);
          const priorTaxCents = Math.floor(taxCents / 200) * 100;
          const withheldCents = between(priorTaxCents, taxCents - 100_000, share);
          const codes = codesFor(
            draft(wagesCents, withheldCents, {
              fedEstimatedPaymentsCents: estimatedCents,
              form2210: {
                priorYearTaxCents: priorTaxCents,
                priorYearAgiCents: 100_000_00,
                quarterlyWithholdingCents: frontLoaded ? [withheldCents, 0, 0, 0] : [0, 0, 0, withheldCents],
              },
            }),
          );
          expect(codes.includes(WARNING)).toBe(!frontLoaded);
        },
      ),
      { numRuns: 40 },
    );
  });
});
