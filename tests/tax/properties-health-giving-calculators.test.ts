import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ablePovertyLineCapCents, capLtcPremiumsCents, ltcAnnualCapForAgeCents } from "../../src/tax/core/health-giving-calculators.js";
import type { TaxYear } from "../../src/tax/core/tax-year.js";

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

describe("health-giving-calculators independent properties", () => {
  it("ltcAnnualCapForAgeCents is monotonic in age, strictly steps at IRC 213(d)(10) cutoffs, and defaults undefined to <=40", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_YEARS),
        fc.integer({ min: 0, max: 110 }),
        fc.integer({ min: 0, max: 110 }),
        (taxYear, ageA, ageB) => {
          const capA = ltcAnnualCapForAgeCents(taxYear, ageA);
          const capB = ltcAnnualCapForAgeCents(taxYear, ageB);
          expect(capA).toBeGreaterThan(0);
          if (ageA <= ageB) {
            expect(capA).toBeLessThanOrEqual(capB);
          }
        },
      ),
    );

    for (const taxYear of ALL_YEARS) {
      expect(ltcAnnualCapForAgeCents(taxYear, undefined)).toBe(ltcAnnualCapForAgeCents(taxYear, 40));
      expect(ltcAnnualCapForAgeCents(taxYear, 40)).toBeLessThan(ltcAnnualCapForAgeCents(taxYear, 41));
      expect(ltcAnnualCapForAgeCents(taxYear, 50)).toBeLessThan(ltcAnnualCapForAgeCents(taxYear, 51));
      expect(ltcAnnualCapForAgeCents(taxYear, 60)).toBeLessThan(ltcAnnualCapForAgeCents(taxYear, 61));
      expect(ltcAnnualCapForAgeCents(taxYear, 70)).toBeLessThan(ltcAnnualCapForAgeCents(taxYear, 71));
    }

    expect(ltcAnnualCapForAgeCents(2024, 35)).toBe(47_000);
    expect(ltcAnnualCapForAgeCents(2024, 45)).toBe(88_000);
    expect(ltcAnnualCapForAgeCents(2024, 55)).toBe(176_000);
    expect(ltcAnnualCapForAgeCents(2024, 65)).toBe(471_000);
    expect(ltcAnnualCapForAgeCents(2024, 75)).toBe(588_000);

    expect(ltcAnnualCapForAgeCents(2025, 40)).toBe(48_000);
    expect(ltcAnnualCapForAgeCents(2025, 50)).toBe(90_000);
    expect(ltcAnnualCapForAgeCents(2025, 60)).toBe(180_000);
    expect(ltcAnnualCapForAgeCents(2025, 70)).toBe(481_000);
    expect(ltcAnnualCapForAgeCents(2025, 71)).toBe(602_000);
  });

  it("capLtcPremiumsCents conserves paid premiums, respects prior used cap, and disallows non-qualified contracts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -50_000, max: 1_000_000 }),
        fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
        fc.constantFrom(...ALL_YEARS),
        fc.boolean(),
        fc.integer({ min: 0, max: 800_000 }),
        (premiumsPaidCents, age, taxYear, qualifiedContract, priorUsedCapCents) => {
          const result = capLtcPremiumsCents(premiumsPaidCents, age, taxYear, qualifiedContract, priorUsedCapCents);
          const effectivePaid = Math.max(0, premiumsPaidCents);
          expect(result.annualCapCents).toBe(ltcAnnualCapForAgeCents(taxYear, age));
          expect(result.allowedCents + result.disallowedCents).toBe(effectivePaid);
          expect(result.remainingCapCents).toBeGreaterThanOrEqual(0);
          expect(result.remainingCapCents).toBeLessThanOrEqual(result.annualCapCents);
          expect(result.allowedCents).toBeGreaterThanOrEqual(0);
          expect(result.allowedCents).toBeLessThanOrEqual(result.remainingCapCents);
          if (!qualifiedContract || effectivePaid === 0) {
            expect(result.allowedCents).toBe(0);
            expect(result.disallowedCents).toBe(effectivePaid);
          }
        },
      ),
    );
  });

  it("capLtcPremiumsCents is monotonic in premiums paid and anti-monotonic in priorUsedCapCents", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 800_000 }),
        fc.integer({ min: 0, max: 800_000 }),
        fc.integer({ min: 20, max: 90 }),
        fc.constantFrom(...ALL_YEARS),
        (paidA, paidB, priorA, priorB, age, taxYear) => {
          const [loPaid, hiPaid] = paidA <= paidB ? [paidA, paidB] : [paidB, paidA];
          const [loPrior, hiPrior] = priorA <= priorB ? [priorA, priorB] : [priorB, priorA];
          expect(capLtcPremiumsCents(loPaid, age, taxYear, true, loPrior).allowedCents).toBeLessThanOrEqual(
            capLtcPremiumsCents(hiPaid, age, taxYear, true, loPrior).allowedCents,
          );
          expect(capLtcPremiumsCents(hiPaid, age, taxYear, true, hiPrior).allowedCents).toBeLessThanOrEqual(
            capLtcPremiumsCents(hiPaid, age, taxYear, true, loPrior).allowedCents,
          );
        },
      ),
    );
  });

  it("ablePovertyLineCapCents orders contiguous < hawaii < alaska and is non-decreasing across tax years", () => {
    for (let i = 0; i < ALL_YEARS.length; i++) {
      const year = ALL_YEARS[i]!;
      const contiguous = ablePovertyLineCapCents(year);
      const hawaii = ablePovertyLineCapCents(year, "hawaii");
      const alaska = ablePovertyLineCapCents(year, "alaska");
      expect(contiguous).toBe(ablePovertyLineCapCents(year, "contiguous"));
      expect(contiguous).toBeGreaterThan(0);
      expect(contiguous).toBeLessThan(hawaii);
      expect(hawaii).toBeLessThan(alaska);
      if (i > 0) {
        const prev = ALL_YEARS[i - 1]!;
        expect(contiguous).toBeGreaterThanOrEqual(ablePovertyLineCapCents(prev, "contiguous"));
        expect(hawaii).toBeGreaterThanOrEqual(ablePovertyLineCapCents(prev, "hawaii"));
        expect(alaska).toBeGreaterThanOrEqual(ablePovertyLineCapCents(prev, "alaska"));
      }
    }
  });
});
