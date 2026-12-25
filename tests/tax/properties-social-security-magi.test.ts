import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (amount: number): number => amount * 100;
const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
type ExtendedStatus = FilingStatus | "qss";
const ALL_EXTENDED_STATUSES: readonly ExtendedStatus[] = ["single", "mfj", "hoh", "qss", "mfs"];
const ALL_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const ALL_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const F8815_PHASEOUT_ORACLE: Record<TaxYear, Record<ExtendedStatus, readonly [number, number] | null>> = {
  2022: {
    single: [dollars(85_800), dollars(100_800)],
    hoh: [dollars(85_800), dollars(100_800)],
    qss: [dollars(85_800), dollars(100_800)],
    mfj: [dollars(128_650), dollars(158_650)],
    mfs: null,
  },
  2023: {
    single: [dollars(91_850), dollars(106_850)],
    hoh: [dollars(91_850), dollars(106_850)],
    qss: [dollars(91_850), dollars(106_850)],
    mfj: [dollars(137_800), dollars(167_800)],
    mfs: null,
  },
  2024: {
    single: [dollars(96_800), dollars(111_800)],
    hoh: [dollars(96_800), dollars(111_800)],
    qss: [dollars(96_800), dollars(111_800)],
    mfj: [dollars(145_200), dollars(175_200)],
    mfs: null,
  },
  2025: {
    single: [dollars(99_500), dollars(114_500)],
    hoh: [dollars(99_500), dollars(114_500)],
    qss: [dollars(99_500), dollars(114_500)],
    mfj: [dollars(149_250), dollars(179_250)],
    mfs: null,
  },
  2026: {
    single: [dollars(101_800), dollars(116_800)],
    hoh: [dollars(101_800), dollars(116_800)],
    qss: [dollars(101_800), dollars(116_800)],
    mfj: [dollars(152_650), dollars(182_650)],
    mfs: null,
  },
};

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  if (cents >= 0) return Math.floor((cents + 50) / 100) * 100;
  return -Math.floor((-cents + 50) / 100) * 100;
}

function roundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  const unit = mode === "wholeDollar" ? 100n : 1n;
  const dUnit = den * unit;
  return Number(((2n * num + dUnit) / (2n * dUnit)) * unit);
}

function ssTaxableOracle(
  status: ExtendedStatus,
  mfsLivedApart: boolean,
  grossBenefitsRawCents: number,
  magiExSsCents: number,
  taxExemptInterestRawCents = 0,
  mode: RoundingMode = "cents",
): number {
  const grossBenefitsCents = roundLine(grossBenefitsRawCents, mode);
  const taxExemptInterestCents = roundLine(taxExemptInterestRawCents, mode);
  if (grossBenefitsCents <= 0) return 0;
  const halfBenefits = roundRational(BigInt(grossBenefitsCents), 2n, mode);
  const combined = magiExSsCents + taxExemptInterestCents + halfBenefits;
  const maxTaxable = roundRational(BigInt(grossBenefitsCents) * 85n, 100n, mode);
  if (status === "mfs" && !mfsLivedApart) {
    if (combined <= 0) return 0;
    return Math.min(maxTaxable, roundRational(BigInt(combined) * 85n, 100n, mode));
  }
  const [base, adjustedBase] = status === "mfj" ? [dollars(32_000), dollars(44_000)] : [dollars(25_000), dollars(34_000)];
  if (combined <= base) return 0;
  const excessOverBase = combined - base;
  const tier1 = Math.min(halfBenefits, roundRational(BigInt(excessOverBase), 2n, mode));
  if (combined <= adjustedBase) return tier1;
  const tier1Cap = roundRational(BigInt(adjustedBase - base), 2n, mode);
  const tier2 = roundRational(BigInt(combined - adjustedBase) * 85n, 100n, mode);
  return Math.min(maxTaxable, Math.min(tier1, tier1Cap) + tier2);
}

function ratioReductionOracle(
  maxCents: number,
  incomeCents: number,
  startCents: number,
  endCents: number,
  mode: RoundingMode = "cents",
): number {
  if (incomeCents <= startCents) return maxCents;
  if (incomeCents >= endCents) return 0;
  const reduction = roundRational(BigInt(maxCents) * BigInt(incomeCents - startCents), BigInt(endCents - startCents), mode);
  return Math.max(0, maxCents - reduction);
}

function form8582AllowanceOracle(status: FilingStatus, magiCents: number, lossCents: number): number {
  const [maximum, zeroAt] = status === "mfs" ? [dollars(12_500), dollars(75_000)] : [dollars(25_000), dollars(150_000)];
  const room = Math.max(0, zeroAt - magiCents);
  return Math.min(lossCents, maximum, roundRational(BigInt(room), 2n, "cents"));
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

function baseDraft(
  year: TaxYear,
  status: ExtendedStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
  roundingMode: RoundingMode = "cents",
): TaxReturnInputDraft {
  return {
    taxYear: year,
    filingStatus: status === "qss" ? "mfj" : status,
    ...(status === "qss" && { qualifyingSurvivingSpouse: true }),
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

describe("Social Security provisional income IRC 86(b)(2) exclusion add-backs", () => {
  it("adds reconciled section 137 adoption, manual section 135 savings bond, and section 931/933 possession exclusions across 2022 to 2026, all statuses, and both rounding modes", () => {
    runProperty({
      name: "ss-magi-sec137-sec135-sec931-933-2022-2026",
      runs: 220,
      baseSeed: 0x0086_0137,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_EXTENDED_STATUSES);
        const mode = rng.pick(ALL_MODES);
        const mfsLivedApart = status === "mfs" ? rng.int(0, 1) === 1 : false;
        const isJoint = status === "mfj";
        const centsJitter = mode === "wholeDollar" ? rng.pick([0, 49, 50, 75]) : 0;
        return {
          year,
          status,
          mode,
          mfsLivedApart,
          wagesCents: dollars(rng.int(isJoint ? 12_000 : 8_000, isJoint ? 38_000 : 30_000)) + centsJitter,
          ssGrossCents: dollars(rng.int(6_000, 32_000)) + centsJitter,
          taxExemptInterestCents: rng.pick([0, dollars(rng.int(200, 3_000)) + centsJitter]),
          iraAdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000)) + centsJitter]),
          f8815AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000)) + centsJitter]),
          f8582AdoptionCents: rng.pick([0, dollars(rng.int(500, 17_000)) + centsJitter]),
          iraBondCents: rng.pick([0, dollars(rng.int(500, 8_000)) + centsJitter]),
          f8582BondCents: rng.pick([0, dollars(rng.int(500, 8_000)) + centsJitter]),
          schedAPossessionCents: rng.pick([0, dollars(rng.int(500, 8_000)) + centsJitter]),
          f8582PossessionCents: rng.pick([0, dollars(rng.int(500, 8_000)) + centsJitter]),
        };
      },
      check: (s) => {
        const hasIra = s.iraAdoptionCents > 0 || s.iraBondCents > 0;
        const hasF8582 = s.f8582AdoptionCents > 0 || s.f8582BondCents > 0 || s.f8582PossessionCents > 0;
        const result = calculateReturn(
          baseDraft(
            s.year,
            s.status,
            s.wagesCents,
            {
              ...(s.status === "mfs" && { mfsLivedApartAllYear: s.mfsLivedApart }),
              ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
              ...(s.taxExemptInterestCents > 0 && {
                form1099Ints: [{ id: "muni", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: s.taxExemptInterestCents }],
              }),
              ...(hasIra && {
                iraDeduction: {
                  excludedEmployerAdoptionBenefitsCents: s.iraAdoptionCents,
                  excludedSavingsBondInterestCents: s.iraBondCents,
                },
              }),
              ...(s.f8815AdoptionCents > 0 && { form8815: { excludedEmployerAdoptionBenefitsCents: s.f8815AdoptionCents } }),
              ...(s.schedAPossessionCents > 0 && { scheduleA: { possessionIncomeExclusionCents: s.schedAPossessionCents } }),
              ...(hasF8582 && {
                form8582MagiAdjustments: {
                  excludedEmployerAdoptionBenefitsCents: s.f8582AdoptionCents,
                  excludedSavingsBondInterestCents: s.f8582BondCents,
                  possessionIncomeExclusionCents: s.f8582PossessionCents,
                },
              }),
            },
            s.mode,
          ),
        );
        expect(result.invariants).toEqual([]);
        const rWages = roundLine(s.wagesCents, s.mode);
        const expectedAdoption = Math.max(
          roundLine(s.iraAdoptionCents, s.mode),
          roundLine(s.f8815AdoptionCents, s.mode),
          roundLine(s.f8582AdoptionCents, s.mode),
        );
        const expectedBond = Math.max(roundLine(s.iraBondCents, s.mode), roundLine(s.f8582BondCents, s.mode));
        const expectedPossession = Math.max(roundLine(s.schedAPossessionCents, s.mode), roundLine(s.f8582PossessionCents, s.mode));
        const expectedTaxableSs = ssTaxableOracle(
          s.status,
          s.mfsLivedApart,
          s.ssGrossCents,
          rWages + expectedAdoption + expectedBond + expectedPossession,
          s.taxExemptInterestCents,
          s.mode,
        );
        expect(result.federal.socialSecurityTaxableCents).toBe(expectedTaxableSs);
        expect(result.federal.agiCents).toBe(rWages + expectedTaxableSs);
      },
    });
  });

  it("pins exact provisional-income tier boundaries ($25k/$34k Single/HOH/QSS/MFS-apart, $32k/$44k MFJ, $0 MFS lived-together) across 2022 to 2026", () => {
    const grossSs = dollars(20_000);
    const halfSs = dollars(10_000);
    const statusSpecs: readonly { status: ExtendedStatus; mfsLivedApart: boolean; base: number; adjustedBase: number }[] = [
      { status: "single", mfsLivedApart: false, base: dollars(25_000), adjustedBase: dollars(34_000) },
      { status: "hoh", mfsLivedApart: false, base: dollars(25_000), adjustedBase: dollars(34_000) },
      { status: "qss", mfsLivedApart: false, base: dollars(25_000), adjustedBase: dollars(34_000) },
      { status: "mfs", mfsLivedApart: true, base: dollars(25_000), adjustedBase: dollars(34_000) },
      { status: "mfj", mfsLivedApart: false, base: dollars(32_000), adjustedBase: dollars(44_000) },
      { status: "mfs", mfsLivedApart: false, base: 0, adjustedBase: 0 },
    ];
    for (const year of ALL_YEARS) {
      for (const spec of statusSpecs) {
        if (spec.base === 0) {
          const baseRes = calculateReturn(
            baseDraft(year, spec.status, 0, {
              mfsLivedApartAllYear: false,
              ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
            }),
          );
          const withAdoption = calculateReturn(
            baseDraft(year, spec.status, 0, {
              mfsLivedApartAllYear: false,
              ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
              iraDeduction: { excludedEmployerAdoptionBenefitsCents: dollars(5_000) },
            }),
          );
          expect(baseRes.federal.socialSecurityTaxableCents).toBe(dollars(8_500));
          expect(withAdoption.federal.socialSecurityTaxableCents).toBe(dollars(12_750));
          continue;
        }
        const atBaseWages = spec.base - halfSs;
        const atBase = calculateReturn(
          baseDraft(year, spec.status, atBaseWages, {
            ...(spec.status === "mfs" && { mfsLivedApartAllYear: spec.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
          }),
        );
        expect(atBase.federal.socialSecurityTaxableCents).toBe(0);

        const inTier1 = calculateReturn(
          baseDraft(year, spec.status, atBaseWages, {
            ...(spec.status === "mfs" && { mfsLivedApartAllYear: spec.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
            iraDeduction: { excludedSavingsBondInterestCents: dollars(2_000) },
          }),
        );
        expect(inTier1.federal.socialSecurityTaxableCents).toBe(dollars(1_000));

        const atTier2Edge = calculateReturn(
          baseDraft(year, spec.status, atBaseWages, {
            ...(spec.status === "mfs" && { mfsLivedApartAllYear: spec.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
            form8815: { excludedEmployerAdoptionBenefitsCents: spec.adjustedBase - spec.base },
          }),
        );
        const expectedTier1Cap = (spec.adjustedBase - spec.base) / 2;
        expect(atTier2Edge.federal.socialSecurityTaxableCents).toBe(expectedTier1Cap);

        const inTier2 = calculateReturn(
          baseDraft(year, spec.status, atBaseWages, {
            ...(spec.status === "mfs" && { mfsLivedApartAllYear: spec.mfsLivedApart }),
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: grossSs, box6FederalTaxWithheldCents: 0 }],
            form8815: { excludedEmployerAdoptionBenefitsCents: spec.adjustedBase - spec.base },
            scheduleA: { possessionIncomeExclusionCents: dollars(2_000) },
          }),
        );
        expect(inTier2.federal.socialSecurityTaxableCents).toBe(expectedTier1Cap + dollars(1_700));
      }
    }
  });

  it("does not double-count Form 8815 bond interest in Social Security MAGI while reconciling Form 8815 adoption benefits across 2022 to 2026", () => {
    runProperty({
      name: "ss-and-form8815-no-double-count-2022-2026",
      runs: 180,
      baseSeed: 0x0086_8815,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_EXTENDED_STATUSES);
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

  it("excludes section 221 student loan interest deduction from Social Security provisional income while adding back section 911 foreign exclusions", () => {
    runProperty({
      name: "ss-magi-sec221-non-subtraction-and-sec911-addback",
      runs: 120,
      baseSeed: 0x0086_0221,
      generate: (rng) => ({
        year: rng.pick(ALL_YEARS),
        wagesCents: dollars(rng.int(12_000, 36_000)),
        ssGrossCents: dollars(rng.int(8_000, 26_000)),
        sliInterestCents: dollars(rng.int(500, 2_500)),
        feieCents: rng.pick([0, dollars(rng.int(1_000, 10_000))]),
        adoptionCents: rng.pick([0, dollars(rng.int(1_000, 8_000))]),
      }),
      check: (s) => {
        const result = calculateReturn(
          baseDraft(s.year, "single", s.wagesCents, {
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
            studentLoanInterest: { interestPaidCents: s.sliInterestCents, form1098EReceived: true },
            ...(s.feieCents > 0 && { form2555: { foreignEarnedIncomeExclusionCents: s.feieCents } }),
            ...(s.adoptionCents > 0 && { form8815: { excludedEmployerAdoptionBenefitsCents: s.adoptionCents } }),
          }),
        );
        expect(result.invariants).toEqual([]);
        const expectedTaxableSs = ssTaxableOracle("single", false, s.ssGrossCents, s.wagesCents + s.feieCents + s.adoptionCents);
        const expectedSliDed = Math.min(s.sliInterestCents, dollars(2_500));
        expect(result.federal.socialSecurityTaxableCents).toBe(expectedTaxableSs);
        expect(result.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(expectedSliDed);
        expect(result.federal.agiCents).toBe(s.wagesCents + expectedTaxableSs - expectedSliDed);
      },
    });
  });

  it("reconciles manual section 135 savings bond exclusions for Form 8582 without double-counting when Form 8815 is active", () => {
    runProperty({
      name: "form8582-manual-savings-bond-cross-object-and-f8815-dedupe",
      runs: 160,
      baseSeed: 0x8582_0135,
      generate: (rng) => {
        const year = rng.pick(ALL_YEARS);
        const status = rng.pick(ALL_STATUSES);
        const mfs = status === "mfs";
        const useForm8815 = rng.int(0, 1) === 1;
        return {
          year,
          status,
          useForm8815,
          wagesCents: dollars(rng.int(mfs ? 45_000 : 95_000, mfs ? 74_000 : 148_000)),
          bondInterestCents: useForm8815 ? dollars(rng.int(1_000, 8_000)) : 0,
          lossCents: dollars(rng.int(5_000, 30_000)),
          iraBondCents: rng.pick([0, dollars(rng.int(1_000, 15_000))]),
          f8582BondCents: rng.pick([0, dollars(rng.int(1_000, 15_000))]),
        };
      },
      check: (s) => {
        const result = calculateReturn(
          baseDraft(s.year, s.status, s.wagesCents, {
            ...(s.status === "mfs" && { mfsLivedApartAllYear: true, scheduleEMfsLivedApartAllYear: true }),
            ...(s.useForm8815 && {
              form1099Ints: [{ id: "b1", payer: "Treasury", box1InterestCents: s.bondInterestCents }],
              form8815: {
                totalProceedsCents: s.bondInterestCents,
                interestRedeemedCents: s.bondInterestCents,
                qualifiedHigherEducationExpensesCents: s.bondInterestCents,
                nontaxableEducationalBenefitsCents: 0,
              },
            }),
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
        const expectedBondAddBack = s.useForm8815 ? 0 : Math.max(s.iraBondCents, s.f8582BondCents);
        const expectedMagi = s.wagesCents + s.bondInterestCents + expectedBondAddBack;
        const expectedAllowance = form8582AllowanceOracle(s.status, expectedMagi, s.lossCents);
        expect(result.federal.form8582?.magiCents).toBe(expectedMagi);
        expect(result.federal.form8582?.specialAllowanceCents).toBe(expectedAllowance);
        expect(result.federal.passiveLossAllowedCents).toBe(expectedAllowance);
      },
    });
  });

  it("converges the Social Security and IRA deduction fixed point and propagates taxable Social Security into state returns", () => {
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

    const coWithoutAdoption = calculateReturn(
      baseDraft(2025, "single", dollars(18_000), {
        state: "CO",
        primaryAge: 40,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(16_000), box6FederalTaxWithheldCents: 0 }],
      }),
    );
    const coWithAdoption = calculateReturn(
      baseDraft(2025, "single", dollars(18_000), {
        state: "CO",
        primaryAge: 40,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(16_000), box6FederalTaxWithheldCents: 0 }],
        iraDeduction: { excludedEmployerAdoptionBenefitsCents: dollars(14_000) },
      }),
    );
    const vtWithAdoption = calculateReturn(
      baseDraft(2025, "single", dollars(18_000), {
        state: "VT",
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(16_000), box6FederalTaxWithheldCents: 0 }],
        iraDeduction: { excludedEmployerAdoptionBenefitsCents: dollars(14_000) },
      }),
    );
    expect(coWithoutAdoption.invariants).toEqual([]);
    expect(coWithAdoption.invariants).toEqual([]);
    expect(vtWithAdoption.invariants).toEqual([]);
    expect(coWithoutAdoption.federal.socialSecurityTaxableCents).toBe(dollars(500));
    expect(coWithAdoption.federal.socialSecurityTaxableCents).toBe(dollars(9_600));
    expect(coWithAdoption.federal.agiCents).toBe(dollars(27_600));
    expect(coWithAdoption.state.taxableIncomeCents - coWithoutAdoption.state.taxableIncomeCents).toBe(dollars(9_100));
    expect(coWithAdoption.state.totalTaxCents).toBeGreaterThan(coWithoutAdoption.state.totalTaxCents);
    expect(vtWithAdoption.state.taxableIncomeCents).toBe(dollars(18_000) - dollars(7_650) - dollars(5_300));
  });
});
