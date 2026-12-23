import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const QCD_YEARS: readonly TaxYear[] = [2024, 2025, 2026];
const ALL_STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj", "mfs"];

function w2(id: string, owner: "primary" | "spouse", wagesCents: number) {
  return {
    id,
    owner,
    employer: "Acme Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: 0,
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
    state: "NC",
  };
}

function ira1099R(id: string, owner: "primary" | "spouse", grossCents: number, iraSepSimple = true) {
  return {
    id,
    payer: "Custodian IRA",
    owner,
    box1GrossDistributionCents: grossCents,
    box2aTaxableAmountCents: grossCents,
    box4FedWithheldCents: 0,
    box7DistributionCode: "7",
    iraSepSimple,
  };
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", ...overrides };
}

describe("IRA deduction and QCD IRS parameter tables (2022-2026)", () => {
  it("matches published IRS Notice contribution limits, catch-up limits, phaseout ranges, and QCD caps", () => {
    const expected: Array<[TaxYear, number, number, [number, number], [number, number], [number, number], number]> = [
      [2022, 600_000, 100_000, [6_800_000, 7_800_000], [10_900_000, 12_900_000], [20_400_000, 21_400_000], 10_000_000],
      [2023, 650_000, 100_000, [7_300_000, 8_300_000], [11_600_000, 13_600_000], [21_800_000, 22_800_000], 10_000_000],
      [2024, 700_000, 100_000, [7_700_000, 8_700_000], [12_300_000, 14_300_000], [23_000_000, 24_000_000], 10_500_000],
      [2025, 700_000, 100_000, [7_900_000, 8_900_000], [12_600_000, 14_600_000], [23_600_000, 24_600_000], 10_800_000],
      [2026, 750_000, 110_000, [8_100_000, 9_100_000], [12_900_000, 14_900_000], [24_200_000, 25_200_000], 11_100_000],
    ];
    for (const [year, limit, catchUp, single, mfjCov, mfjNonCov, qcdCap] of expected) {
      const p = individualBreaksParamsFor(year);
      expect(p.ira.contributionLimitCents).toBe(limit);
      expect(p.ira.catchUpLimitCents).toBe(catchUp);
      expect(p.ira.byStatus.single.coveredPhaseout).toEqual({ startCents: single[0], endCents: single[1] });
      expect(p.ira.byStatus.hoh.coveredPhaseout).toEqual({ startCents: single[0], endCents: single[1] });
      expect(p.ira.byStatus.mfj.coveredPhaseout).toEqual({ startCents: mfjCov[0], endCents: mfjCov[1] });
      expect(p.ira.byStatus.mfj.nonCoveredSpouseCoveredPhaseout).toEqual({ startCents: mfjNonCov[0], endCents: mfjNonCov[1] });
      expect(p.ira.byStatus.mfs.coveredPhaseout).toEqual({ startCents: 0, endCents: 1_000_000 });
      expect(p.qcdAnnualCapCents).toBe(qcdCap);
    }
  });
});

describe("property: Traditional & Spousal IRA deduction (IRC 219)", () => {
  it("is monotonically non-increasing in MAGI, obeys phaseout boundaries, $10 ceiling rounding, and $200 floor", () => {
    runProperty({
      name: "ira-phaseout-monotonicity-and-boundaries",
      runs: 120,
      baseSeed: 219_001,
      generate: (rng) => {
        const taxYear = rng.pick(QCD_YEARS);
        const filingStatus = rng.pick(ALL_STATUSES);
        const age50OrOlder = rng.bool();
        const covered = rng.bool(0.75);
        const spouseCovered = rng.bool(0.5);
        const mfsLivedApartAllYear = filingStatus === "mfs" && rng.bool(0.4);
        const wagesLow = rng.int(15_000, 180_000) * 100;
        const deltaWages = rng.int(0, 80_000) * 100;
        const contrib = rng.int(500, 9_000) * 100;
        return { taxYear, filingStatus, age50OrOlder, covered, spouseCovered, mfsLivedApartAllYear, wagesLow, deltaWages, contrib };
      },
      check: (c) => {
        const make = (wagesCents: number) =>
          calculateReturn(
            baseReturn({
              taxYear: c.taxYear,
              filingStatus: c.filingStatus,
              mfsLivedApartAllYear: c.mfsLivedApartAllYear,
              w2s: [w2("w1", "primary", wagesCents)],
              iraDeduction: {
                primary: { traditionalContributionCents: c.contrib, coveredByWorkplacePlan: c.covered, age50OrOlder: c.age50OrOlder },
                spouseCoveredByWorkplacePlan: c.spouseCovered,
              },
            }),
          );
        const low = make(c.wagesLow);
        const high = make(c.wagesLow + c.deltaWages);
        const iraLow = low.federal.individualBreaks!.iraDeduction!;
        const iraHigh = high.federal.individualBreaks!.iraDeduction!;
        expect(low.invariants).toEqual([]);
        expect(high.invariants).toEqual([]);
        expect(iraHigh.primary.deductionCents).toBeLessThanOrEqual(iraLow.primary.deductionCents);
        expect(iraLow.primary.deductionCents + iraLow.primary.nondeductibleContributionCents).toBeLessThanOrEqual(c.contrib);
        expect(low.federal.agiCents).toBe(low.federal.totalIncomeCents - low.federal.adjustmentsCents);

        const p = iraLow.primary;
        if (p.phaseoutStartCents !== null && p.phaseoutEndCents !== null) {
          if (iraLow.magiCents <= p.phaseoutStartCents) {
            expect(p.phaseoutDeductionLimitCents).toBe(p.statutoryLimitCents);
          } else if (iraLow.magiCents >= p.phaseoutEndCents) {
            expect(p.phaseoutDeductionLimitCents).toBe(0);
          } else {
            expect(p.phaseoutDeductionLimitCents % 1_000).toBe(0);
            expect(p.phaseoutDeductionLimitCents).toBeGreaterThanOrEqual(20_000);
            expect(p.phaseoutDeductionLimitCents).toBeLessThanOrEqual(p.statutoryLimitCents);
          }
        }
        if (iraLow.nondeductibleContributionCents > 0) {
          expect(low.warnings.some((w) => w.code === "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED")).toBe(true);
        }
        if (iraLow.excessContributionCents > 0) {
          expect(low.warnings.some((w) => w.code === "IRA_EXCESS_CONTRIBUTION")).toBe(true);
        }
      },
    });
  });

  it("enforces Kay Bailey Hutchison Spousal IRA combined compensation cap on MFJ", () => {
    runProperty({
      name: "spousal-ira-combined-compensation-cap",
      runs: 100,
      baseSeed: 219_202,
      generate: (rng) => ({
        taxYear: rng.pick(QCD_YEARS),
        primaryWages: rng.int(0, 25_000) * 100,
        spouseWages: rng.int(0, 25_000) * 100,
        primaryContrib: rng.int(0, 9_500) * 100,
        spouseContrib: rng.int(0, 9_500) * 100,
        primaryAge50: rng.bool(),
        spouseAge50: rng.bool(),
      }),
      check: (c) => {
        const res = calculateReturn(
          baseReturn({
            taxYear: c.taxYear,
            filingStatus: "mfj",
            w2s: [
              ...(c.primaryWages > 0 ? [w2("w-p", "primary", c.primaryWages)] : []),
              ...(c.spouseWages > 0 ? [w2("w-s", "spouse", c.spouseWages)] : []),
            ],
            iraDeduction: {
              primary: { traditionalContributionCents: c.primaryContrib, age50OrOlder: c.primaryAge50 },
              spouse: { traditionalContributionCents: c.spouseContrib, age50OrOlder: c.spouseAge50 },
            },
          }),
        );
        const ira = res.federal.individualBreaks!.iraDeduction!;
        const combined = c.primaryWages + c.spouseWages;
        expect(res.invariants).toEqual([]);
        expect(ira.combinedCompensationCents).toBe(combined);
        expect(ira.deductionCents).toBeLessThanOrEqual(combined);
        expect(ira.primary.deductionCents).toBeLessThanOrEqual(Math.min(c.primaryContrib, ira.primary.statutoryLimitCents));
        expect(ira.spouse!.deductionCents).toBeLessThanOrEqual(Math.min(c.spouseContrib, ira.spouse!.statutoryLimitCents));
        const swapped = calculateReturn(
          baseReturn({
            taxYear: c.taxYear,
            filingStatus: "mfj",
            w2s: [
              ...(c.spouseWages > 0 ? [w2("w-p", "primary", c.spouseWages)] : []),
              ...(c.primaryWages > 0 ? [w2("w-s", "spouse", c.primaryWages)] : []),
            ],
            iraDeduction: {
              primary: { traditionalContributionCents: c.spouseContrib, age50OrOlder: c.spouseAge50 },
              spouse: { traditionalContributionCents: c.primaryContrib, age50OrOlder: c.primaryAge50 },
            },
          }),
        );
        expect(swapped.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(ira.deductionCents);
      },
    });

    const higherEarnerCannotBorrow = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        w2s: [w2("w-p", "primary", 5_000_00), w2("w-s", "spouse", 4_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00 } },
      }),
    );
    expect(higherEarnerCannotBorrow.federal.individualBreaks!.iraDeduction!.primary.deductionCents).toBe(5_000_00);
    expect(higherEarnerCannotBorrow.federal.individualBreaks!.iraDeduction!.primary.excessContributionCents).toBe(2_000_00);
    const lowerEarnerCanUseSpousalComp = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        w2s: [w2("w-p", "primary", 4_000_00), w2("w-s", "spouse", 5_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00 } },
      }),
    );
    expect(lowerEarnerCanUseSpousalComp.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(7_000_00);
    expect(lowerEarnerCanUseSpousalComp.federal.individualBreaks!.iraDeduction!.deductionCents).toBeLessThanOrEqual(
      lowerEarnerCanUseSpousalComp.federal.individualBreaks!.iraDeduction!.combinedCompensationCents,
    );
  });

  it("applies Pub 590-A Worksheet 1-1 MAGI add-backs, SE retirement compensation reduction, and Schedule 1 line 20 export", () => {
    const withAddBacks = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 79_000_00)],
        iraDeduction: {
          primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true },
          foreignEarnedIncomeExclusionCents: 3_000_00,
          excludedSavingsBondInterestCents: 2_000_00,
        },
      }),
    );
    expect(withAddBacks.federal.individualBreaks!.iraDeduction!.magiCents).toBe(84_000_00);
    expect(withAddBacks.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(3_500_00);

    const parsed = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        scheduleCNetProfitCents: 10_000_00,
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, seRetirementDeductionCents: 4_000_00 } },
      }),
    );
    const seReduced = calculateReturn(parsed);
    const expectedSeComp = 10_000_00 - seReduced.federal.deductibleHalfSeTaxCents - 4_000_00;
    expect(seReduced.federal.individualBreaks!.iraDeduction!.primary.deductionCents).toBe(expectedSeComp);
    const s1 = mapSchedule1Fields(parsed, seReduced);
    expect(s1.divergence).toBeUndefined();
    expect(s1.text[SCHEDULE_1_FIELDS.line20IraDeduction]).toBe(formatIrsDollarString(expectedSeComp, "cents"));
  });

  it("reconciles same-year nondeductible IRA contributions with Form 8606 without double-counting", () => {
    const sameYearDist = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 100_000_00)],
        form1099Rs: [ira1099R("r1", "primary", 7_000_00, true)],
        form8606: { yearEndTraditionalIraValueCents: 0 },
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(sameYearDist.federal.individualBreaks!.iraDeduction!.nondeductibleContributionCents).toBe(7_000_00);
    expect(sameYearDist.federal.form8606!.nondeductibleBasisCents).toBe(7_000_00);
    expect(sameYearDist.federal.taxableIraAndPensionCents).toBe(0);

    const explicit8606 = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 100_000_00)],
        form8606: { nondeductibleBasisCents: 7_000_00, yearEndTraditionalIraValueCents: 7_000_00 },
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(explicit8606.federal.form8606!.nondeductibleBasisCents).toBe(7_000_00);
    expect(explicit8606.federal.form8606!.remainingBasisCarryforwardCents).toBe(7_000_00);
  });

  it("converges coupled Social Security + IRA deduction and age 70.5+ IRA + QCD anti-abuse fixed points", () => {
    const ssCoupled = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 68,
        w2s: [w2("w1", "primary", 20_000_00)],
        ssa1099s: [{ box5NetBenefitsCents: 20_000_00, box6FederalTaxWithheldCents: 0 }],
        iraDeduction: { primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: false } },
      }),
    );
    expect(ssCoupled.federal.socialSecurityTaxableCents).toBe(0);
    expect(ssCoupled.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(8_000_00);
    expect(ssCoupled.federal.agiCents).toBe(12_000_00);

    const qcdFixedPoint = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 72,
        w2s: [w2("w1", "primary", 80_000_00)],
        form1099Rs: [ira1099R("r1", "primary", 30_000_00, true)],
        iraDeduction: { primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: true } },
        qcd: { primary: { distributionCents: 30_000_00, age70HalfOrOlder: true } },
      }),
    );
    const iraFp = qcdFixedPoint.federal.individualBreaks!.iraDeduction!;
    const qcdFp = qcdFixedPoint.federal.individualBreaks!.qcd!;
    expect(iraFp.magiCents).toBe(84_000_00);
    expect(iraFp.deductionCents).toBe(4_000_00);
    expect(qcdFp.antiAbuseReductionCents).toBe(4_000_00);
    expect(qcdFp.excludedQcdCents).toBe(26_000_00);
    expect(qcdFixedPoint.federal.taxableIraAndPensionCents).toBe(4_000_00);
    expect(qcdFixedPoint.federal.agiCents).toBe(80_000_00);

    const stepBoundary = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 72,
        w2s: [w2("w1", "primary", 80_013_00)],
        form1099Rs: [ira1099R("r1", "primary", 30_000_00, true)],
        iraDeduction: { primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: true } },
        qcd: { primary: { distributionCents: 30_000_00, age70HalfOrOlder: true } },
      }),
    );
    expect(stepBoundary.federal.individualBreaks!.qcd!.primary.antiAbuseReductionCents).toBe(
      stepBoundary.federal.individualBreaks!.iraDeduction!.primary.deductionCents,
    );
  });

  it("handles MFS lived-together $0-$10k phaseout vs MFS lived-apart single rules", () => {
    const livedTogether = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        mfsLivedApartAllYear: false,
        w2s: [w2("w1", "primary", 50_000_00)],
        iraDeduction: {
          primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: false },
          spouseCoveredByWorkplacePlan: true,
        },
      }),
    );
    expect(livedTogether.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(0);
    expect(livedTogether.federal.individualBreaks!.iraDeduction!.nondeductibleContributionCents).toBe(7_000_00);
    expect(livedTogether.warnings.some((w) => w.code === "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED")).toBe(true);

    const livedTogetherLowMagi = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        mfsLivedApartAllYear: false,
        w2s: [w2("w1", "primary", 5_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 5_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(livedTogetherLowMagi.federal.individualBreaks!.iraDeduction!.primary.phaseoutDeductionLimitCents).toBe(3_500_00);
    expect(livedTogetherLowMagi.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(3_500_00);

    const livedApart = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        w2s: [w2("w1", "primary", 50_000_00)],
        iraDeduction: {
          primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: false },
          spouseCoveredByWorkplacePlan: true,
        },
      }),
    );
    expect(livedApart.federal.individualBreaks!.iraDeduction!.mfsLivedApartApplied).toBe(true);
    expect(livedApart.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(7_000_00);
  });

  it("computes IRA MAGI without circular student-loan dependency and passes post-IRA MAGI to student loan interest", () => {
    const withBoth = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 84_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
        studentLoanInterest: { interestPaidCents: 2_500_00 },
      }),
    );
    const ira = withBoth.federal.individualBreaks!.iraDeduction!;
    const sli = withBoth.federal.individualBreaks!.studentLoanInterest!;
    expect(ira.magiCents).toBe(84_000_00);
    expect(ira.deductionCents).toBe(3_500_00);
    expect(sli.magiCents).toBe(80_500_00);
    expect(sli.deductionCents).toBe(2_500_00);
    expect(withBoth.federal.adjustmentsCents).toBe(6_000_00);
    expect(withBoth.federal.agiCents).toBe(78_000_00);
  });

  it("matches exact IRS Pub 590-A Worksheet 1-2 worked examples across 2024, 2025, and 2026", () => {
    const ex2024Mid = calculateReturn(
      baseReturn({
        taxYear: 2024,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 82_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(ex2024Mid.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(3_500_00);

    const ex2024RoundUp = calculateReturn(
      baseReturn({
        taxYear: 2024,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 85_123_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(ex2024RoundUp.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(1_320_00);

    const ex2024Floor = calculateReturn(
      baseReturn({
        taxYear: 2024,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 86_800_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(ex2024Floor.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(200_00);

    const ex2025NonCoveredSpouse = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        primaryAge: 55,
        spouseAge: 55,
        w2s: [w2("w1", "primary", 241_000_00)],
        iraDeduction: {
          primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: true },
          spouse: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: false },
        },
      }),
    );
    const ira2025 = ex2025NonCoveredSpouse.federal.individualBreaks!.iraDeduction!;
    expect(ira2025.primary.deductionCents).toBe(0);
    expect(ira2025.spouse!.deductionCents).toBe(4_000_00);
    expect(ira2025.deductionCents).toBe(4_000_00);

    const ex2026CatchUp = calculateReturn(
      baseReturn({
        taxYear: 2026,
        filingStatus: "single",
        primaryAge: 52,
        w2s: [w2("w1", "primary", 86_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 8_600_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(ex2026CatchUp.federal.individualBreaks!.iraDeduction!.primary.statutoryLimitCents).toBe(8_600_00);
    expect(ex2026CatchUp.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(4_300_00);
  });
});
