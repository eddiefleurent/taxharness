import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import {
  allocateCapitalGainLossCents,
  allocateNetMiscRentsCents,
  allocateSocialSecurityTaxableCents,
  allocateStudentLoanInterestCents,
  calculateAdjustedTmtCents,
  splitJointCapitalCents,
  spouseOwnerShareCents,
} from "../../src/tax/federal-state-allocations.js";

describe("federal-state allocation properties", () => {
  it("conserves net misc rents and respects individual caps and non-negativity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: -500_000, max: 4_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (rawP, rawS, schE, roy, mode) => {
          const math = makeLineMath(mode);
          const { primaryNetMiscRentsCents, spouseNetMiscRentsCents } = allocateNetMiscRentsCents(rawP, rawS, schE, roy, math);
          const netCap = Math.min(rawP + rawS, Math.max(0, schE - roy));
          expect(primaryNetMiscRentsCents).toBeGreaterThanOrEqual(0);
          expect(spouseNetMiscRentsCents).toBeGreaterThanOrEqual(0);
          expect(primaryNetMiscRentsCents).toBeLessThanOrEqual(rawP);
          expect(spouseNetMiscRentsCents).toBeLessThanOrEqual(rawS);
          expect(primaryNetMiscRentsCents + spouseNetMiscRentsCents).toBeLessThanOrEqual(netCap);
          if (mode === "cents") {
            expect(primaryNetMiscRentsCents + spouseNetMiscRentsCents).toBe(netCap);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("conserves Social Security taxable splits in cents mode and enforces non-negativity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (pGross, sGross, rawTaxable, mode) => {
          const totalGross = pGross + sGross;
          const taxable = Math.min(rawTaxable, totalGross);
          const math = makeLineMath(mode);
          const { primarySocialSecurityTaxableCents, spouseSocialSecurityTaxableCents } = allocateSocialSecurityTaxableCents(
            pGross,
            sGross,
            taxable,
            math,
          );
          expect(primarySocialSecurityTaxableCents).toBeGreaterThanOrEqual(0);
          expect(spouseSocialSecurityTaxableCents).toBeGreaterThanOrEqual(0);
          expect(primarySocialSecurityTaxableCents).toBeLessThanOrEqual(pGross);
          expect(spouseSocialSecurityTaxableCents).toBeLessThanOrEqual(sGross);
          if (mode === "cents" && totalGross > 0) {
            expect(primarySocialSecurityTaxableCents + spouseSocialSecurityTaxableCents).toBe(taxable);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("conserves total capital across joint splits and disallowed loss allocations", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (pOwned, sOwned, jointRaw, mode) => {
          const math = makeLineMath(mode);
          const { rawPrimaryCapitalCents, rawSpouseCapitalCents } = splitJointCapitalCents(pOwned, sOwned, jointRaw, math);
          expect(rawPrimaryCapitalCents + rawSpouseCapitalCents).toBe(pOwned + sOwned + jointRaw);

          const combined = rawPrimaryCapitalCents + rawSpouseCapitalCents;
          const allowable = Math.max(combined, -300_000);
          const { primaryCapitalGainLossCents, spouseCapitalGainLossCents } = allocateCapitalGainLossCents(
            rawPrimaryCapitalCents,
            rawSpouseCapitalCents,
            combined,
            allowable,
            math,
          );
          if (mode === "cents" || combined < allowable) {
            expect(primaryCapitalGainLossCents + spouseCapitalGainLossCents).toBe(allowable);
          }
          if (combined < allowable && rawPrimaryCapitalCents >= 0 && rawSpouseCapitalCents < 0) {
            expect(primaryCapitalGainLossCents).toBe(rawPrimaryCapitalCents);
          }
          if (combined < allowable && rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents >= 0) {
            expect(spouseCapitalGainLossCents).toBe(rawSpouseCapitalCents);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("conserves student loan interest deduction and handles spouse ownership shares", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 250_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.boolean(),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (deduction, pw, sw, includesSpouse, mode) => {
          const math = makeLineMath(mode);
          const { primaryStudentLoanInterestDeductionCents, spouseStudentLoanInterestDeductionCents } = allocateStudentLoanInterestCents(
            deduction,
            pw,
            sw,
            includesSpouse,
            math,
          );
          if (!includesSpouse) {
            expect(spouseStudentLoanInterestDeductionCents).toBe(0);
          } else {
            expect(primaryStudentLoanInterestDeductionCents + spouseStudentLoanInterestDeductionCents).toBe(deduction);
          }
          if (mode === "cents") {
            expect(primaryStudentLoanInterestDeductionCents).toBeGreaterThanOrEqual(0);
            expect(primaryStudentLoanInterestDeductionCents).toBeLessThanOrEqual(deduction);
          }
          expect(spouseOwnerShareCents("primary", deduction, math)).toBe(0);
          expect(spouseOwnerShareCents("spouse", deduction, math)).toBe(deduction);
          expect(spouseOwnerShareCents(undefined, deduction, math)).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("produces non-negative monotonic adjusted TMT respecting AMT exemption and FTC floor", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 120_000_000 }),
        fc.integer({ min: 0, max: 20_000_000 }),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (amti, ftc, mode) => {
          const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: mode, state: "none" });
          const form = {
            netCapitalGainCents: 0,
            isoBargainElementCents: 0,
            privateActivityBondInterestCents: 0,
            deductionAddBackCents: 0,
            seniorDeductionAddBackCents: 0,
            amtiCents: amti,
            mfsHighIncomeAdjustmentCents: 0,
            baseExemptionCents: 0,
            exemptionReductionCents: 0,
            exemptionCents: 0,
            amtTaxableExcessCents: 0,
            tentativeMinimumTaxBeforeFtcCents: 0,
            amtForeignTaxCreditCents: ftc,
            tentativeMinimumTaxCents: 0,
            amtCents: 0,
            priorYearAmtCreditAvailableCents: 0,
            priorYearAmtCreditUsedCents: 0,
            priorYearAmtCreditCarryforwardCents: 0,
            newMinimumTaxCreditGeneratedCents: 0,
            totalMinimumTaxCreditCarryforwardCents: 0,
            amtCreditCarryforwardOutCents: 0,
          };
          const tmt = calculateAdjustedTmtCents(input, form, amti, amti);
          const higherTmt = calculateAdjustedTmtCents(input, form, amti + 10_000, amti + 10_000);
          expect(tmt).toBeGreaterThanOrEqual(0);
          expect(higherTmt).toBeGreaterThanOrEqual(tmt);
          if (amti <= 8_810_000) {
            expect(tmt).toBe(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
