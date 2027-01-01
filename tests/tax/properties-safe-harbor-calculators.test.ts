import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import {
  capTierAmounts,
  prorateRentalDaysCents,
  SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
  SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS,
  smallLandlordAnnualCapCents,
  smallLandlordSafeHarborAllowedCents,
} from "../../src/tax/core/safe-harbor-calculators.js";

describe("safe-harbor-calculators independent properties", () => {
  it("smallLandlordAnnualCapCents is monotonic, bounded by $10,000, and within 0.5 cents of 2%", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 150_000_000 }), fc.integer({ min: 0, max: 150_000_000 }), (a, b) => {
        const capA = smallLandlordAnnualCapCents(a);
        const capB = smallLandlordAnnualCapCents(b);
        expect(capA).toBeGreaterThanOrEqual(0);
        expect(capA).toBeLessThanOrEqual(1_000_000);
        if (a <= b) {
          expect(capA).toBeLessThanOrEqual(capB);
        }
        if (a >= 50_000_000) {
          expect(capA).toBe(1_000_000);
        } else {
          const exact = (a * 2) / 100;
          expect(Math.abs(capA - exact)).toBeLessThanOrEqual(0.5);
        }
      }),
    );
  });

  it("smallLandlordSafeHarborAllowedCents enforces election, $1M basis cliff, $10M gross-receipts cliff, and all-or-nothing annual cap", () => {
    const wholeMath = makeLineMath("wholeDollar");
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 0, max: 120_000_000 }),
        fc.integer({ min: 0, max: 1_200_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.boolean(),
        (electSafeHarbor, basis, grossReceipts, qualifying, otherMaint, useWholeDollar) => {
          const line = useWholeDollar ? wholeMath.line : (c: number) => c;
          const allowed = smallLandlordSafeHarborAllowedCents(
            {
              electSafeHarbor,
              unadjustedBuildingBasisCents: basis,
              averageAnnualGrossReceiptsCents: grossReceipts,
              qualifyingMaintenanceAndImprovementsCents: qualifying,
            },
            otherMaint,
            line,
          );
          const rBasis = line(basis);
          const rGross = line(grossReceipts);
          const rQual = line(qualifying);
          expect(allowed === 0 || allowed === rQual).toBe(true);
          if (!electSafeHarbor || rBasis <= 0 || rQual <= 0) {
            expect(allowed).toBe(0);
          }
          if (rBasis > SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS || rGross > SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS) {
            expect(allowed).toBe(0);
          }
          if (allowed > 0) {
            expect(otherMaint + rQual).toBeLessThanOrEqual(smallLandlordAnnualCapCents(rBasis));
          }
        },
      ),
    );
  });

  it("smallLandlordSafeHarborAllowedCents returns 0 when safe harbor input is undefined and hits exact boundary cliffs", () => {
    expect(smallLandlordSafeHarborAllowedCents(undefined, 0)).toBe(0);
    expect(
      smallLandlordSafeHarborAllowedCents(
        {
          electSafeHarbor: true,
          unadjustedBuildingBasisCents: SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
          averageAnnualGrossReceiptsCents: SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS,
          qualifyingMaintenanceAndImprovementsCents: 1_000_000,
        },
        0,
      ),
    ).toBe(1_000_000);
    expect(
      smallLandlordSafeHarborAllowedCents(
        {
          electSafeHarbor: true,
          unadjustedBuildingBasisCents: SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS + 1,
          averageAnnualGrossReceiptsCents: SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS,
          qualifyingMaintenanceAndImprovementsCents: 100,
        },
        0,
      ),
    ).toBe(0);
    expect(
      smallLandlordSafeHarborAllowedCents(
        {
          electSafeHarbor: true,
          unadjustedBuildingBasisCents: SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
          averageAnnualGrossReceiptsCents: SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS + 1,
          qualifyingMaintenanceAndImprovementsCents: 100,
        },
        0,
      ),
    ).toBe(0);
  });

  it("prorateRentalDaysCents is bounded, monotonic in amount and rentalDays, and half-up exact", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 400 }),
        (amount, rentalDays, totalDays) => {
          const result = prorateRentalDaysCents(amount, rentalDays, totalDays);
          expect(result).toBeGreaterThanOrEqual(0);
          expect(result).toBeLessThanOrEqual(amount);
          if (amount <= 0 || rentalDays <= 0 || totalDays <= 0) {
            expect(result).toBe(0);
          } else if (rentalDays >= totalDays) {
            expect(result).toBe(amount);
          } else {
            const diff = Math.abs(result * totalDays - amount * rentalDays);
            expect(diff * 2).toBeLessThanOrEqual(totalDays);
            const next = prorateRentalDaysCents(amount, rentalDays + 1, totalDays);
            expect(next).toBeGreaterThanOrEqual(result);
            const complementary = prorateRentalDaysCents(amount, totalDays - rentalDays, totalDays);
            expect(Math.abs(result + complementary - amount)).toBeLessThanOrEqual(1);
          }
        },
      ),
    );
  });

  it("capTierAmounts conserves total budget, never exceeds raw elements, and passes through when within cap", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 5_000_000 }), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (raw, allowed) => {
          const capped = capTierAmounts(raw, allowed);
          const rawSum = raw.reduce((acc, v) => acc + v, 0);
          const cappedSum = capped.reduce((acc, v) => acc + v, 0);
          expect(capped).toHaveLength(raw.length);
          for (let i = 0; i < raw.length; i++) {
            expect(capped[i]).toBeGreaterThanOrEqual(0);
            expect(capped[i]).toBeLessThanOrEqual(raw[i]!);
          }
          if (rawSum <= allowed) {
            expect(capped).toEqual(raw);
          } else {
            expect(cappedSum).toBe(allowed);
          }
        },
      ),
    );
  });
});
