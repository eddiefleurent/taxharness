import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function baseInput(overrides: Record<string, unknown> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
    ...overrides,
  });
}

describe("IRC 121(d)(7) care-facility residency exception", () => {
  it("counts licensed care facility months toward 24-month use test only when actual residence use is at least 12 months", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 36 }),
        fc.integer({ min: 0, max: 48 }),
        fc.integer({ min: 50_000_00, max: 350_000_00 }),
        (actualUseMonths, careMonths, gainCents) => {
          const basisCents = 200_000_00;
          const res = calculateReturn(
            baseInput({
              homeSale: {
                salePriceCents: basisCents + gainCents,
                adjustedBasisCents: basisCents,
                ownershipMonths: 48,
                useMonths: actualUseMonths,
                incapableOfSelfCareInLicensedFacility: true,
                careFacilityMonths: careMonths,
                holdingPeriodMonths: 48,
              },
            }),
          );
          const hs = res.federal.individualBreaks?.homeSale;
          expect(hs !== undefined).toBe(true);
          if (!hs) return;

          const effectiveUse = actualUseMonths >= 12 ? actualUseMonths + careMonths : actualUseMonths;
          const expectedQualified = effectiveUse >= 24;
          const expectedExcluded = expectedQualified ? Math.min(gainCents, 250_000_00) : 0;

          expect(hs.careFacilityRuleApplied).toBe(actualUseMonths >= 12 && careMonths > 0);
          expect(hs.effectiveUseMonths).toBe(effectiveUse);
          expect(hs.excludedGainCents).toBe(expectedExcluded);
          expect(hs.taxableCapitalGainCents).toBe(gainCents - expectedExcluded);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("supports MFJ full $500,000 exclusion when both spouses satisfy the 1-of-5-year care-facility rule", () => {
    const res = calculateReturn(
      baseInput({
        filingStatus: "mfj",
        homeSale: {
          salePriceCents: 750_000_00,
          adjustedBasisCents: 300_000_00,
          ownershipMonths: 48,
          useMonths: 14,
          incapableOfSelfCareInLicensedFacility: true,
          careFacilityMonths: 18,
          spouseOwnershipMonths: 48,
          spouseUseMonths: 15,
          spouseIncapableOfSelfCareInLicensedFacility: true,
          spouseCareFacilityMonths: 12,
          holdingPeriodMonths: 48,
        },
      }),
    );
    const hs = res.federal.individualBreaks?.homeSale;
    expect(hs?.careFacilityRuleApplied).toBe(true);
    expect(hs?.excludedGainCents).toBe(450_000_00);
    expect(hs?.taxableCapitalGainCents).toBe(0);
  });

  it("does not apply care-facility rule when actual residence use is fewer than 12 months", () => {
    const res = calculateReturn(
      baseInput({
        homeSale: {
          salePriceCents: 400_000_00,
          adjustedBasisCents: 200_000_00,
          ownershipMonths: 36,
          useMonths: 10,
          incapableOfSelfCareInLicensedFacility: true,
          careFacilityMonths: 24,
          holdingPeriodMonths: 36,
        },
      }),
    );
    expect(res.federal.individualBreaks?.homeSale?.careFacilityRuleApplied).toBe(false);
    expect(res.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(0);
  });
});

describe("IRC 121(d)(9) military / Foreign Service extended duty 10-year suspension", () => {
  it("extends lookback window by up to 120 months (180 months total) and grants full exclusion when 24-month tests are met", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 120 }),
        fc.integer({ min: 24, max: 60 }),
        fc.integer({ min: 50_000_00, max: 300_000_00 }),
        (suspensionMonths, useMonths, gainCents) => {
          const basisCents = 250_000_00;
          const res = calculateReturn(
            baseInput({
              homeSale: {
                salePriceCents: basisCents + gainCents,
                adjustedBasisCents: basisCents,
                ownershipMonths: useMonths + suspensionMonths,
                useMonths,
                militaryExtendedDutySuspensionMonths: suspensionMonths,
                holdingPeriodMonths: useMonths + suspensionMonths,
              },
            }),
          );
          const hs = res.federal.individualBreaks?.homeSale;
          expect(hs !== undefined).toBe(true);
          if (!hs) return;

          expect(hs.militarySuspensionApplied).toBe(true);
          expect(hs.lookbackWindowMonths).toBe(60 + suspensionMonths);
          expect(hs.excludedGainCents).toBe(Math.min(gainCents, 250_000_00));
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("IRC 163(h)(4)(A) boat or RV as qualified second home mortgage interest", () => {
  it("matches independent oracle for facility checks, rented personal-use threshold, and shared acquisition-debt cap", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 120 }),
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 1_000_00, max: 20_000_00 }),
        fc.integer({ min: 50_000_00, max: 500_000_00 }),
        (hasSleep, hasCook, hasToilet, rented, personalDays, rentalDaysRaw, boatInterestCents, boatBalanceCents) => {
          const rentalDays = rented ? Math.max(1, rentalDaysRaw) : 0;
          const primaryInterestCents = 18_000_00;
          const primaryBalanceCents = 500_000_00;
          const input = baseInput({
            scheduleA: {
              stateAndLocalTaxesCents: 10_000_00,
              mortgageInterestCents: primaryInterestCents,
              mortgageAverageBalanceCents: primaryBalanceCents,
              secondHomeBoatOrRv: {
                interestCents: boatInterestCents,
                averageBalanceCents: boatBalanceCents,
                hasSleepingSpace: hasSleep,
                hasCookingFacilities: hasCook,
                hasToiletFacilities: hasToilet,
                rentedDuringYear: rented,
                personalUseDays: personalDays,
                rentalDays,
              },
            },
          });
          const res = calculateReturn(input);
          const sa = res.federal.scheduleA;
          expect(sa !== undefined).toBe(true);
          if (!sa) return;

          const facilitiesOk = hasSleep && hasCook && hasToilet;
          const useOk = !rented || (personalDays > 14 && personalDays * 10 > rentalDays);
          const qualified = facilitiesOk && useOk;

          expect(sa.secondHomeBoatOrRvQualified).toBe(qualified);
          const combinedInterest = qualified ? primaryInterestCents + boatInterestCents : primaryInterestCents;
          const combinedBalance = qualified ? primaryBalanceCents + boatBalanceCents : primaryBalanceCents;
          const cap = 750_000_00;
          const pub936RatioMilli = Number((2n * BigInt(cap) * 1000n + BigInt(combinedBalance)) / (2n * BigInt(combinedBalance)));
          const expectedDeductible =
            combinedBalance > cap ? Math.min(combinedInterest, Math.round((combinedInterest * pub936RatioMilli) / 1000)) : combinedInterest;

          expect(sa.mortgageInterestCents).toBe(expectedDeductible);
          if (!qualified) {
            expect(res.warnings.some((w) => w.code === "SECOND_HOME_BOAT_RV_INELIGIBLE")).toBe(true);
          } else {
            expect(res.warnings.some((w) => w.code === "SECOND_HOME_BOAT_RV_INELIGIBLE")).toBe(false);
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it("enforces $375,000 shared acquisition-debt cap for MFS filers with a qualified boat or RV", () => {
    const res = calculateReturn(
      baseInput({
        filingStatus: "mfs",
        scheduleA: {
          stateAndLocalTaxesCents: 5_000_00,
          mortgageInterestCents: 15_000_00,
          mortgageAverageBalanceCents: 300_000_00,
          secondHomeBoatOrRv: {
            interestCents: 10_000_00,
            averageBalanceCents: 200_000_00,
            hasSleepingSpace: true,
            hasCookingFacilities: true,
            hasToiletFacilities: true,
            rentedDuringYear: false,
          },
        },
      }),
    );
    expect(res.federal.scheduleA?.secondHomeBoatOrRvQualified).toBe(true);
    expect(res.federal.scheduleA?.mortgageInterestCents).toBe(18_750_00);
  });

  it("does not reclassify post-2017 primary mortgage debt as pre-2017 when a boat/RV second home is grandfathered", () => {
    const res = calculateReturn(
      baseInput({
        scheduleA: {
          stateAndLocalTaxesCents: 10_000_00,
          mortgageInterestCents: 30_000_00,
          mortgageAverageBalanceCents: 600_000_00,
          secondHomeBoatOrRv: {
            interestCents: 25_000_00,
            averageBalanceCents: 500_000_00,
            preDec2017Grandfathered: true,
            hasSleepingSpace: true,
            hasCookingFacilities: true,
            hasToiletFacilities: true,
            rentedDuringYear: false,
          },
        },
      }),
    );
    const sa = res.federal.scheduleA;
    expect(sa?.secondHomeBoatOrRvQualified).toBe(true);
    expect(sa?.mortgageDebtLimitCents).toBe(750_000_00);
    expect(sa?.mortgageInterestCents).toBe(37_510_00);
    expect(sa?.mortgageInterestDisallowedCents).toBe(17_490_00);
  });
});
