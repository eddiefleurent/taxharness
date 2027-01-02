import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applicableFigureBpsFor, repaymentCapCentsFor } from "../../src/tax/core/form-8962-helpers.js";
import type { RepaymentCapTier } from "../../src/tax/core/form-8962-params.js";
import type { TaxYear } from "../../src/tax/core/tax-year.js";

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const IRA_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025];
const TIERS: readonly RepaymentCapTier[] = ["single", "other"];

describe("form-8962-helpers independent properties", () => {
  it("applicableFigureBpsFor is monotonic on [0, 400], floors fractional percentages, and clamps negative FPL", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_YEARS), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }), (taxYear, a, b) => {
        const bpsA = applicableFigureBpsFor(taxYear, a);
        const bpsB = applicableFigureBpsFor(taxYear, b);
        expect(bpsA).not.toBeNull();
        expect(bpsB).not.toBeNull();
        expect(bpsA!).toBeGreaterThanOrEqual(0);
        expect(bpsA!).toBeLessThanOrEqual(1000);
        if (a <= b) {
          expect(bpsA!).toBeLessThanOrEqual(bpsB!);
        }
      }),
    );

    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_YEARS),
        fc.integer({ min: 0, max: 399 }),
        fc.integer({ min: 1, max: 99 }),
        (taxYear, whole, frac) => {
          expect(applicableFigureBpsFor(taxYear, whole + frac / 100)).toBe(applicableFigureBpsFor(taxYear, whole));
        },
      ),
    );

    fc.assert(
      fc.property(fc.constantFrom(...ALL_YEARS), fc.integer({ min: -500, max: 0 }), (taxYear, neg) => {
        expect(applicableFigureBpsFor(taxYear, neg)).toBe(applicableFigureBpsFor(taxYear, 0));
      }),
    );
  });

  it("enforces IRA 8.5% cap in 2022-2025 and the statutory 400% FPL cliff in 2026", () => {
    fc.assert(
      fc.property(fc.constantFrom(...IRA_YEARS), fc.integer({ min: 400, max: 2000 }), (taxYear, fpl) => {
        expect(applicableFigureBpsFor(taxYear, fpl)).toBe(850);
      }),
    );

    fc.assert(
      fc.property(fc.constantFrom(...IRA_YEARS), fc.integer({ min: 0, max: 149 }), (taxYear, fpl) => {
        expect(applicableFigureBpsFor(taxYear, fpl)).toBe(0);
      }),
    );

    expect(applicableFigureBpsFor(2026, 0)).toBe(210);
    expect(applicableFigureBpsFor(2026, 132)).toBe(210);
    expect(applicableFigureBpsFor(2026, 133)).toBe(314);
    expect(applicableFigureBpsFor(2026, 400)).toBe(996);
    fc.assert(
      fc.property(fc.integer({ min: 401, max: 2000 }), (fpl) => {
        expect(applicableFigureBpsFor(2026, fpl)).toBeNull();
      }),
    );
  });

  it("matches published Form 8962 applicable figure endpoints and half-up midpoint interpolation", () => {
    for (const year of IRA_YEARS) {
      expect(applicableFigureBpsFor(year, 150)).toBe(0);
      expect(applicableFigureBpsFor(year, 175)).toBe(100);
      expect(applicableFigureBpsFor(year, 200)).toBe(200);
      expect(applicableFigureBpsFor(year, 225)).toBe(300);
      expect(applicableFigureBpsFor(year, 250)).toBe(400);
      expect(applicableFigureBpsFor(year, 275)).toBe(500);
      expect(applicableFigureBpsFor(year, 300)).toBe(600);
      expect(applicableFigureBpsFor(year, 350)).toBe(725);
      expect(applicableFigureBpsFor(year, 400)).toBe(850);
    }
    expect(applicableFigureBpsFor(2026, 150)).toBe(419);
    expect(applicableFigureBpsFor(2026, 200)).toBe(660);
    expect(applicableFigureBpsFor(2026, 250)).toBe(844);
    expect(applicableFigureBpsFor(2026, 300)).toBe(996);
  });

  it("repaymentCapCentsFor is monotonic across FPL bands, doubles for non-single tiers, and is null at >=400% or in 2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...IRA_YEARS),
        fc.constantFrom(...TIERS),
        fc.integer({ min: 0, max: 399 }),
        fc.integer({ min: 0, max: 399 }),
        (taxYear, tier, a, b) => {
          const capA = repaymentCapCentsFor(taxYear, tier, a);
          const capB = repaymentCapCentsFor(taxYear, tier, b);
          expect(capA).not.toBeNull();
          expect(capB).not.toBeNull();
          expect(capA!).toBeGreaterThan(0);
          if (a <= b) {
            expect(capA!).toBeLessThanOrEqual(capB!);
          }
        },
      ),
    );

    fc.assert(
      fc.property(fc.constantFrom(...IRA_YEARS), fc.integer({ min: 0, max: 399 }), (taxYear, fpl) => {
        const single = repaymentCapCentsFor(taxYear, "single", fpl)!;
        const other = repaymentCapCentsFor(taxYear, "other", fpl)!;
        expect(other).toBe(single * 2);
      }),
    );

    fc.assert(
      fc.property(fc.constantFrom(...ALL_YEARS), fc.constantFrom(...TIERS), fc.integer({ min: 400, max: 2000 }), (taxYear, tier, fpl) => {
        expect(repaymentCapCentsFor(taxYear, tier, fpl)).toBeNull();
      }),
    );

    fc.assert(
      fc.property(fc.constantFrom(...TIERS), fc.integer({ min: 0, max: 600 }), (tier, fpl) => {
        expect(repaymentCapCentsFor(2026, tier, fpl)).toBeNull();
      }),
    );

    expect(repaymentCapCentsFor(2024, "single", 199)).toBe(37_500);
    expect(repaymentCapCentsFor(2024, "single", 200)).toBe(95_000);
    expect(repaymentCapCentsFor(2024, "single", 300)).toBe(157_500);
    expect(repaymentCapCentsFor(2025, "other", 199)).toBe(75_000);
    expect(repaymentCapCentsFor(2025, "other", 200)).toBe(195_000);
    expect(repaymentCapCentsFor(2025, "other", 300)).toBe(325_000);
  });
});
