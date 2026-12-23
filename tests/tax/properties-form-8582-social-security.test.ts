import { describe, expect, it } from "vitest";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  TAX_YEARS,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function buildBaseReturn(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  wagesCents: number,
  rentalLossCents: number,
  ssGrossCents: number,
  useActivities: boolean,
): TaxReturnInputDraft {
  const mfs = filingStatus === "mfs";
  return {
    taxYear,
    filingStatus,
    roundingMode,
    state: "none",
    mfsLivedApartAllYear: mfs ? true : undefined,
    scheduleEMfsLivedApartAllYear: mfs,
    w2s: wagesCents > 0 ? [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }] : [],
    ssa1099s: ssGrossCents > 0 ? [{ recipient: "primary", box5NetBenefitsCents: ssGrossCents, box6FederalTaxWithheldCents: 0 }] : [],
    ...(useActivities
      ? {
          passiveActivities: [
            {
              id: "r1",
              name: "Rental 1",
              currentIncomeOrLossCents: -rentalLossCents,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: true,
              materialParticipation: false,
              disposedInFull: false,
            },
          ],
        }
      : { scheduleEOrdinaryIncomeCents: -rentalLossCents, scheduleEActiveRentalParticipation: true }),
  };
}

describe("Form 8582 and IRC 86 Social Security statutory interaction", () => {
  it("excludes IRC 86 taxable Social Security from Form 8582 MAGI across all 20 year/status pairs and both rounding modes", () => {
    runProperty({
      name: "Form 8582 MAGI invariance to SSA-1099 benefits under IRC 469(i)(3)(E)(i)",
      runs: 240,
      baseSeed: 2026_8582,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const isMfs = filingStatus === "mfs";
        const wagesCents = isMfs ? rng.int(4_000_000, 8_000_000) : rng.int(9_000_000, 16_000_000);
        const rentalLossCents = rng.int(500_000, 3_000_000);
        const ssGrossCents = rng.int(1_000_000, 5_000_000);
        const useActivities = rng.bool(0.5);
        return { taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities };
      },
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities }) => {
        const withoutSs = calculateReturn(
          buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, 0, useActivities),
        );
        const withSs = calculateReturn(
          buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities),
        );
        expect(withoutSs.invariants).toEqual([]);
        expect(withSs.invariants).toEqual([]);
        expect(withSs.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThan(0);
        expect(withSs.federal.passiveLossAllowedCents).toBe(withoutSs.federal.passiveLossAllowedCents);
        expect(withSs.federal.passiveLossDisallowedCents).toBe(withoutSs.federal.passiveLossDisallowedCents);
        expect(withSs.federal.scheduleEOrdinaryIncomeCents).toBe(withoutSs.federal.scheduleEOrdinaryIncomeCents);
        if (useActivities) {
          expect(withSs.federal.form8582?.specialAllowanceCents).toBe(withoutSs.federal.form8582?.specialAllowanceCents);
        }
        expect(withSs.federal.agiCents).toBe(withoutSs.federal.agiCents + (withSs.federal.socialSecurityTaxableCents ?? 0));
      },
    });
  });

  it("reduces or holds IRC 86 taxable Social Security when allowed Form 8582 rental loss lowers Schedule E income", () => {
    runProperty({
      name: "Allowed Form 8582 rental loss lowers IRC 86 provisional income under IRC 86(b)(2)",
      runs: 200,
      baseSeed: 2026_8583,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const wagesCents = rng.int(1_500_000, 6_000_000);
        const rentalLossCents = rng.int(500_000, 2_500_000);
        const ssGrossCents = rng.int(1_000_000, 4_500_000);
        const useActivities = rng.bool(0.5);
        return { taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities };
      },
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities }) => {
        const noRental = calculateReturn(buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, 0, ssGrossCents, false));
        const withRental = calculateReturn(
          buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, ssGrossCents, useActivities),
        );
        expect(noRental.invariants).toEqual([]);
        expect(withRental.invariants).toEqual([]);
        expect(withRental.federal.passiveLossAllowedCents).toBeGreaterThan(0);
        expect(withRental.federal.socialSecurityTaxableCents ?? 0).toBeLessThanOrEqual(noRental.federal.socialSecurityTaxableCents ?? 0);
      },
    });
  });

  it("covers every (year, filingStatus, roundingMode) combination deterministically in the Form 8582 phaseout band", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        for (const roundingMode of ROUNDING_MODES) {
          const isMfs = filingStatus === "mfs";
          const wagesCents = isMfs ? 6_000_000 : 12_000_000;
          const rentalLossCents = 2_500_000;
          const expectedAllowance = isMfs ? 750_000 : 1_500_000;
          const noSs = calculateReturn(buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, 0, false));
          const withSs = calculateReturn(
            buildBaseReturn(taxYear, filingStatus, roundingMode, wagesCents, rentalLossCents, 3_000_000, false),
          );
          expect(noSs.invariants).toEqual([]);
          expect(withSs.invariants).toEqual([]);
          expect(noSs.federal.passiveLossAllowedCents).toBe(expectedAllowance);
          expect(withSs.federal.passiveLossAllowedCents).toBe(expectedAllowance);
          expect(withSs.federal.socialSecurityTaxableCents).toBe(2_550_000);
        }
      }
    }
  });
});
