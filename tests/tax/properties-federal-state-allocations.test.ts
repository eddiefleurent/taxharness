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
  const rentDollars = fc.integer({ min: 0, max: 20_000 }).map((dollars) => dollars * 100);
  const roundingModes = fc.constantFrom("cents" as const, "wholeDollar" as const);
  const rents = (rawP: number, rawS: number, schE: number, roy: number, mode: "cents" | "wholeDollar") => {
    const result = allocateNetMiscRentsCents(rawP, rawS, schE, roy, makeLineMath(mode));
    return [result.primaryNetMiscRentsCents, result.spouseNetMiscRentsCents] as const;
  };

  it("allocates no rents when royalties consume all of Schedule E net income", () => {
    fc.assert(
      fc.property(rentDollars, rentDollars, rentDollars, rentDollars, roundingModes, (rawP, rawS, roy, shortfall, mode) => {
        expect(rents(rawP, rawS, roy - shortfall, roy, mode)).toEqual([0, 0]);
      }),
      { numRuns: 200 },
    );
  });

  it("preserves each owner's rents when Schedule E net after royalties covers them", () => {
    fc.assert(
      fc.property(rentDollars, rentDollars, rentDollars, rentDollars, roundingModes, (rawP, rawS, roy, surplus, mode) => {
        expect(rents(rawP, rawS, roy + rawP + rawS + surplus, roy, mode)).toEqual([rawP, rawS]);
      }),
      { numRuns: 200 },
    );
  });

  it("limits rents to a smaller Schedule E net after royalties and splits it pro rata", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        roundingModes,
        (rawP, rawS, roy, fraction, mode) => {
          const total = rawP + rawS;
          const allowed = 1 + Math.floor(fraction * (total - 2));
          const [primary, spouse] = rents(rawP, rawS, roy + allowed, roy, mode);
          const tolerance = mode === "cents" ? 1 : 100;
          expect(Math.abs(primary - (allowed * rawP) / total)).toBeLessThanOrEqual(tolerance);
          expect(Math.abs(spouse - (allowed * rawS) / total)).toBeLessThanOrEqual(tolerance);
          if (mode === "cents") {
            expect(primary + spouse).toBe(allowed);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it.each([
    { label: "net above rents", schE: 500_000, roy: 50_000, expected: [300_000, 100_000] },
    { label: "net below rents", schE: 250_000, roy: 50_000, expected: [150_000, 50_000] },
    { label: "royalties equal net", schE: 50_000, roy: 50_000, expected: [0, 0] },
    { label: "Schedule E loss", schE: -120_000, roy: 0, expected: [0, 0] },
  ])("applies the Schedule E limit to a joint rental: $label", ({ schE, roy, expected }) => {
    expect(rents(300_000, 100_000, schE, roy, "cents")).toEqual(expected);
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
