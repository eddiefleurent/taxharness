import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (amount: number): number => amount * 100;
const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const ALL_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

const F8815_PHASEOUT_ORACLE: Record<TaxYear, Record<FilingStatus, readonly [number, number] | null>> = {
  2022: {
    single: [dollars(85_800), dollars(100_800)],
    hoh: [dollars(85_800), dollars(100_800)],
    mfj: [dollars(128_650), dollars(158_650)],
    mfs: null,
  },
  2023: {
    single: [dollars(91_850), dollars(106_850)],
    hoh: [dollars(91_850), dollars(106_850)],
    mfj: [dollars(137_800), dollars(167_800)],
    mfs: null,
  },
  2024: {
    single: [dollars(96_800), dollars(111_800)],
    hoh: [dollars(96_800), dollars(111_800)],
    mfj: [dollars(145_200), dollars(175_200)],
    mfs: null,
  },
  2025: {
    single: [dollars(99_500), dollars(114_500)],
    hoh: [dollars(99_500), dollars(114_500)],
    mfj: [dollars(149_250), dollars(179_250)],
    mfs: null,
  },
  2026: {
    single: [dollars(101_800), dollars(116_800)],
    hoh: [dollars(101_800), dollars(116_800)],
    mfj: [dollars(152_650), dollars(182_650)],
    mfs: null,
  },
};

function halfUpDiv(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

function ssTaxableOracle(
  status: FilingStatus,
  mfsLivedApart: boolean,
  grossBenefitsCents: number,
  magiExSsCents: number,
  taxExemptInterestCents = 0,
): number {
  if (grossBenefitsCents <= 0) return 0;
  const halfBenefits = halfUpDiv(BigInt(grossBenefitsCents), 2n);
  const combined = magiExSsCents + taxExemptInterestCents + halfBenefits;
  const maxTaxable = halfUpDiv(BigInt(grossBenefitsCents) * 85n, 100n);
  if (status === "mfs" && !mfsLivedApart) {
    if (combined <= 0) return 0;
    return Math.min(maxTaxable, halfUpDiv(BigInt(combined) * 85n, 100n));
  }
  const [base, adjustedBase] = status === "mfj" ? [dollars(32_000), dollars(44_000)] : [dollars(25_000), dollars(34_000)];
  if (combined <= base) return 0;
  const excessOverBase = combined - base;
  const tier1 = Math.min(halfBenefits, halfUpDiv(BigInt(excessOverBase), 2n));
  if (combined <= adjustedBase) return tier1;
  const tier1Cap = halfUpDiv(BigInt(adjustedBase - base), 2n);
  const tier2 = halfUpDiv(BigInt(combined - adjustedBase) * 85n, 100n);
  return Math.min(maxTaxable, Math.min(tier1, tier1Cap) + tier2);
}

function ratioReductionOracle(maxCents: number, incomeCents: number, startCents: number, endCents: number): number {
  if (incomeCents <= startCents) return maxCents;
  if (incomeCents >= endCents) return 0;
  const reduction = halfUpDiv(BigInt(maxCents) * BigInt(incomeCents - startCents), BigInt(endCents - startCents));
  return Math.max(0, maxCents - reduction);
}

function form8582AllowanceOracle(status: FilingStatus, magiCents: number, lossCents: number): number {
  const [maximum, zeroAt] = status === "mfs" ? [dollars(12_500), dollars(75_000)] : [dollars(25_000), dollars(150_000)];
  const room = Math.max(0, zeroAt - magiCents);
  return Math.min(lossCents, maximum, halfUpDiv(BigInt(room), 2n));
}

function iraCoveredSingle2025Oracle(magiCents: number, contributionCents: number): number {
  const statutoryCap = dollars(7_000);
  const start = dollars(79_000);
  const end = dollars(89_000);
  if (magiCents <= start) return Math.min(contributionCents, statutoryCap);
  if (magiCents >= end) return 0;
  const range = BigInt(end - start);
  const remaining = BigInt(end - magiCents);
  const units = (BigInt(statutoryCap) * remaining + range * 1_000n - 1n) / (range * 1_000n);
  const limit = Math.min(statutoryCap, Math.max(dollars(200), Number(units) * 1_000));
  return Math.min(contributionCents, limit);
}

function baseDraft(year: TaxYear, status: FilingStatus, wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: year,
    filingStatus: status,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

describe("Social Security provisional income section 137 and 135 add-backs", () => {
  it("adds reconciled section 137 adoption and manual section 135 savings bond exclusions to Social Security provisional income across 2022 to 2026", () => {
    runProperty({
      name: "ss-magi-sec137-and-manual-sec135-2022-2026",
      runs: 180,
      baseSeed: 0x0086_0137,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_STATUSES);
        const mfsLivedApart = status === "mfs" ? rng.int(0, 1) === 1 : false;
        const isJoint = status === "mfj";
        return {
          year,
          status,
          mfsLivedApart,
          wagesCents: dollars(rng.int(isJoint ? 12_000 : 8_000, isJoint ? 38_000 : 30_000)),
          ssGrossCents: dollars(rng.int(6_000, 32_000)),
          taxExemptInterestCents: rng.pick([0, dollars(rng.int(200, 3_000))]),
          iraAdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          f8815AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          f8582AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          iraBondCents: rng.pick([0, dollars(rng.int(500, 8_000))]),
          f8582BondCents: rng.pick([0, dollars(rng.int(500, 8_000))]),
        };
      },
      check: (s) => {
        const hasIra = s.iraAdoptionCents > 0 || s.iraBondCents > 0;
        const hasF8582 = s.f8582AdoptionCents > 0 || s.f8582BondCents > 0;
        const result = calculateReturn(
          baseDraft(s.year, s.status, s.wagesCents, {
            ...(s.status === "mfs" && { mfsLivedApartAllYear: s.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
            ...(s.taxExemptInterestCents > 0 && {
              form1099Ints: [{ id: "muni", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: s.taxExemptInterestCents }],
            }),
            ...(hasIra && {
              iraDeduction: { excludedEmployerAdoptionBenefitsCents: s.iraAdoptionCents, excludedSavingsBondInterestCents: s.iraBondCents },
            }),
            ...(s.f8815AdoptionCents > 0 && { form8815: { excludedEmployerAdoptionBenefitsCents: s.f8815AdoptionCents } }),
            ...(hasF8582 && {
              form8582MagiAdjustments: {
                excludedEmployerAdoptionBenefitsCents: s.f8582AdoptionCents,
                excludedSavingsBondInterestCents: s.f8582BondCents,
              },
            }),
          }),
        );
        expect(result.invariants).toEqual([]);
        const expectedAdoption = Math.max(s.iraAdoptionCents, s.f8815AdoptionCents, s.f8582AdoptionCents);
        const expectedBond = Math.max(s.iraBondCents, s.f8582BondCents);
        const expectedTaxableSs = ssTaxableOracle(
          s.status,
          s.mfsLivedApart,
          s.ssGrossCents,
          s.wagesCents + expectedAdoption + expectedBond,
          s.taxExemptInterestCents,
        );
        expect(result.federal.socialSecurityTaxableCents).toBe(expectedTaxableSs);
        expect(result.federal.agiCents).toBe(s.wagesCents + expectedTaxableSs);
      },
    });
  });

  it("does not double-count Form 8815 bond interest in Social Security MAGI while reconciling Form 8815 adoption benefits across 2022 to 2026", () => {
    runProperty({
      name: "ss-and-form8815-no-double-count-2022-2026",
      runs: 160,
      baseSeed: 0x0086_8815,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_STATUSES);
        const mfsLivedApart = status === "mfs" ? rng.int(0, 1) === 1 : false;
        const isJoint = status === "mfj";
        return {
          year,
          status,
          mfsLivedApart,
          wagesCents: dollars(rng.int(isJoint ? 100_000 : 75_000, isJoint ? 155_000 : 110_000)),
          bondInterestCents: dollars(rng.int(1_000, 8_000)),
          ssGrossCents: dollars(rng.int(4_000, 24_000)),
          f8815AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          iraAdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          f8582AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000))]),
          iraBondCents: rng.pick([0, dollars(rng.int(500, 12_000))]),
          f8582BondCents: rng.pick([0, dollars(rng.int(500, 12_000))]),
        };
      },
      check: (s) => {
        const result = calculateReturn(
          baseDraft(s.year, s.status, s.wagesCents, {
            ...(s.status === "mfs" && { mfsLivedApartAllYear: s.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
            form1099Ints: [{ id: "b1", payer: "Treasury", box1InterestCents: s.bondInterestCents }],
            form8815: {
              totalProceedsCents: s.bondInterestCents,
              interestRedeemedCents: s.bondInterestCents,
              qualifiedHigherEducationExpensesCents: s.bondInterestCents,
              nontaxableEducationalBenefitsCents: 0,
              excludedEmployerAdoptionBenefitsCents: s.f8815AdoptionCents,
            },
            ...((s.iraAdoptionCents > 0 || s.iraBondCents > 0) && {
              iraDeduction: { excludedEmployerAdoptionBenefitsCents: s.iraAdoptionCents, excludedSavingsBondInterestCents: s.iraBondCents },
            }),
            ...((s.f8582AdoptionCents > 0 || s.f8582BondCents > 0) && {
              form8582MagiAdjustments: {
                excludedEmployerAdoptionBenefitsCents: s.f8582AdoptionCents,
                excludedSavingsBondInterestCents: s.f8582BondCents,
              },
            }),
          }),
        );
        expect(result.invariants).toEqual([]);
        const expectedAdoption = Math.max(s.f8815AdoptionCents, s.iraAdoptionCents, s.f8582AdoptionCents);
        const expectedTaxableSs = ssTaxableOracle(
          s.status,
          s.mfsLivedApart,
          s.ssGrossCents,
          s.wagesCents + s.bondInterestCents + expectedAdoption,
        );
        const f8815Range = F8815_PHASEOUT_ORACLE[s.year][s.status];
        const expectedF8815Magi = s.wagesCents + s.bondInterestCents + expectedTaxableSs + expectedAdoption;
        const expectedApplied = f8815Range ? ratioReductionOracle(s.bondInterestCents, expectedF8815Magi, f8815Range[0], f8815Range[1]) : 0;
        expect(result.federal.socialSecurityTaxableCents).toBe(expectedTaxableSs);
        expect(result.federal.form8815?.magiCents).toBe(expectedF8815Magi);
        expect(result.federal.form8815?.appliedExclusionCents).toBe(expectedApplied);
        expect(result.federal.agiCents).toBe(s.wagesCents + s.bondInterestCents + expectedTaxableSs - expectedApplied);
      },
    });
  });

  it("reconciles manual section 135 savings bond exclusions across iraDeduction and form8582MagiAdjustments for Form 8582", () => {
    runProperty({
      name: "form8582-manual-savings-bond-cross-object-parity",
      runs: 140,
      baseSeed: 0x8582_0135,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_STATUSES);
        const mfs = status === "mfs";
        return {
          year,
          status,
          wagesCents: dollars(rng.int(mfs ? 45_000 : 95_000, mfs ? 74_000 : 148_000)),
          lossCents: dollars(rng.int(5_000, 30_000)),
          iraBondCents: rng.pick([0, dollars(rng.int(1_000, 15_000))]),
          f8582BondCents: rng.pick([0, dollars(rng.int(1_000, 15_000))]),
        };
      },
      check: (s) => {
        const result = calculateReturn(
          baseDraft(s.year, s.status, s.wagesCents, {
            ...(s.status === "mfs" && { mfsLivedApartAllYear: true, scheduleEMfsLivedApartAllYear: true }),
            passiveActivities: [
              {
                id: "r1",
                name: "Rental",
                currentIncomeOrLossCents: -s.lossCents,
                priorSuspendedLossCents: 0,
                activeRentalParticipation: true,
                materialParticipation: false,
                disposedInFull: false,
              },
            ],
            ...(s.iraBondCents > 0 && { iraDeduction: { excludedSavingsBondInterestCents: s.iraBondCents } }),
            ...(s.f8582BondCents > 0 && { form8582MagiAdjustments: { excludedSavingsBondInterestCents: s.f8582BondCents } }),
          }),
        );
        expect(result.invariants).toEqual([]);
        const expectedBond = Math.max(s.iraBondCents, s.f8582BondCents);
        const expectedMagi = s.wagesCents + expectedBond;
        const expectedAllowance = form8582AllowanceOracle(s.status, expectedMagi, s.lossCents);
        expect(result.federal.form8582?.magiCents).toBe(expectedMagi);
        expect(result.federal.form8582?.specialAllowanceCents).toBe(expectedAllowance);
        expect(result.federal.passiveLossAllowedCents).toBe(expectedAllowance);
      },
    });
  });

  it("converges the Social Security and IRA deduction fixed point when section 137 and 135 exclusions raise taxable Social Security", () => {
    runProperty({
      name: "ss-ira-fixed-point-with-sec137-sec135",
      runs: 80,
      baseSeed: 0x0086_0219,
      generate: (rng) => ({
        wagesCents: dollars(rng.int(18_000, 72_000)),
        ssGrossCents: dollars(rng.int(10_000, 28_000)),
        iraContributionCents: dollars(rng.int(2_000, 7_000)),
        adoptionCents: dollars(rng.int(2_000, 16_000)),
        manualBondCents: dollars(rng.int(1_000, 6_000)),
      }),
      check: (s) => {
        const result = calculateReturn(
          baseDraft(2025, "single", s.wagesCents, {
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
            iraDeduction: {
              primary: { traditionalContributionCents: s.iraContributionCents, coveredByWorkplacePlan: true, age: 40 },
              excludedEmployerAdoptionBenefitsCents: s.adoptionCents,
              excludedSavingsBondInterestCents: s.manualBondCents,
            },
          }),
        );
        expect(result.invariants).toEqual([]);
        let iraDed = 0;
        let ssTaxable = 0;
        for (let i = 0; i < 20; i++) {
          ssTaxable = ssTaxableOracle("single", false, s.ssGrossCents, s.wagesCents - iraDed + s.adoptionCents + s.manualBondCents);
          const iraMagi = s.wagesCents + ssTaxable + s.adoptionCents + s.manualBondCents;
          const nextIraDed = iraCoveredSingle2025Oracle(iraMagi, s.iraContributionCents);
          if (nextIraDed === iraDed) break;
          iraDed = nextIraDed;
        }
        expect(result.federal.socialSecurityTaxableCents).toBe(ssTaxable);
        expect(result.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(iraDed);
        expect(result.federal.agiCents).toBe(s.wagesCents + ssTaxable - iraDed);
      },
    });
  });
});
