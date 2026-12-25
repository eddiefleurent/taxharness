import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function calc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(100_000), box2FedWithheldCents: d(15_000) }],
    ...draft,
  });
  return calculateReturn(input);
}

describe("Federal calculator statutory regressions (8 confirmed defects)", () => {
  it("1. Form 4684 routes personal casualty gains to Schedule D and Section B business losses to Form 4797", () => {
    const res = calc({
      form4684: {
        sectionAEvents: [
          {
            description: "Fire gain",
            disasterDate: "2025-07-01",
            federallyDeclaredDisaster: false,
            isQualifiedDisasterLoss: false,
            properties: [
              {
                description: "Boat",
                dateAcquired: "2020-01-01",
                costOrAdjustedBasisCents: d(10_000),
                insuranceOrReimbursementCents: d(25_000),
                fmvBeforeCents: d(25_000),
                fmvAfterCents: 0,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Business van theft",
            holdingPeriod: "short",
            propertyCategory: "business",
            profitMotivated: true,
            isTotalLossOrTheft: true,
            costOrAdjustedBasisCents: d(12_000),
            insuranceOrReimbursementCents: d(2_000),
            fmvBeforeCents: d(12_000),
            fmvAfterCents: 0,
          },
        ],
      },
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.form4684?.line15NetPersonalGainCents).toBe(d(15_000));
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(d(15_000));
    expect(res.federal.form4684?.sectionBShortTermBusinessLossCents).toBe(d(10_000));
    expect(res.federal.form4797OrdinaryLossCents).toBe(-d(10_000));
  });

  it("2. Excess clergy housing allowance under IRC 107(2) is added to taxable wages and AGI", () => {
    const baseline = calc({
      w2s: [{ id: "m1", owner: "primary", employer: "Parish", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
    });
    const withExcess = calc({
      w2s: [{ id: "m1", owner: "primary", employer: "Parish", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
      clergyTax: {
        housingAllowanceCents: d(24_000),
        housingExpensesCents: d(18_000),
        fairRentalValueCents: d(20_000),
        form4361Approved: true,
      },
    });
    expect(withExcess.invariants).toEqual([]);
    expect(withExcess.federal.clergyTax?.incomeTaxExcludedHousingCents).toBe(d(18_000));
    expect(withExcess.federal.clergyTax?.taxableExcessHousingAllowanceCents).toBe(d(6_000));
    expect(withExcess.federal.wagesCents).toBe(baseline.federal.wagesCents + d(6_000));
    expect(withExcess.federal.agiCents).toBe(baseline.federal.agiCents + d(6_000));
  });

  it("3. Schedule J applies preferential QDCG/Schedule D capital gains rates instead of ordinary brackets only", () => {
    const res = calc({
      w2s: [{ id: "w1", owner: "primary", employer: "Farm", box1WagesCents: d(150_000), box2FedWithheldCents: d(20_000) }],
      capitalLots: [
        {
          id: "lt1",
          source: "1099-b",
          broker: "B",
          description: "Farmland stock",
          term: "long",
          covered: true,
          proceedsCents: d(100_000),
          costBasisCents: d(20_000),
          washSaleDisallowedCents: 0,
        },
      ],
      scheduleJ: {
        electedFarmIncomeCents: d(60_000),
        electedCapitalGainCents: d(30_000),
        electedUnrecapturedSection1250GainCents: 0,
        baseYear1TaxableIncomeCents: d(20_000),
        baseYear1TaxCents: d(2_000),
        baseYear1NetCapitalGainCents: 0,
        baseYear1UnrecapturedSection1250GainCents: 0,
        baseYear1Rate28GainCents: 0,
        baseYear2TaxableIncomeCents: d(20_000),
        baseYear2TaxCents: d(2_000),
        baseYear2NetCapitalGainCents: 0,
        baseYear2UnrecapturedSection1250GainCents: 0,
        baseYear2Rate28GainCents: 0,
        baseYear3TaxableIncomeCents: d(20_000),
        baseYear3TaxCents: d(2_000),
        baseYear3NetCapitalGainCents: 0,
        baseYear3UnrecapturedSection1250GainCents: 0,
        baseYear3Rate28GainCents: 0,
      },
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.scheduleJ?.line2bElectedCapitalGainCents).toBe(d(30_000));
    expect(res.federal.scheduleJ?.applied).toBe(true);
    expect(res.federal.scheduleJ?.line23ScheduleJTaxCents).toBeLessThan(res.federal.scheduleJ?.regularIncomeTaxCents ?? 0);
  });

  it("4. Oil and gas cost-depletion properties do not consume the 65% taxable-income percentage-depletion cap", () => {
    const res = calc({
      oilGasBreaks: {
        taxableIncomeBeforeDepletionOverrideCents: d(20_000),
        properties: [
          {
            propertyName: "Cost-Dominant Well",
            isWorkingInterest: false,
            limitedLiability: false,
            grossIncomeCents: d(100_000),
            operatingExpensesCents: d(10_000),
            intangibleDrillingCostsCents: 0,
            costDepletionCents: d(20_000),
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
          {
            propertyName: "Percentage-Dominant Well",
            isWorkingInterest: false,
            limitedLiability: false,
            grossIncomeCents: d(80_000),
            operatingExpensesCents: d(10_000),
            intangibleDrillingCostsCents: 0,
            costDepletionCents: d(1_000),
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });
    expect(res.invariants).toEqual([]);
    const og = res.federal.oilGasBreaks;
    expect(og?.taxableIncome65PercentCapCents).toBe(d(13_000));
    expect(og?.properties[0]?.allowedPercentageDepletionCents).toBe(0);
    expect(og?.properties[0]?.allowedDepletionCents).toBe(d(20_000));
    expect(og?.properties[1]?.allowedPercentageDepletionCents).toBe(d(12_000));
    expect(og?.properties[1]?.allowedDepletionCents).toBe(d(12_000));
    expect(og?.totalAllowedPercentageDepletionCents).toBe(d(12_000));
    expect(og?.depletionCarryforwardOutCents).toBe(0);
  });

  it("5. Pre-2022 IRC 280F clamps to 2022 table and cost-segregation preserves Section 179 on shorter-life components", () => {
    const pre2022 = calc({
      taxYear: 2025,
      scheduleCNetProfitCents: d(100_000),
      form4562: {
        assets: [
          {
            description: "2020 Sedan",
            activity: "scheduleC",
            costBasisCents: d(60_000),
            businessUsePercent: 100,
            placedInServiceYear: 2020,
            recoveryPeriodYears: 5,
            bonusEligible: false,
            vehicleCategory: "passenger_auto",
          },
        ],
      },
    });
    expect(pre2022.invariants).toEqual([]);
    expect(pre2022.federal.form4562?.assets[0]?.totalDepreciationCents).toBeLessThanOrEqual(d(6_460));

    const costSeg179 = calc({
      taxYear: 2025,
      scheduleCNetProfitCents: d(200_000),
      form4562: {
        assets: [
          {
            description: "Commercial Office",
            activity: "scheduleC",
            costBasisCents: d(500_000),
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            recoveryPeriodYears: 39,
            section179ElectedCents: d(40_000),
            bonusEligible: false,
            costSegregation: { fiveYearCents: d(50_000), sevenYearCents: 0, fifteenYearCents: d(50_000), studyCompleted: true },
          },
        ],
      },
    });
    expect(costSeg179.invariants).toEqual([]);
    const total179 = costSeg179.federal.form4562?.section179AllowedCents ?? 0;
    expect(total179).toBe(d(40_000));
  });

  it("6. Dependent LTC policies aggregate priorUsed per insured instead of resetting to zero", () => {
    const res = calc({
      electItemized: true,
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: d(10_000),
        otherItemizedCents: 0,
        longTermCarePremiums: [
          { owner: "dependent", premiumsPaidCents: d(3_000), insuredAge: 65, qualifiedContract: true },
          { owner: "dependent", premiumsPaidCents: d(3_000), insuredAge: 65, qualifiedContract: true },
        ],
      },
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.scheduleA?.medicalAdditions.ltcAllowedCents).toBe(d(4_810));
    expect(res.federal.scheduleA?.medicalAdditions.ltcDisallowedCents).toBe(d(1_190));
  });

  it("7. IRC 1033 deferral when replacementPropertyCostCents is 0 defers full gain pending replacement deadline", () => {
    const res = calc({
      involuntaryConversion: {
        propertyType: "business_or_investment",
        isFederallyDeclaredDisaster: false,
        conversionYear: 2025,
        insuranceOrCondemnationProceedsCents: d(200_000),
        adjustedBasisCents: d(80_000),
        replacementPropertyCostCents: 0,
        electDeferral: true,
        term: "long",
      },
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.involuntaryConversion?.recognizedGainCents).toBe(0);
    expect(res.federal.involuntaryConversion?.deferredGainCents).toBe(d(120_000));
    expect(res.federal.involuntaryConversion?.replacementPropertyBasisCents).toBe(0);
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(0);
  });

  it("8. Opportunity Zones default endingHoldings subtracts inclusionEvents", () => {
    const res = calc({
      opportunityZones: {
        beginningHoldings: [
          { qofEin: "12-3456789", dateAcquired: "2022-05-01", shortTermDeferredGainCents: d(10_000), longTermDeferredGainCents: d(50_000) },
        ],
        currentYearDeferrals: [],
        inclusionEvents: [
          { qofEin: "12-3456789", dateAcquired: "2022-05-01", shortTermDeferredGainCents: d(4_000), longTermDeferredGainCents: d(50_000) },
        ],
        endingHoldings: [],
      },
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.opportunityZones?.totalEndingShortTermCents).toBe(d(6_000));
    expect(res.federal.opportunityZones?.totalEndingLongTermCents).toBe(0);
    expect(res.federal.opportunityZones?.endingHoldings).toHaveLength(1);
  });

  it("6b. Distinct dependents with their own insuredId each receive a separate IRC 213(d)(10) cap", () => {
    const cap2025 = (age: number): number =>
      age <= 40 ? d(480) : age <= 50 ? d(900) : age <= 60 ? d(1_800) : age <= 70 ? d(4_810) : d(6_020);
    fc.assert(
      fc.property(
        fc.integer({ min: 18, max: 95 }),
        fc.integer({ min: 1, max: 9_000 }),
        fc.integer({ min: 1, max: 9_000 }),
        fc.boolean(),
        (age, paidA, paidB, sameInsured) => {
          const res = calc({
            electItemized: true,
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: 0,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: 0,
              longTermCarePremiums: [
                { owner: "dependent", premiumsPaidCents: d(paidA), insuredAge: age, insuredId: "dep-a", qualifiedContract: true },
                {
                  owner: "dependent",
                  premiumsPaidCents: d(paidB),
                  insuredAge: age,
                  insuredId: sameInsured ? "dep-a" : "dep-b",
                  qualifiedContract: true,
                },
              ],
            },
          });
          const cap = cap2025(age);
          const expected = sameInsured ? Math.min(cap, d(paidA) + d(paidB)) : Math.min(cap, d(paidA)) + Math.min(cap, d(paidB));
          expect(res.federal.scheduleA?.medicalAdditions.ltcAllowedCents).toBe(expected);
          expect(res.federal.scheduleA?.medicalAdditions.ltcDisallowedCents).toBe(d(paidA) + d(paidB) - expected);
        },
      ),
      { numRuns: 40 },
    );
  });
});
