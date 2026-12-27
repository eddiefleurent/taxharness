import { describe, expect, it } from "vitest";
import { mapScheduleRFields, SCHEDULE_R_FIELDS } from "../../src/export/federal/f1040sr-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function wholeDollarReturn(draft: TaxReturnInputDraft) {
  return calculateReturn(TaxReturnInputSchema.parse({ ...draft, roundingMode: "wholeDollar" }));
}

function isWholeDollar(cents: number): boolean {
  return Math.abs(cents) % 100 === 0;
}

describe("cross-module whole-dollar rounding integrality", () => {
  it("rounds QOF deferral and mandatory 2026 inclusion to whole dollars on Schedule D and Form 1040", () => {
    const cases = [
      { proceedsCents: 1_000_101, costBasisCents: 1_000_000, qofDeferredGainCents: 500_000, term: "short" as const },
      { proceedsCents: 1_734_439, costBasisCents: 1_000_000, qofDeferredGainCents: 900_000, term: "long" as const },
      { proceedsCents: 1_000_098, costBasisCents: 1_000_000, qofDeferredGainCents: 100_000, term: "short" as const },
      { proceedsCents: 1_000_049, costBasisCents: 1_000_000, qofDeferredGainCents: 100_000, term: "long" as const },
    ];
    for (const c of cases) {
      const res = wholeDollarReturn({
        taxYear: 2026,
        filingStatus: "single",
        w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Broker",
            description: "Stock",
            term: c.term,
            covered: true,
            dateAcquired: "2024-01-10",
            dateSold: "2026-03-01",
            proceedsCents: c.proceedsCents,
            costBasisCents: c.costBasisCents,
            washSaleDisallowedCents: 0,
            qofDeferredGainCents: c.qofDeferredGainCents,
            qofEin: "12-3456789",
            qofInvestmentDate: "2026-04-01",
          },
        ],
      });
      const f = res.federal;
      expect(isWholeDollar(f.totalIncomeCents)).toBe(true);
      expect(isWholeDollar(f.agiCents)).toBe(true);
      expect(isWholeDollar(f.taxableIncomeCents)).toBe(true);
      expect(isWholeDollar(f.scheduleD.allowableCapitalGainLossCents)).toBe(true);
      expect(isWholeDollar(f.scheduleD.netShortTermGainLossCents)).toBe(true);
      expect(isWholeDollar(f.scheduleD.netLongTermGainLossCents)).toBe(true);
      if (f.opportunityZones) {
        expect(isWholeDollar(f.opportunityZones.totalDeferredGainCents)).toBe(true);
        expect(isWholeDollar(f.opportunityZones.scheduleDInclusionShortTermGainCents)).toBe(true);
        expect(isWholeDollar(f.opportunityZones.scheduleDInclusionLongTermGainCents)).toBe(true);
      }
    }
  });

  it("allocates 65%-capped oil and gas percentage depletion in whole dollars across Schedule C and Schedule E properties", () => {
    const res = wholeDollarReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      scheduleCBusinesses: [
        {
          id: "biz-1",
          owner: "spouse",
          businessName: "Oil Co",
          grossReceiptsCents: 2_000_000,
          oilGas: {
            propertyName: "Well C",
            isWorkingInterest: true,
            limitedLiability: false,
            grossIncomeCents: 2_000_000,
            operatingExpensesCents: 0,
            intangibleDrillingCostsCents: 0,
            electIdcAmortization60Months: false,
            costDepletionCents: 0,
            adjustedBasisBeforeDepletionCents: 0,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 21,
            priorDepletionCarryforwardCents: 7_883_500,
          },
        },
      ],
      oilGasBreaks: {
        taxableIncomeBeforeDepletionOverrideCents: 2_484_900,
        properties: [
          {
            propertyName: "Well E1",
            isWorkingInterest: false,
            limitedLiability: false,
            grossIncomeCents: 0,
            operatingExpensesCents: 0,
            intangibleDrillingCostsCents: 0,
            electIdcAmortization60Months: false,
            costDepletionCents: 0,
            adjustedBasisBeforeDepletionCents: 0,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 100,
          },
          {
            propertyName: "Well E2",
            isWorkingInterest: true,
            limitedLiability: true,
            grossIncomeCents: 20_000_000,
            operatingExpensesCents: 0,
            intangibleDrillingCostsCents: 0,
            electIdcAmortization60Months: false,
            costDepletionCents: 0,
            adjustedBasisBeforeDepletionCents: 0,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 0,
          },
        ],
      },
    });
    const f = res.federal;
    expect(isWholeDollar(f.scheduleCNetProfitCents)).toBe(true);
    expect(isWholeDollar(f.scheduleEOrdinaryIncomeCents)).toBe(true);
    expect(isWholeDollar(f.totalIncomeCents)).toBe(true);
    expect(isWholeDollar(f.agiCents)).toBe(true);
    expect(f.oilGasBreaks?.properties.length).toBe(3);
    for (const prop of f.oilGasBreaks?.properties ?? []) {
      expect(isWholeDollar(prop.allowedPercentageDepletionCents)).toBe(true);
      expect(isWholeDollar(prop.allowedDepletionCents)).toBe(true);
      expect(isWholeDollar(prop.depletionCarryforwardOutCents)).toBe(true);
      expect(isWholeDollar(prop.netOilGasIncomeCents)).toBe(true);
    }
    const propSum = (f.oilGasBreaks?.properties ?? []).reduce((acc, p) => acc + p.allowedPercentageDepletionCents, 0);
    expect(propSum).toBe(f.oilGasBreaks?.totalAllowedPercentageDepletionCents);
  });

  it("rounds Schedule R nontaxable pension and disability income to whole dollars in calculation and PDF export", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 68,
      electItemized: true,
      w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: 1_650_000, box2FedWithheldCents: 0 }],
      scheduleR: { nontaxablePensionAndDisabilityCents: 100_51 },
    };
    const parsed = TaxReturnInputSchema.parse({ ...draft, roundingMode: "wholeDollar" });
    const res = calculateReturn(parsed);
    const sr = res.federal.scheduleR;
    expect(sr?.creditCents ?? 0).toBeGreaterThan(0);
    expect(isWholeDollar(sr?.reductionCents ?? 0)).toBe(true);
    expect(isWholeDollar(sr?.creditBaseCents ?? 0)).toBe(true);
    expect(isWholeDollar(sr?.creditCents ?? 0)).toBe(true);
    const pdfFields = mapScheduleRFields(parsed, res);
    expect(pdfFields.text[SCHEDULE_R_FIELDS.line13bNontaxablePensions]).toBe("101");
    expect(pdfFields.text[SCHEDULE_R_FIELDS.line18TotalReduction]).toBe("4,601");
  });

  it("rounds Form 4562 priorExpensingCents so macrsBasisCents stays in whole dollars", () => {
    const res = wholeDollarReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleCNetProfitCents: 5_000_000,
      form4562: {
        assets: [
          {
            description: "Equipment",
            placedInServiceDate: "2023-06-01",
            costBasisCents: 1_000_000,
            recoveryPeriodYears: 5,
            priorDepreciationCents: 500_000,
            priorExpensingCents: 123_45,
          },
        ],
      },
    });
    expect(res.federal.form4562?.assets.length).toBe(1);
    for (const asset of res.federal.form4562?.assets ?? []) {
      expect(isWholeDollar(asset.macrsBasisCents)).toBe(true);
      expect(isWholeDollar(asset.macrsDepreciationCents)).toBe(true);
    }
  });

  it("rounds QSBS 28%-rate gain flowing onto Schedule D line 18 in wholeDollar mode", () => {
    const res = wholeDollarReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      capitalLots: [
        {
          id: "qsbs-1",
          source: "1099-b",
          broker: "Broker",
          description: "QSBS Stock",
          term: "long",
          covered: true,
          dateAcquired: "2008-06-01",
          dateSold: "2025-06-15",
          proceedsCents: 1_000_051,
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
          isQsbs: true,
        },
      ],
    });
    expect(isWholeDollar(res.federal.scheduleD.rate28GainCents ?? 0)).toBe(true);
    expect(isWholeDollar(res.federal.incomeTaxCents)).toBe(true);
  });

  it("does not double-count or leak unrounded spouseScheduleCNetProfitCents in MFJ dependent standard deduction", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      spouseClaimable: true,
      spouseScheduleCNetProfitCents: 500_051,
    };
    const exact = calculateReturn(TaxReturnInputSchema.parse({ ...draft, roundingMode: "cents" }));
    const whole = wholeDollarReturn(draft);
    const expectedExactEarned = exact.federal.scheduleCNetProfitCents - exact.federal.deductibleHalfSeTaxCents;
    const expectedWholeEarned = whole.federal.scheduleCNetProfitCents - whole.federal.deductibleHalfSeTaxCents;
    expect(exact.federal.deductionCents).toBe(expectedExactEarned + 45_000);
    expect(whole.federal.deductionCents).toBe(expectedWholeEarned + 45_000);
    expect(isWholeDollar(whole.federal.deductionCents)).toBe(true);
    expect(isWholeDollar(whole.federal.taxableIncomeCents)).toBe(true);
  });
});
