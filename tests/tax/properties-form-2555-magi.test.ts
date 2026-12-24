import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { resolveForm2555MagiContext } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);
const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];
const FEIE_CAP_DOLLARS: Record<TaxYear, number> = { 2022: 112_000, 2023: 120_000, 2024: 126_500, 2025: 130_000, 2026: 132_900 };

const roundLine = (cents: number, mode: RoundingMode): number =>
  mode === "wholeDollar" ? Math.round(cents / 100) * 100 : Math.round(cents);
const halfUpDiv = (num: bigint, den: bigint, mode: RoundingMode): number => {
  if (mode === "wholeDollar") {
    const scaledDen = den * 100n;
    return Number(((num + scaledDen / 2n) / scaledDen) * 100n);
  }
  return Number((num + den / 2n) / den);
};

function oracleSocialSecurityTaxable(status: FilingStatus, agiExSsPlus911Cents: number, grossSsCents: number, mode: RoundingMode): number {
  const halfSs = halfUpDiv(BigInt(grossSsCents), 2n, mode);
  const provisional = agiExSsPlus911Cents + halfSs;
  if (status === "mfs")
    return Math.min(halfUpDiv(BigInt(grossSsCents) * 85n, 100n, mode), halfUpDiv(BigInt(provisional) * 85n, 100n, mode));
  const base1 = status === "mfj" ? d(32_000) : d(25_000);
  const base2 = status === "mfj" ? d(44_000) : d(34_000);
  if (provisional <= base1) return 0;
  const tier1Max = status === "mfj" ? d(6_000) : d(4_500);
  const tier1 = Math.min(halfSs, halfUpDiv(BigInt(provisional - base1), 2n, mode), tier1Max);
  if (provisional <= base2) return tier1;
  const tier2 = tier1 + halfUpDiv(BigInt(provisional - base2) * 85n, 100n, mode);
  return Math.min(halfUpDiv(BigInt(grossSsCents) * 85n, 100n, mode), tier2);
}

function oracleSaltCap2025Plus(year: 2025 | 2026, status: FilingStatus, magiCents: number, mode: RoundingMode): number {
  const cap = year === 2025 ? d(40_000) : d(40_400);
  const floor = d(10_000);
  const threshold = year === 2025 ? (status === "mfs" ? d(250_000) : d(500_000)) : status === "mfs" ? d(252_500) : d(505_000);
  const excess = Math.max(0, magiCents - threshold);
  const reduction = halfUpDiv(BigInt(excess) * 3n, 10n, mode);
  const singleOrJoint = Math.max(floor, cap - reduction);
  return status === "mfs" ? halfUpDiv(BigInt(singleOrJoint), 2n, mode) : singleOrJoint;
}

function oracleRatioPhaseout(maxCents: number, magiCents: number, startCents: number, endCents: number, mode: RoundingMode): number {
  if (maxCents <= 0 || magiCents >= endCents) return 0;
  if (magiCents <= startCents) return maxCents;
  const reduction = halfUpDiv(BigInt(maxCents) * BigInt(magiCents - startCents), BigInt(endCents - startCents), mode);
  return Math.max(0, maxCents - reduction);
}

const qualifyingChild = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

function expatBase(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

describe("Canonical IRC section 911 MAGI context and federal worksheet parity", () => {
  it("matches exact statutory results for the six 2025 Form 2555 reproduction scenarios", () => {
    const ssResult = calculateReturn(
      expatBase({
        w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(35_000), box2FedWithheldCents: 0 }],
        ssa1099s: [{ box5NetBenefitsCents: d(11_470.59) }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(35_000) }],
      }),
    );
    expect(ssResult.federal.agiCents).toBe(d(9_750));
    expect(ssResult.federal.socialSecurityTaxableCents).toBe(d(9_750));

    const saltResult = calculateReturn(
      expatBase({
        w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(600_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
        scheduleA: { stateAndLocalTaxesCents: d(40_000), mortgageInterestCents: d(20_000) },
      }),
    );
    expect(saltResult.federal.agiCents).toBe(d(470_000));
    expect(saltResult.federal.scheduleA?.saltMagiCents).toBe(d(600_000));
    expect(saltResult.federal.scheduleA?.saltCappedCents).toBe(d(10_000));

    const obbbResult = calculateReturn(
      expatBase({
        primaryAge: 67,
        w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(100_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
      }),
    );
    expect(obbbResult.federal.agiCents).toBe(0);
    expect(obbbResult.federal.obbbDeductions?.totalDeductionCents).toBe(d(4_500));

    const adoptionResult = calculateReturn(
      expatBase({
        w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(330_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
        adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(17_280), specialNeedsFinalized: false }] },
      }),
    );
    expect(adoptionResult.federal.agiCents).toBe(d(200_000));
    expect(adoptionResult.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0).toBe(0);
    expect(adoptionResult.federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0).toBe(0);

    const saversResult = calculateReturn(
      expatBase({
        w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
        saversCredit: { primary: { contributionsCents: d(2_000), distributionsCents: 0, ineligible: false } },
      }),
    );
    expect(saversResult.federal.agiCents).toBe(d(20_000));
    expect(saversResult.federal.individualBreaks?.saversCredit?.creditCents ?? 0).toBe(0);

    const housingOnlyInput = expatBase({
      scheduleCNetProfitCents: d(40_000),
      foreignEarnedIncome: [
        {
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignSelfEmploymentIncomeCents: d(40_000),
          housingExpensesCents: d(30_000),
          electForeignEarnedIncomeExclusion: false,
          electHousingExclusion: false,
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      federalDependentCredits: { dependents: [qualifyingChild], primaryTin: "work_ssn", specialSituations: false },
    });
    const housingOnly = calculateReturn(housingOnlyInput);
    const housingDed = housingOnly.federal.form2555?.housingDeductionCents ?? 0;
    expect(housingOnly.federal.form2555?.netExclusionCents).toBe(0);
    expect(housingDed).toBeGreaterThan(0);
    expect(housingOnly.federal.earnedIncomeCreditCents).toBe(0);
    expect(housingOnly.warnings.map((w) => w.code)).toContain("EIC_FORM_2555");
    expect(housingOnly.federal.dependentCredits.schedule8812?.lines["2b"]).toBe(housingDed);
    expect(housingOnly.federal.additionalChildTaxCreditCents).toBe(0);
    expect(housingOnly.warnings.map((w) => w.code)).toContain("ACTC_FORM_2555");
    expect(housingOnly.federal.niitMagiCents).toBe(housingOnly.federal.agiCents);
  });

  it("blocks readyToFile on unresolved Form 2555 MAGI conflicts or review warnings and unblocks when confirmed", () => {
    const conflictDraft = expatBase({
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
      scheduleA: { stateAndLocalTaxesCents: d(20_000), foreignEarnedIncomeExclusionCents: d(100_000) },
    });
    const conflictResult = calculateReturn(conflictDraft);
    const conflictPlan = buildFilingPlan(conflictDraft, conflictResult);
    expect(conflictPlan.readyToFile).toBe(false);
    expect(conflictPlan.blockingReasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(["FORM_2555_MAGI_CONFLICT", "FORM_2555_MAGI_REVIEW"]),
    );

    const reviewDraft = expatBase({
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
      iraDeduction: { primary: { traditionalContributionCents: d(7_000), taxableCompensationOverrideCents: d(20_000) } },
    });
    const reviewResult = calculateReturn(reviewDraft);
    expect(reviewResult.warnings.map((w) => w.code)).toContain("FORM_2555_MAGI_REVIEW");
    expect(buildFilingPlan(reviewDraft, reviewResult).readyToFile).toBe(false);

    const confirmedDraft: TaxReturnInputDraft = { ...reviewDraft, reviewedWarnings: ["FORM_2555_MAGI_REVIEW"] };
    const confirmedPlan = buildFilingPlan(confirmedDraft, calculateReturn(confirmedDraft));
    expect(confirmedPlan.blockingReasons.map((r) => r.code)).not.toContain("FORM_2555_MAGI_REVIEW");
    expect(confirmedPlan.readyToFile).toBe(true);

    const cleanStructuredIra = expatBase({
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(130_000) }],
      iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
    });
    const cleanResult = calculateReturn(cleanStructuredIra);
    expect(cleanResult.warnings.map((w) => w.code)).not.toContain("FORM_2555_MAGI_REVIEW");
    expect(buildFilingPlan(cleanStructuredIra, cleanResult).readyToFile).toBe(true);
  });

  it("property: Social Security provisional income adds back section 911 across years, statuses, and rounding modes", () => {
    runProperty({
      name: "Form 2555 Social Security IRC 86(b)(2)(B) oracle",
      runs: 80,
      baseSeed: 0x911_0086,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(MODES),
        foreignWagesCents: rng.int(d(15_000), d(110_000)),
        domesticWagesCents: rng.int(0, d(25_000)),
        grossSsCents: rng.int(d(5_000), d(35_000)),
      }),
      check: ({ taxYear, filingStatus, roundingMode, foreignWagesCents, domesticWagesCents, grossSsCents }) => {
        const res = calculateReturn(
          expatBase({
            taxYear,
            filingStatus,
            roundingMode,
            w2s: [
              {
                id: "w1",
                employer: "E",
                owner: "primary",
                box1WagesCents: foreignWagesCents + domesticWagesCents,
                box2FedWithheldCents: 0,
              },
            ],
            ssa1099s: [{ box5NetBenefitsCents: grossSsCents }],
            foreignEarnedIncome: [
              { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWagesCents },
            ],
          }),
        );
        const wagesLine = roundLine(foreignWagesCents + domesticWagesCents, roundingMode);
        const ssLine = roundLine(grossSsCents, roundingMode);
        const expectedTaxable = oracleSocialSecurityTaxable(filingStatus, wagesLine, ssLine, roundingMode);
        expect(res.federal.socialSecurityTaxableCents).toBe(expectedTaxable);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("property: SALT phase-down and OBBBA phaseouts add back section 911 while charitable and medical limits stay on raw AGI", () => {
    runProperty({
      name: "Form 2555 SALT and OBBBA phaseout oracle",
      runs: 60,
      baseSeed: 0x911_0164,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(MODES),
        domesticCents: rng.int(d(220_000), d(520_000)),
        foreignCents: rng.int(d(30_000), d(120_000)),
        charityCashCents: rng.int(d(5_000), d(300_000)),
      }),
      check: ({ taxYear, filingStatus, roundingMode, domesticCents, foreignCents, charityCashCents }) => {
        const res = calculateReturn(
          expatBase({
            taxYear,
            filingStatus,
            roundingMode,
            w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: domesticCents + foreignCents, box2FedWithheldCents: 0 }],
            foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignCents }],
            scheduleA: { stateAndLocalTaxesCents: d(45_000), charitableCashCents: charityCashCents, medicalExpensesCents: d(50_000) },
          }),
        );
        const excluded = Math.min(roundLine(foreignCents, roundingMode), d(FEIE_CAP_DOLLARS[taxYear]));
        const totalWages = roundLine(domesticCents + foreignCents, roundingMode);
        const rawAgi = totalWages - excluded;
        expect(res.federal.agiCents).toBe(rawAgi);
        expect(res.federal.scheduleA?.saltMagiCents).toBe(rawAgi + excluded);
        expect(res.federal.scheduleA?.saltCappedCents).toBe(oracleSaltCap2025Plus(taxYear, filingStatus, rawAgi + excluded, roundingMode));
        const expectedMedical = Math.max(0, roundLine(d(50_000), roundingMode) - halfUpDiv(BigInt(rawAgi) * 3n, 40n, roundingMode));
        expect(res.federal.scheduleA?.medicalDeductibleCents).toBe(expectedMedical);
      },
    });

    const nonItemizer2026 = calculateReturn(
      expatBase({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: d(101_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
        obbbDeductions: {
          qualifiedTipsCents: d(10_000),
          qualifiedOvertimeCents: d(10_000),
          qualifiedAutoLoanInterestCents: d(5_000),
          nonItemizerCharitableCashCents: d(1_000),
        },
      }),
    );
    expect(nonItemizer2026.federal.agiCents).toBe(d(1_000));
    expect(nonItemizer2026.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(600));
    expect(nonItemizer2026.federal.obbbDeductions?.autoLoanInterestDeductionCents).toBe(d(4_800));
  });

  it("property: IRA/Roth MAGI, IRA compensation cap, Student Loan Interest, Education, PTC, Saver's, and Adoption add back section 911 without double-counting", () => {
    runProperty({
      name: "Form 2555 IRA, Student Loan, Education, PTC, Saver's, and Adoption oracle",
      runs: 50,
      baseSeed: 0x911_0219,
      generate: (rng) => ({
        roundingMode: rng.pick(MODES),
        foreignWagesCents: rng.int(d(75_000), d(120_000)),
        domesticWagesCents: rng.int(d(5_000), d(20_000)),
      }),
      check: ({ roundingMode, foreignWagesCents, domesticWagesCents }) => {
        const totalWages = roundLine(foreignWagesCents + domesticWagesCents, roundingMode);
        const excl = roundLine(foreignWagesCents, roundingMode);
        const rawAgi = totalWages - excl;
        const magi = rawAgi + excl;

        const sliRes = calculateReturn(
          expatBase({
            roundingMode,
            w2s: [
              {
                id: "w1",
                employer: "E",
                owner: "primary",
                box1WagesCents: foreignWagesCents + domesticWagesCents,
                box2FedWithheldCents: 0,
              },
            ],
            foreignEarnedIncome: [
              { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWagesCents },
            ],
            studentLoanInterest: { interestPaidCents: d(2_500), form1098EReceived: true, disqualified: false },
          }),
        );
        expect(sliRes.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(magi);
        expect(sliRes.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(
          oracleRatioPhaseout(d(2_500), magi, d(85_000), d(100_000), roundingMode),
        );

        const edRes = calculateReturn(
          expatBase({
            roundingMode,
            w2s: [
              {
                id: "w1",
                employer: "E",
                owner: "primary",
                box1WagesCents: foreignWagesCents + domesticWagesCents,
                box2FedWithheldCents: 0,
              },
            ],
            foreignEarnedIncome: [
              { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWagesCents },
            ],
            form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
          }),
        );
        const expectedAotc = oracleRatioPhaseout(d(2_500), magi, d(80_000), d(90_000), roundingMode);
        const totalEdCredit = edRes.federal.educationNonrefundableCreditCents + edRes.federal.educationRefundableCreditCents;
        expect(totalEdCredit).toBeLessThanOrEqual(expectedAotc);
        if (magi >= d(90_000)) expect(totalEdCredit).toBe(0);

        const ptcRes = calculateReturn(
          expatBase({
            roundingMode,
            w2s: [
              {
                id: "w1",
                employer: "E",
                owner: "primary",
                box1WagesCents: foreignWagesCents + domesticWagesCents,
                box2FedWithheldCents: 0,
              },
            ],
            foreignEarnedIncome: [
              { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWagesCents },
            ],
            form8962: {
              familySize: 1,
              region: "contiguous",
              annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: d(4_000) },
            },
          }),
        );
        expect(ptcRes.federal.form8962?.householdIncomeCents).toBe(magi);
      },
    });

    const iraZeroComp = calculateReturn(
      expatBase({
        w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: d(100_000), box2FedWithheldCents: 0 }],
        foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
        iraDeduction: {
          primary: { traditionalContributionCents: d(7_000), coveredByWorkplacePlan: true },
          foreignEarnedIncomeExclusionCents: d(100_000),
        },
      }),
    );
    expect(iraZeroComp.federal.individualBreaks?.iraDeduction?.primary.compensationCapCents).toBe(0);
    expect(iraZeroComp.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);
    expect(iraZeroComp.federal.individualBreaks?.iraDeduction?.magiCents).toBe(d(100_000));

    const ctx = resolveForm2555MagiContext(
      {
        form2555: {
          foreignEarnedIncomeExclusionCents: d(100_000),
          foreignHousingExclusionCents: d(5_000),
          foreignHousingDeductionCents: d(8_000),
        },
        scheduleA: {
          foreignEarnedIncomeExclusionCents: d(100_000),
          foreignHousingExclusionCents: d(5_000),
          foreignHousingDeductionCents: d(8_000),
        },
        iraDeduction: { foreignEarnedIncomeExclusionCents: d(100_000), foreignHousingExclusionOrDeductionCents: d(13_000) },
        federalDependentCredits: { form2555ExclusionCents: d(113_000) },
      },
      { line: (v) => v },
    );
    expect(ctx.hasConflict).toBe(false);
    expect(ctx.netExclusionCents).toBe(d(105_000));
    expect(ctx.housingDeductionCents).toBe(d(8_000));
    expect(ctx.totalSection911AddBackCents).toBe(d(113_000));
    expect(ctx.niitNetAddBackCents).toBe(d(105_000));
    expect(ctx.hasSection911Benefit).toBe(true);
  });

  it("matches exact Form 2441 statutory outcomes when Form 2555 excludes foreign wages or housing", () => {
    const mfjCare = (
      taxYear: TaxYear,
      spouseWages: number,
      foreign: NonNullable<TaxReturnInputDraft["foreignEarnedIncome"]>[number],
      expenses = d(6_000),
      box10 = 0,
    ) =>
      calculateReturn(
        expatBase({
          taxYear,
          filingStatus: "mfj",
          w2s: [
            {
              id: "p",
              employer: "US Co",
              owner: "primary",
              box1WagesCents: d(120_000),
              box2FedWithheldCents: 0,
              ...(box10 > 0 && { box10DependentCareBenefitsCents: box10 }),
            },
            { id: "s", employer: "Foreign Co", owner: "spouse", box1WagesCents: spouseWages, box2FedWithheldCents: 0 },
          ],
          foreignEarnedIncome: [foreign],
          dependentCareExpensesCents: expenses,
          dependentCareQualifyingPersons: 2,
        }),
      );

    const mfj2025ZeroCredit = mfjCare(2025, d(80_000), {
      owner: "spouse",
      qualifyingTest: "bona_fide_residence",
      qualifyingDays: 365,
      foreignEarnedWagesCents: d(80_000),
    });
    expect(mfj2025ZeroCredit.federal.form2441?.spouseEarnedIncomeCents).toBe(0);
    expect(mfj2025ZeroCredit.federal.form2441?.earnedIncomeLimitCents).toBe(0);
    expect(mfj2025ZeroCredit.federal.form2441?.creditCents).toBe(0);

    const mfj2026Box10 = mfjCare(
      2026,
      d(80_000),
      { owner: "spouse", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(80_000) },
      d(7_500),
      d(7_500),
    );
    expect(mfj2026Box10.federal.form2441?.excludedEmployerBenefitsCents).toBe(0);
    expect(mfj2026Box10.federal.form2441?.taxableEmployerBenefitsCents).toBe(d(7_500));
    expect(mfj2026Box10.federal.form2441?.creditCents).toBe(0);

    const nonQualifying = mfjCare(2025, d(80_000), {
      owner: "spouse",
      qualifyingTest: "physical_presence",
      qualifyingDays: 200,
      physicalPresenceFullDays: 200,
      foreignEarnedWagesCents: d(80_000),
    });
    expect(nonQualifying.federal.form2441?.spouseEarnedIncomeCents).toBe(d(80_000));
    expect(nonQualifying.federal.form2441?.creditCents).toBe(d(1_200));

    const housingExcl = mfjCare(2025, d(135_000), {
      owner: "spouse",
      qualifyingTest: "bona_fide_residence",
      qualifyingDays: 365,
      foreignEarnedWagesCents: d(135_000),
      housingExpensesCents: d(30_000),
      electHousingExclusion: true,
    });
    expect(housingExcl.federal.form2441?.spouseEarnedIncomeCents).toBe(0);
    expect(housingExcl.federal.form2441?.creditCents).toBe(0);
  });

  it("property: Form 2441 subtracts per-owner Form 2555 exclusions across 2022-2026 for full/partial FEIE, Box 10 benefits, and deemed months", () => {
    const oracleForm2441Rate = (year: TaxYear, agiCents: number): number => {
      if (year < 2026) return agiCents <= d(15_000) ? 35 : Math.max(20, 35 - Math.ceil((agiCents - d(15_000)) / d(2_000)));
      let rate = agiCents > d(15_000) ? Math.max(35, 50 - Math.ceil((agiCents - d(15_000)) / d(2_000))) : 50;
      if (agiCents > d(150_000)) rate = Math.max(20, rate - Math.ceil((agiCents - d(150_000)) / d(4_000)));
      return rate;
    };

    runProperty({
      name: "Form 2441 earned income minus IRC 911 exclusion oracle",
      runs: 100,
      baseSeed: 0x911_2441,
      generate: (rng) => {
        const taxYear = rng.pick(YEARS);
        const cap = d(FEIE_CAP_DOLLARS[taxYear]);
        const mode = rng.pick(["full", "partial", "overExcluded"] as const);
        const spouseForeignWagesCents = mode === "partial" ? cap + rng.int(d(500), d(8_000)) : rng.int(d(20_000), cap);
        const spouseW2WagesCents =
          mode === "overExcluded" ? Math.max(0, spouseForeignWagesCents - rng.int(d(1_000), d(10_000))) : spouseForeignWagesCents;
        return {
          taxYear,
          roundingMode: rng.pick(MODES),
          qualifyingPersons: rng.pick([1, 2] as const),
          primaryWagesCents: rng.int(d(60_000), d(160_000)),
          spouseW2WagesCents,
          spouseForeignWagesCents,
          box10Cents: rng.pick([0, rng.int(d(1_000), d(7_500))]),
          expensesCents: rng.int(d(1_500), d(9_000)),
          spouseDeemedMonths: rng.pick([0, rng.int(1, 12)]),
        };
      },
      check: (c) => {
        const res = calculateReturn(
          expatBase({
            taxYear: c.taxYear,
            filingStatus: "mfj",
            roundingMode: c.roundingMode,
            w2s: [
              {
                id: "p",
                employer: "US Co",
                owner: "primary",
                box1WagesCents: c.primaryWagesCents,
                box2FedWithheldCents: 0,
                box10DependentCareBenefitsCents: c.box10Cents,
              },
              { id: "s", employer: "Foreign Co", owner: "spouse", box1WagesCents: c.spouseW2WagesCents, box2FedWithheldCents: 0 },
            ],
            foreignEarnedIncome: [
              {
                owner: "spouse",
                qualifyingTest: "bona_fide_residence",
                qualifyingDays: c.taxYear % 4 === 0 ? 366 : 365,
                foreignEarnedWagesCents: c.spouseForeignWagesCents,
              },
            ],
            dependentCareExpensesCents: c.expensesCents,
            dependentCareQualifyingPersons: c.qualifyingPersons,
            dependentCareSpouseStudentOrDisabledMonths: c.spouseDeemedMonths,
          }),
        );
        const primaryLine = roundLine(c.primaryWagesCents, c.roundingMode);
        const spouseLine = roundLine(c.spouseW2WagesCents, c.roundingMode);
        const excl = Math.min(roundLine(c.spouseForeignWagesCents, c.roundingMode), d(FEIE_CAP_DOLLARS[c.taxYear]));
        const expectedSpouseEarned = Math.max(
          Math.max(0, spouseLine - excl),
          c.spouseDeemedMonths * (c.qualifyingPersons === 1 ? d(250) : d(500)),
        );
        const expectedLimit = Math.min(primaryLine, expectedSpouseEarned);
        const box10Line = roundLine(c.box10Cents, c.roundingMode);
        const expensesLine = roundLine(c.expensesCents, c.roundingMode);
        const expectedExclBen = Math.min(box10Line, expensesLine, c.taxYear >= 2026 ? d(7_500) : d(5_000), expectedLimit);
        const expectedEligible = Math.min(
          expensesLine - expectedExclBen,
          Math.max(0, (c.qualifyingPersons === 1 ? d(3_000) : d(6_000)) - expectedExclBen),
          expectedLimit,
        );
        const expectedTentative = halfUpDiv(
          BigInt(expectedEligible) * BigInt(oracleForm2441Rate(c.taxYear, res.federal.agiCents)),
          100n,
          c.roundingMode,
        );
        expect(res.federal.form2441?.primaryEarnedIncomeCents).toBe(primaryLine);
        expect(res.federal.form2441?.spouseEarnedIncomeCents).toBe(expectedSpouseEarned);
        expect(res.federal.form2441?.earnedIncomeLimitCents).toBe(expectedLimit);
        expect(res.federal.form2441?.excludedEmployerBenefitsCents).toBe(expectedExclBen);
        expect(res.federal.form2441?.taxableEmployerBenefitsCents).toBe(Math.max(0, box10Line - expectedExclBen));
        expect(res.federal.form2441?.eligibleExpensesCents).toBe(expectedEligible);
        expect(res.federal.form2441?.tentativeCreditCents).toBe(expectedTentative);
        expect(res.invariants).toEqual([]);
      },
    });
  });
});
