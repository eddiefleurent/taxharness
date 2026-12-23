import { describe, expect, it } from "vitest";
import { printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

function evalReturn(overrides: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 40_000_00 }],
    ...overrides,
  });
  const result = calculateReturn(input);
  const readiness = filingReadiness(input, result);
  return { input, result, readiness };
}

describe("Federal breaks wired into Form 1040 and IRC 613A(d)(1) 65% depletion cap", () => {
  it("flows QOF Part III inclusion gains and mandatory Dec 31, 2026 inclusions (net of basis step-up) into Schedule D without double-counting Form 8949", () => {
    for (const taxYear of [2025, 2026] as const) {
      const { input, result, readiness } = evalReturn({
        taxYear,
        opportunityZones: {
          beginningHoldings: [],
          currentYearDeferrals: [],
          inclusionEvents: [
            {
              qofEin: "84-1234567",
              dateAcquired: "2022-06-01",
              description: "QOF Fund I",
              shortTermDeferredGainCents: 0,
              longTermDeferredGainCents: 50_000_00,
            },
          ],
          endingHoldings: [],
        },
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleD.qofInclusionLongTermGainCents).toBe(50_000_00);
      expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(50_000_00);
      expect(result.federal.totalIncomeCents).toBe(150_000_00);
      expect(printedScheduleD(input, result.federal).line15Cents).toBe(50_000_00);
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.some((r) => r.code === "QOF_INCLUSION_REPORT_ON_8949")).toBe(true);

      const confirmed = evalReturn({
        taxYear,
        reviewedWarnings: ["QOF_INCLUSION_REPORT_ON_8949"],
        opportunityZones: input.opportunityZones,
      });
      expect(confirmed.readiness.reasons).toEqual([]);
      expect(confirmed.readiness.status).toBe("ready");
    }

    const mandatory2026 = evalReturn({
      taxYear: 2026,
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-1111111",
            dateAcquired: "2022-06-01",
            description: "QOF Recent",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 50_000_00,
          },
          {
            qofEin: "84-2222222",
            dateAcquired: "2021-06-01",
            description: "QOF 5-Year",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 10_000_00,
          },
          {
            qofEin: "84-3333333",
            dateAcquired: "2019-06-01",
            description: "QOF 7-Year",
            shortTermDeferredGainCents: 10_000_00,
            longTermDeferredGainCents: 0,
          },
        ],
        currentYearDeferrals: [],
        inclusionEvents: [],
        endingHoldings: [],
      },
    });
    expect(mandatory2026.result.invariants).toEqual([]);
    expect(mandatory2026.result.federal.opportunityZones?.mandatory2026InclusionLongTermCents).toBe(50_000_00 + 9_000_00);
    expect(mandatory2026.result.federal.opportunityZones?.mandatory2026InclusionShortTermCents).toBe(8_500_00);
    expect(mandatory2026.result.federal.scheduleD.combinedCapitalGainLossCents).toBe(67_500_00);
    expect(mandatory2026.result.federal.totalIncomeCents).toBe(167_500_00);
    expect(mandatory2026.readiness.status).toBe("draft");
    expect(mandatory2026.readiness.reasons.some((r) => r.code === "QOF_DECEMBER_31_2026_INCLUSION")).toBe(true);

    const mandatory2026AlreadyReportedNetOfStepUp = evalReturn({
      taxYear: 2026,
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-3333333",
            dateAcquired: "2019-06-01",
            description: "QOF 7-Year",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 100_000_00,
          },
        ],
        currentYearDeferrals: [],
        inclusionEvents: [
          {
            qofEin: "84-3333333",
            dateAcquired: "2019-06-01",
            description: "QOF 7-Year",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 85_000_00,
          },
        ],
        endingHoldings: [],
      },
    });
    expect(mandatory2026AlreadyReportedNetOfStepUp.result.federal.opportunityZones?.mandatory2026InclusionLongTermCents).toBe(0);
    expect(mandatory2026AlreadyReportedNetOfStepUp.result.federal.scheduleD.qofInclusionLongTermGainCents).toBe(85_000_00);
    expect(mandatory2026AlreadyReportedNetOfStepUp.result.federal.totalIncomeCents).toBe(185_000_00);

    const deduped = evalReturn({
      taxYear: 2025,
      capitalLots: [
        {
          id: "qof-lot-1",
          source: "1099-b",
          broker: "Broker",
          description: "QOF Fund I (84-1234567)",
          dateAcquired: "2022-06-01",
          dateSold: "2025-07-01",
          proceedsCents: 50_000_00,
          costBasisCents: 0,
          term: "long",
          covered: false,
          qofEin: "84-1234567",
        },
      ],
      opportunityZones: {
        beginningHoldings: [],
        currentYearDeferrals: [],
        inclusionEvents: [
          {
            qofEin: "84-1234567",
            dateAcquired: "2022-06-01",
            description: "QOF Fund I",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: 50_000_00,
          },
        ],
        endingHoldings: [],
      },
    });
    expect(deduped.result.federal.opportunityZones?.scheduleDInclusionLongTermGainCents).toBe(0);
    expect(deduped.result.federal.scheduleD.netLongTermGainLossCents).toBe(50_000_00);
    expect(deduped.result.federal.totalIncomeCents).toBe(150_000_00);
  });

  it("routes standalone non-working oil and gas royalties into Schedule E net of allowed depletion and guards against Schedule E duplication", () => {
    const { input, result, readiness } = evalReturn({
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Permian Mineral Royalty",
            isWorkingInterest: false,
            grossIncomeCents: 25_000_00,
            operatingExpensesCents: 0,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(result.invariants).toEqual([]);
    const expectedDepletion = Math.round(25_000_00 * 0.15);
    const expectedNetRoyalty = 25_000_00 - expectedDepletion;
    expect(result.federal.oilGasBreaks?.totalAllowedDepletionCents).toBe(expectedDepletion);
    expect(result.federal.scheduleCNetProfitCents).toBe(0);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedNetRoyalty);
    expect(result.federal.totalIncomeCents).toBe(100_000_00 + expectedNetRoyalty);
    expect(mapScheduleEFields(input, result).divergence).toBeUndefined();
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "OIL_GAS_ROYALTY_SCHEDULE_E")).toBe(true);

    const duplicated = evalReturn({
      scheduleEProperties: [
        { name: "Permian Mineral Royalty", isRoyalty: true, royaltiesReceivedCents: 25_000_00, otherExpensesCents: expectedDepletion },
      ],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Permian Mineral Royalty",
            isWorkingInterest: false,
            grossIncomeCents: 25_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(duplicated.result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedNetRoyalty);
    expect(duplicated.result.federal.totalIncomeCents).toBe(100_000_00 + expectedNetRoyalty);
    expect(mapScheduleEFields(duplicated.input, duplicated.result).divergence).toBeUndefined();
  });

  it("flows charitable gift annuity IRC 1011(b) bargain-sale gain to Schedule D unless Form 1099-R code F is present, and requires confirmation", () => {
    const { input, result, readiness } = evalReturn({
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        charitableGiftAnnuity: {
          propertyType: "appreciated_property",
          transferFmvCents: 100_000_00,
          adjustedBasisCents: 40_000_00,
          annuityPresentValueCents: 60_000_00,
          longTermCapitalGainProperty: true,
        },
      },
    });
    expect(result.invariants).toEqual([]);
    const expectedBargainSaleGain = 60_000_00 - Math.round((40_000_00 * 60_000_00) / 100_000_00);
    expect(expectedBargainSaleGain).toBe(36_000_00);
    expect(result.federal.scheduleD.giftAnnuityLongTermGainCents).toBe(36_000_00);
    expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(36_000_00);
    expect(result.federal.totalIncomeCents).toBe(136_000_00);
    expect(printedScheduleD(input, result.federal).line15Cents).toBe(36_000_00);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW")).toBe(true);

    const with1099RCodeF = evalReturn({
      form1099Rs: [
        {
          id: "cga-r1",
          payer: "University Foundation",
          box1GrossDistributionCents: 4_000_00,
          box2aTaxableAmountCents: 2_400_00,
          box7DistributionCode: "F",
        },
      ],
      scheduleA: input.scheduleA,
    });
    expect(with1099RCodeF.result.federal.scheduleD.giftAnnuityLongTermGainCents).toBeUndefined();
    expect(with1099RCodeF.result.federal.scheduleD.netLongTermGainLossCents).toBe(0);
    expect(with1099RCodeF.result.federal.totalIncomeCents).toBe(102_400_00);
    expect(with1099RCodeF.readiness.status).toBe("draft");
    expect(with1099RCodeF.readiness.reasons.some((r) => r.code === "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW")).toBe(true);
  });

  it("subtracts $50,000 of statutory exclusions marked reportedInTaxableIncome via Schedule 1 and requires confirmation", () => {
    const { input, result, readiness } = evalReturn({
      statutoryExclusions: { personalInjurySettlementCents: 50_000_00, reportedInTaxableIncome: true },
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.totalIncomeCents).toBe(50_000_00);
    expect(result.federal.agiCents).toBe(50_000_00);
    expect(result.federal.otherIncomeCents).toBe(-50_000_00);
    expect(mapSchedule1Fields(input, result).divergence).toBeUndefined();
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE")).toBe(true);

    const confirmed = evalReturn({
      reviewedWarnings: ["STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE"],
      statutoryExclusions: input.statutoryExclusions,
    });
    expect(confirmed.readiness.status).toBe("ready");
  });

  it("computes the IRC 613A(d)(1) 65% depletion cap from true taxable income before percentage depletion across deduction and capital-gain cases", () => {
    const mfjRoyalty = evalReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 15_000_00, box2FedWithheldCents: 0 }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "MFJ Royalty",
            isWorkingInterest: false,
            grossIncomeCents: 20_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(mfjRoyalty.result.invariants).toEqual([]);
    expect(mfjRoyalty.result.federal.deductionCents).toBe(31_500_00);
    expect(mfjRoyalty.result.federal.oilGasBreaks?.taxableIncome65PercentCapCents).toBe(2_275_00);
    expect(mfjRoyalty.result.federal.oilGasBreaks?.totalAllowedPercentageDepletionCents).toBe(2_275_00);
    expect(mfjRoyalty.result.federal.oilGasBreaks?.depletionCarryforwardOutCents).toBe(725_00);

    const mfjWorking = evalReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 15_000_00, box2FedWithheldCents: 0 }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "MFJ Working Well",
            isWorkingInterest: true,
            grossIncomeCents: 20_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(mfjWorking.result.invariants).toEqual([]);
    const workingAllowedPct = mfjWorking.result.federal.oilGasBreaks?.totalAllowedPercentageDepletionCents ?? 0;
    const workingBaseOracle =
      mfjWorking.result.federal.agiCents -
      mfjWorking.result.federal.deductionCents -
      mfjWorking.result.federal.obbbDeductionsCents -
      mfjWorking.result.federal.qbiDeductionCents +
      workingAllowedPct;
    const workingCapOracle = Math.round(Math.max(0, workingBaseOracle) * 0.65);
    expect(mfjWorking.result.federal.oilGasBreaks?.taxableIncome65PercentCapCents).toBe(workingCapOracle);
    expect(workingCapOracle).toBeLessThan(2_275_00);
    expect(workingAllowedPct).toBe(workingCapOracle);

    const singleLtcg = evalReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [],
      capitalLots: [
        {
          id: "ltcg-1",
          source: "1099-b",
          broker: "Vanguard",
          description: "Index Fund",
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          proceedsCents: 200_000_00,
          costBasisCents: 50_000_00,
          term: "long",
          covered: true,
        },
      ],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Single Working Well",
            isWorkingInterest: true,
            grossIncomeCents: 100_000_00,
            operatingExpensesCents: 80_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(singleLtcg.result.invariants).toEqual([]);
    expect(singleLtcg.result.federal.oilGasBreaks?.totalTentativePercentageDepletionCents).toBe(15_000_00);
    expect(singleLtcg.result.federal.oilGasBreaks?.totalAllowedPercentageDepletionCents).toBe(15_000_00);
    expect(singleLtcg.result.federal.oilGasBreaks?.depletionCarryforwardOutCents).toBe(0);

    const explicitOverride = evalReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Override Well",
            isWorkingInterest: true,
            grossIncomeCents: 100_000_00,
            operatingExpensesCents: 80_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
        taxableIncomeBeforeDepletionOverrideCents: 10_000_00,
      },
    });
    expect(explicitOverride.result.federal.oilGasBreaks?.taxableIncome65PercentCapCents).toBe(6_500_00);
    expect(explicitOverride.result.federal.oilGasBreaks?.totalAllowedPercentageDepletionCents).toBe(6_500_00);
  });

  it("applies IRC 1400Z-2(b)(2)(B) 7-year and 5-year QOF basis step-up cutoffs at exact calendar boundaries", () => {
    const cases = [
      { dateAcquired: "2019-12-31", deferredCents: 100_000_00, expectedIncludedCents: 85_000_00 },
      { dateAcquired: "2020-01-01", deferredCents: 100_000_00, expectedIncludedCents: 90_000_00 },
      { dateAcquired: "2021-12-31", deferredCents: 100_000_00, expectedIncludedCents: 90_000_00 },
      { dateAcquired: "2022-01-01", deferredCents: 100_000_00, expectedIncludedCents: 100_000_00 },
    ] as const;

    for (const tc of cases) {
      const evaluated = evalReturn({
        taxYear: 2026,
        opportunityZones: {
          beginningHoldings: [
            {
              qofEin: "84-1234567",
              dateAcquired: tc.dateAcquired,
              description: "QOF Boundary Fund",
              longTermDeferredGainCents: tc.deferredCents,
            },
          ],
        },
      });
      expect(evaluated.result.invariants).toEqual([]);
      expect(evaluated.result.federal.opportunityZones?.mandatory2026InclusionLongTermCents).toBe(tc.expectedIncludedCents);
      expect(evaluated.result.federal.opportunityZones?.scheduleDInclusionLongTermGainCents).toBe(tc.expectedIncludedCents);
    }
  });
});
