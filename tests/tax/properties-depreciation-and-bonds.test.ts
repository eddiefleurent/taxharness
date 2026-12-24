import { describe, expect, it } from "vitest";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    ...overrides,
  };
}

const SECTION_179_STATUTORY: Record<TaxYear, { standardLimit: number; mfsLimit: number; phaseoutThreshold: number }> = {
  2022: { standardLimit: d(1_080_000), mfsLimit: d(540_000), phaseoutThreshold: d(2_700_000) },
  2023: { standardLimit: d(1_160_000), mfsLimit: d(580_000), phaseoutThreshold: d(2_890_000) },
  2024: { standardLimit: d(1_220_000), mfsLimit: d(610_000), phaseoutThreshold: d(3_050_000) },
  2025: { standardLimit: d(2_500_000), mfsLimit: d(1_250_000), phaseoutThreshold: d(4_000_000) },
  2026: { standardLimit: d(2_560_000), mfsLimit: d(1_280_000), phaseoutThreshold: d(4_090_000) },
};

const FORM_8815_STATUTORY: Record<TaxYear, { singleStart: number; singleEnd: number; mfjStart: number; mfjEnd: number }> = {
  2022: { singleStart: d(85_800), singleEnd: d(100_800), mfjStart: d(128_650), mfjEnd: d(158_650) },
  2023: { singleStart: d(91_850), singleEnd: d(106_850), mfjStart: d(137_800), mfjEnd: d(167_800) },
  2024: { singleStart: d(96_800), singleEnd: d(111_800), mfjStart: d(145_200), mfjEnd: d(175_200) },
  2025: { singleStart: d(99_500), singleEnd: d(114_500), mfjStart: d(149_250), mfjEnd: d(179_250) },
  2026: { singleStart: d(101_800), singleEnd: d(116_800), mfjStart: d(152_650), mfjEnd: d(182_650) },
};

describe("Form 4562 depreciation, §179 expensing, and §168(k) bonus properties", () => {
  it("enforces statutory §179 dollar limits, MFS half-limit, and dollar-for-dollar investment phaseout across 2022-2026", () => {
    runProperty({
      name: "section-179-limits-and-phaseout",
      runs: 60,
      baseSeed: 456201,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "hoh", "mfj", "mfs"] as const),
        excessOverThresholdCents: rng.pick([0, d(100_000), d(500_000), d(1_500_000), d(3_000_000)]),
      }),
      check: ({ taxYear, filingStatus, excessOverThresholdCents }) => {
        const stat = SECTION_179_STATUTORY[taxYear];
        const costCents = stat.phaseoutThreshold + excessOverThresholdCents;
        const res = calculateReturn(
          baseReturn({
            taxYear,
            filingStatus,
            scheduleCNetProfitCents: d(5_000_000),
            form4562: {
              assets: [
                {
                  activity: "scheduleC",
                  costBasisCents: costCents,
                  placedInServiceDate: `${taxYear}-06-15`,
                  recoveryPeriodYears: 7,
                  section179ElectedCents: costCents,
                  bonusEligible: false,
                },
              ],
            },
          }),
        );
        const f4562 = res.federal.form4562!;
        const preSplitReduced = Math.max(0, stat.standardLimit - excessOverThresholdCents);
        const expectedReduced = filingStatus === "mfs" ? Math.round(preSplitReduced / 2) : preSplitReduced;
        expect(res.invariants).toEqual([]);
        expect(f4562.section179DollarLimitCents).toBe(stat.standardLimit);
        expect(f4562.section179PhaseoutThresholdCents).toBe(stat.phaseoutThreshold);
        expect(f4562.section179ReducedDollarLimitCents).toBe(expectedReduced);
        expect(f4562.section179AllowedCents).toBe(expectedReduced);
        expect(f4562.section179CarryforwardOutCents).toBe(0);
        expect(res.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT")).toBe(filingStatus === "mfs");
      },
    });
  });

  it("caps §179 at active trade/business taxable income and carries excess forward", () => {
    runProperty({
      name: "section-179-business-income-limit-and-carryforward",
      runs: 60,
      baseSeed: 456202,
      generate: (rng) => ({
        scheduleCProfitCents: rng.cents(5_000, 80_000, false),
        w2WagesCents: rng.bool(0.5) ? rng.cents(0, 60_000, false) : 0,
        electedCents: rng.cents(20_000, 150_000, false),
        priorCarryforwardCents: rng.bool(0.5) ? rng.cents(0, 25_000, false) : 0,
      }),
      check: ({ scheduleCProfitCents, w2WagesCents, electedCents, priorCarryforwardCents }) => {
        const res = calculateReturn(
          baseReturn({
            taxYear: 2025,
            filingStatus: "single",
            w2s:
              w2WagesCents > 0
                ? [
                    {
                      id: "w2-1",
                      owner: "primary",
                      employer: "Acme Corp",
                      box1WagesCents: w2WagesCents,
                      box2FedWithheldCents: 0,
                      box3SsWagesCents: w2WagesCents,
                      socialSecurityTaxWithheldCents: 0,
                      box5MedicareWagesCents: w2WagesCents,
                      box6MedicareWithheldCents: 0,
                      state: "NC",
                      box16StateWagesCents: w2WagesCents,
                      box17StateWithheldCents: 0,
                    },
                  ]
                : [],
            scheduleCNetProfitCents: scheduleCProfitCents,
            form4562: {
              priorYearSection179CarryforwardCents: priorCarryforwardCents,
              assets: [
                {
                  activity: "scheduleC",
                  costBasisCents: electedCents,
                  placedInServiceDate: "2025-03-01",
                  recoveryPeriodYears: 5,
                  section179ElectedCents: electedCents,
                  bonusEligible: false,
                },
              ],
            },
          }),
        );
        const f4562 = res.federal.form4562!;
        const totalTentative = electedCents + priorCarryforwardCents;
        const incomeCap = scheduleCProfitCents + w2WagesCents;
        expect(res.invariants).toEqual([]);
        expect(f4562.section179AllowedCents).toBe(Math.min(totalTentative, incomeCap));
        expect(f4562.section179AllowedCents + f4562.section179CarryforwardOutCents).toBe(totalTentative);
        expect(f4562.assets[0]!.bonusDepreciationCents).toBe(0);
        expect(f4562.assets[0]!.macrsDepreciationCents).toBe(0);
        if (f4562.section179CarryforwardOutCents > 0) {
          expect(res.warnings.some((w) => w.code === "FORM_4562_SECTION_179_CARRYFORWARD")).toBe(true);
        }
      },
    });
  });

  it("applies statutory §168(k) bonus depreciation rates across 2022-2026 including 2025 pre/post Jan 20 OBBBA split", () => {
    const cases: Array<{ taxYear: TaxYear; date: string; expectedRate: number }> = [
      { taxYear: 2022, date: "2022-05-10", expectedRate: 100 },
      { taxYear: 2023, date: "2023-05-10", expectedRate: 80 },
      { taxYear: 2024, date: "2024-05-10", expectedRate: 60 },
      { taxYear: 2025, date: "2025-01-19", expectedRate: 40 },
      { taxYear: 2025, date: "2025-01-20", expectedRate: 100 },
      { taxYear: 2026, date: "2026-04-01", expectedRate: 100 },
    ];
    for (const { taxYear, date, expectedRate } of cases) {
      const basisCents = d(100_000);
      const res = calculateReturn(
        baseReturn({
          taxYear,
          scheduleCNetProfitCents: d(200_000),
          form4562: {
            assets: [
              { activity: "scheduleC", costBasisCents: basisCents, placedInServiceDate: date, recoveryPeriodYears: 5, bonusEligible: true },
            ],
          },
        }),
      );
      const f4562 = res.federal.form4562!;
      const expectedBonus = Math.round((basisCents * expectedRate) / 100);
      expect(f4562.assets[0]!.bonusRatePercent).toBe(expectedRate);
      expect(f4562.bonusDepreciationCents).toBe(expectedBonus);
      const expectedMacrsYear1 = Math.round(((basisCents - expectedBonus) * 20) / 100);
      expect(f4562.macrsDepreciationCents).toBe(expectedMacrsYear1);
      expect(f4562.totalDepreciationCents).toBe(expectedBonus + expectedMacrsYear1);
    }
  });

  it("matches IRS MACRS GDS schedules for 5-yr, 7-yr, and 27.5-yr assets and never exceeds depreciable basis", () => {
    const fiveYearBasis = d(10_000);
    const fiveYearExpected = [d(2_000), d(3_200), d(1_920), d(1_152), d(1_152)];
    for (let offset = 0; offset < 5; offset++) {
      const year = (2022 + offset) as TaxYear;
      const res = calculateReturn(
        baseReturn({
          taxYear: year,
          scheduleCNetProfitCents: d(50_000),
          form4562: {
            assets: [
              {
                activity: "scheduleC",
                costBasisCents: fiveYearBasis,
                placedInServiceDate: "2022-06-01",
                recoveryPeriodYears: 5,
                convention: "HY",
                method: "200DB",
                bonusEligible: false,
              },
            ],
          },
        }),
      );
      expect(res.federal.form4562!.macrsDepreciationCents).toBe(fiveYearExpected[offset]);
    }

    const sevenYearResYr1 = calculateReturn(
      baseReturn({
        taxYear: 2025,
        scheduleCNetProfitCents: d(50_000),
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: d(70_000),
              placedInServiceDate: "2025-04-01",
              recoveryPeriodYears: 7,
              convention: "HY",
              method: "200DB",
            },
          ],
        },
      }),
    );
    expect(sevenYearResYr1.federal.form4562!.macrsDepreciationCents).toBe(d(10_000));

    const rentalRes = calculateReturn(
      baseReturn({
        taxYear: 2025,
        scheduleEOrdinaryIncomeCents: d(30_000),
        form4562: {
          assets: [
            {
              activity: "scheduleE",
              costBasisCents: d(275_000),
              placedInServiceDate: "2025-07-10",
              recoveryPeriodYears: 27.5,
              bonusEligible: true,
              section179ElectedCents: d(10_000),
            },
          ],
        },
      }),
    );
    const rental4562 = rentalRes.federal.form4562!;
    expect(rental4562.section179AllowedCents).toBe(0);
    expect(rental4562.bonusDepreciationCents).toBe(0);
    expect(rental4562.macrsDepreciationCents).toBe(Math.round((d(275_000) * 5.5) / (12 * 27.5)));
    expect(rentalRes.warnings.some((w) => w.code === "FORM_4562_SECTION_179_INELIGIBLE_ASSET")).toBe(true);
    expect(rentalRes.federal.scheduleEOrdinaryIncomeCents).toBe(d(30_000) - rental4562.scheduleEDepreciationCents);
  });

  it("flows Schedule C depreciation into SE tax & QBI reduction, flows Schedule E depreciation into Schedule E, and keeps total <= basis", () => {
    runProperty({
      name: "form-4562-flowthrough-and-basis-bound",
      runs: 60,
      baseSeed: 456203,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        scheduleCProfitCents: rng.cents(40_000, 140_000, false),
        scheduleERentCents: rng.cents(10_000, 40_000, false),
        cCostCents: rng.cents(5_000, 35_000, false),
        cUsePct: rng.pick([50, 75, 100]),
        cSec179Ratio: rng.pick([0, 0.5, 1]),
        cBonus: rng.bool(0.5),
        eCostCents: rng.cents(50_000, 300_000, false),
      }),
      check: ({ taxYear, scheduleCProfitCents, scheduleERentCents, cCostCents, cUsePct, cSec179Ratio, cBonus, eCostCents }) => {
        const baseline = calculateReturn(
          baseReturn({ taxYear, scheduleCNetProfitCents: scheduleCProfitCents, scheduleEOrdinaryIncomeCents: scheduleERentCents }),
        );
        const withDep = calculateReturn(
          baseReturn({
            taxYear,
            scheduleCNetProfitCents: scheduleCProfitCents,
            scheduleEOrdinaryIncomeCents: scheduleERentCents,
            form4562: {
              assets: [
                {
                  activity: "scheduleC",
                  costBasisCents: cCostCents,
                  businessUsePercent: cUsePct,
                  placedInServiceDate: `${taxYear}-05-15`,
                  recoveryPeriodYears: 5,
                  section179ElectedCents: Math.round(cCostCents * cSec179Ratio),
                  bonusEligible: cBonus,
                },
                { activity: "scheduleE", costBasisCents: eCostCents, placedInServiceDate: `${taxYear}-03-10`, recoveryPeriodYears: 27.5 },
              ],
            },
          }),
        );
        const f4562 = withDep.federal.form4562!;
        expect(withDep.invariants).toEqual([]);
        expect(withDep.federal.scheduleCNetProfitCents).toBe(baseline.federal.scheduleCNetProfitCents - f4562.scheduleCDepreciationCents);
        expect(withDep.federal.seTaxCents).toBeLessThanOrEqual(baseline.federal.seTaxCents);
        expect(withDep.federal.qbiDeductionCents).toBeLessThanOrEqual(baseline.federal.qbiDeductionCents);
        expect(withDep.federal.scheduleEOrdinaryIncomeCents).toBeLessThanOrEqual(baseline.federal.scheduleEOrdinaryIncomeCents);
        expect(f4562.scheduleCDepreciationCents + f4562.scheduleEDepreciationCents).toBe(f4562.totalDepreciationCents);
        for (const asset of f4562.assets) {
          expect(asset.totalDepreciationCents + asset.priorDepreciationCents).toBeLessThanOrEqual(asset.depreciableBasisCents);
        }
        const sheet = buildFilingTransferSheet(withDep);
        reconcileTransferSheet(withDep, sheet);
      },
    });
  });
});

describe("Form 8815 U.S. savings bond education interest exclusion properties", () => {
  it("grants full exclusion when net qualified expenses >= total proceeds and proportional exclusion when less", () => {
    runProperty({
      name: "form-8815-full-and-proportional-exclusion",
      runs: 80,
      baseSeed: 881501,
      generate: (rng) => {
        const principalCents = rng.cents(1_000, 20_000, false);
        const interestCents = rng.cents(500, 10_000, false);
        const totalProceedsCents = principalCents + interestCents;
        const qualifiedCents = rng.cents(0, 35_000, false);
        const nontaxableBenefitsCents = rng.cents(0, 10_000, false);
        return { totalProceedsCents, interestCents, qualifiedCents, nontaxableBenefitsCents };
      },
      check: ({ totalProceedsCents, interestCents, qualifiedCents, nontaxableBenefitsCents }) => {
        const res = calculateReturn(
          baseReturn({
            taxYear: 2025,
            filingStatus: "single",
            w2s: [
              {
                id: "w2-1",
                owner: "primary",
                employer: "Acme",
                box1WagesCents: d(50_000),
                box2FedWithheldCents: 0,
                box3SsWagesCents: d(50_000),
                socialSecurityTaxWithheldCents: 0,
                box5MedicareWagesCents: d(50_000),
                box6MedicareWithheldCents: 0,
                state: "NC",
                box16StateWagesCents: d(50_000),
                box17StateWithheldCents: 0,
              },
            ],
            form1099Ints: [
              {
                id: "int-1",
                payer: "TreasuryDirect",
                box1InterestCents: 0,
                box3UsTreasuryInterestCents: interestCents,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: 0,
              },
            ],
            form8815: {
              totalProceedsCents,
              interestRedeemedCents: interestCents,
              qualifiedHigherEducationExpensesCents: qualifiedCents,
              nontaxableEducationalBenefitsCents: nontaxableBenefitsCents,
              ownerAge24BeforeIssue: true,
            },
          }),
        );
        const f8815 = res.federal.form8815!;
        const netExpenses = Math.max(0, qualifiedCents - nontaxableBenefitsCents);
        expect(res.invariants).toEqual([]);
        expect(f8815.netQualifiedExpensesCents).toBe(netExpenses);
        if (netExpenses >= totalProceedsCents) {
          expect(f8815.excludableInterestCents).toBe(interestCents);
        } else if (netExpenses === 0) {
          expect(f8815.excludableInterestCents).toBe(0);
        } else {
          const expected = Math.round((interestCents * netExpenses) / totalProceedsCents);
          expect(Math.abs(f8815.excludableInterestCents - expected)).toBeLessThanOrEqual(1);
        }
        expect(f8815.appliedExclusionCents).toBe(f8815.excludableInterestCents);
        expect(res.federal.taxableInterestCents).toBe(interestCents - f8815.appliedExclusionCents);
        expect(res.federal.taxableInterestCents).toBeGreaterThanOrEqual(0);
        const sheet = buildFilingTransferSheet(res);
        reconcileTransferSheet(res, sheet);
      },
    });
  });

  it("enforces MAGI phaseout endpoints and monotonicity across all tax years 2022-2026 and filing statuses", () => {
    runProperty({
      name: "form-8815-magi-phaseout-endpoints-and-monotonicity",
      runs: 60,
      baseSeed: 881502,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "hoh", "mfj"] as const),
        interestCents: rng.cents(1_000, 6_000, false),
        deltaCents: rng.cents(500, 5_000, false),
      }),
      check: ({ taxYear, filingStatus, interestCents, deltaCents }) => {
        const stat = FORM_8815_STATUTORY[taxYear];
        const startCents = filingStatus === "mfj" ? stat.mfjStart : stat.singleStart;
        const endCents = filingStatus === "mfj" ? stat.mfjEnd : stat.singleEnd;
        const midCents = Math.floor((startCents + endCents) / 2);

        const evalAtMagi = (targetMagiCents: number) => {
          const wagesCents = Math.max(0, targetMagiCents - interestCents);
          return calculateReturn(
            baseReturn({
              taxYear,
              filingStatus,
              w2s: [
                {
                  id: "w2-1",
                  owner: "primary",
                  employer: "Acme",
                  box1WagesCents: wagesCents,
                  box2FedWithheldCents: 0,
                  box3SsWagesCents: wagesCents,
                  socialSecurityTaxWithheldCents: 0,
                  box5MedicareWagesCents: wagesCents,
                  box6MedicareWithheldCents: 0,
                  state: "NC",
                  box16StateWagesCents: wagesCents,
                  box17StateWithheldCents: 0,
                },
              ],
              form1099Ints: [
                {
                  id: "int-1",
                  payer: "TreasuryDirect",
                  box1InterestCents: 0,
                  box3UsTreasuryInterestCents: interestCents,
                  box4FedWithheldCents: 0,
                  box8TaxExemptInterestCents: 0,
                },
              ],
              form8815: {
                totalProceedsCents: interestCents * 2,
                interestRedeemedCents: interestCents,
                qualifiedHigherEducationExpensesCents: interestCents * 3,
                nontaxableEducationalBenefitsCents: 0,
              },
            }),
          );
        };

        const atStart = evalAtMagi(startCents);
        const atMid = evalAtMagi(midCents);
        const atMidPlus = evalAtMagi(midCents + deltaCents);
        const atEnd = evalAtMagi(endCents);

        expect(atStart.federal.form8815!.phaseoutStartCents).toBe(startCents);
        expect(atStart.federal.form8815!.phaseoutEndCents).toBe(endCents);
        expect(atStart.federal.form8815!.excludableInterestCents).toBe(interestCents);
        expect(atMid.federal.form8815!.excludableInterestCents).toBeGreaterThanOrEqual(atMidPlus.federal.form8815!.excludableInterestCents);
        expect(atEnd.federal.form8815!.excludableInterestCents).toBe(0);
        expect(atStart.federal.agiCents).toBe(startCents - interestCents);
        expect(atEnd.federal.agiCents).toBe(endCents);
      },
    });
  });

  it("disallows Form 8815 for MFS and for bond owners under age 24 before issue with advisory warnings and caps at taxable interest", () => {
    const statuses: readonly FilingStatus[] = ["mfs"];
    for (const filingStatus of statuses) {
      const mfsRes = calculateReturn(
        baseReturn({
          taxYear: 2025,
          filingStatus,
          form1099Ints: [
            {
              id: "int-1",
              payer: "TreasuryDirect",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: d(4_000),
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            },
          ],
          form8815: { totalProceedsCents: d(10_000), interestRedeemedCents: d(4_000), qualifiedHigherEducationExpensesCents: d(12_000) },
        }),
      );
      expect(mfsRes.invariants).toEqual([]);
      expect(mfsRes.federal.form8815!.excludableInterestCents).toBe(0);
      expect(mfsRes.federal.form8815!.disallowedReason).toBe("married_filing_separately");
      expect(mfsRes.federal.taxableInterestCents).toBe(d(4_000));
      expect(mfsRes.warnings.some((w) => w.code === "FORM_8815_MFS_INELIGIBLE")).toBe(true);
    }

    const under24Res = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        form1099Ints: [
          {
            id: "int-1",
            payer: "TreasuryDirect",
            box1InterestCents: 0,
            box3UsTreasuryInterestCents: d(3_000),
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
        form8815: {
          totalProceedsCents: d(8_000),
          interestRedeemedCents: d(3_000),
          qualifiedHigherEducationExpensesCents: d(10_000),
          ownerAge24BeforeIssue: false,
        },
      }),
    );
    expect(under24Res.invariants).toEqual([]);
    expect(under24Res.federal.form8815!.excludableInterestCents).toBe(0);
    expect(under24Res.federal.form8815!.disallowedReason).toBe("owner_under_age_24");
    expect(under24Res.warnings.some((w) => w.code === "FORM_8815_OWNER_AGE_24_REQUIRED")).toBe(true);

    const cappedRes = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        form1099Ints: [
          {
            id: "int-1",
            payer: "TreasuryDirect",
            box1InterestCents: 0,
            box3UsTreasuryInterestCents: d(1_000),
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
        form8815: { totalProceedsCents: d(10_000), interestRedeemedCents: d(3_000), qualifiedHigherEducationExpensesCents: d(12_000) },
      }),
    );
    expect(cappedRes.federal.form8815!.excludableInterestCents).toBe(d(3_000));
    expect(cappedRes.federal.form8815!.appliedExclusionCents).toBe(d(1_000));
    expect(cappedRes.federal.taxableInterestCents).toBe(0);
    expect(cappedRes.warnings.some((w) => w.code === "FORM_8815_CAPPED_AT_TAXABLE_INTEREST")).toBe(true);
    const sheet = buildFilingTransferSheet(cappedRes);
    reconcileTransferSheet(cappedRes, sheet);
  });
});
