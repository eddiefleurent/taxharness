import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapForm4952Fields } from "../../src/export/federal/f4952-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function baseInput(overrides: Record<string, unknown> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
    ...overrides,
  });
}

describe("IRC 121 and 1033 principal residence involuntary conversion Schedule D coordination", () => {
  it("suppresses homeSale gain on Schedule D on full disaster replacement while preserving Section 121 reporting", () => {
    const res = calculateReturn(
      baseInput({
        homeSale: { salePriceCents: 700_000_00, adjustedBasisCents: 200_000_00, ownershipMonths: 36, useMonths: 36 },
        involuntaryConversion: {
          propertyType: "principal_residence",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 700_000_00,
          adjustedBasisCents: 200_000_00,
          replacementPropertyCostCents: 700_000_00,
          electDeferral: true,
          term: "long",
        },
      }),
    );

    expect(res.invariants).toEqual([]);
    expect(res.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(250_000_00);
    expect(res.federal.involuntaryConversion?.coordinatedSection121ExclusionCents).toBe(250_000_00);
    expect(res.federal.involuntaryConversion?.recognizedGainCents).toBe(0);
    expect(res.federal.involuntaryConversion?.deferredGainCents).toBe(250_000_00);
    expect(res.federal.scheduleD.homeSaleShortTermGainCents).toBeUndefined();
    expect(res.federal.scheduleD.homeSaleTaxableGainCents).toBeUndefined();
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(0);
    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(0);
  });

  it("reports only net Section 1033 recognized gain on partial replacement without double-counting homeSale", () => {
    const res = calculateReturn(
      baseInput({
        homeSale: { salePriceCents: 700_000_00, adjustedBasisCents: 200_000_00, ownershipMonths: 36, useMonths: 36 },
        involuntaryConversion: {
          propertyType: "principal_residence",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 700_000_00,
          adjustedBasisCents: 200_000_00,
          replacementPropertyCostCents: 300_000_00,
          electDeferral: true,
          term: "long",
        },
      }),
    );

    expect(res.invariants).toEqual([]);
    expect(res.federal.involuntaryConversion?.amountRequiredToReinvestCents).toBe(450_000_00);
    expect(res.federal.involuntaryConversion?.recognizedLongTermGainCents).toBe(150_000_00);
    expect(res.federal.involuntaryConversion?.deferredGainCents).toBe(100_000_00);
    expect(res.federal.scheduleD.homeSaleTaxableGainCents).toBeUndefined();
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(150_000_00);
    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(150_000_00);
  });

  it("suppresses short-term homeSale gain when Section 1033 coordinates a short-term principal residence conversion", () => {
    const res = calculateReturn(
      baseInput({
        homeSale: {
          salePriceCents: 400_000_00,
          adjustedBasisCents: 250_000_00,
          ownershipMonths: 10,
          useMonths: 10,
          isShortTerm: true,
          partialExclusionReason: "unforeseen_circumstances",
          qualifyingDays: 300,
        },
        involuntaryConversion: {
          propertyType: "principal_residence",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 400_000_00,
          adjustedBasisCents: 250_000_00,
          replacementPropertyCostCents: 280_000_00,
          electDeferral: true,
          term: "short",
        },
      }),
    );

    const ic = res.federal.involuntaryConversion;
    const hs = res.federal.individualBreaks?.homeSale;
    expect(ic !== undefined && hs !== undefined).toBe(true);
    if (!ic || !hs) return;

    const expectedRecognized = 1_726_027;
    expect(ic.recognizedShortTermGainCents).toBe(expectedRecognized);
    expect(res.federal.scheduleD.homeSaleShortTermGainCents).toBeUndefined();
    expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(expectedRecognized);
    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(expectedRecognized);
  });

  it("still suppresses homeSale when excludedGainCents is zero for the same principal residence", () => {
    const res = calculateReturn(
      baseInput({
        homeSale: { salePriceCents: 500_000_00, adjustedBasisCents: 300_000_00, ownershipMonths: 6, useMonths: 6 },
        involuntaryConversion: {
          propertyType: "principal_residence",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 500_000_00,
          adjustedBasisCents: 300_000_00,
          replacementPropertyCostCents: 500_000_00,
          electDeferral: true,
          term: "long",
        },
      }),
    );

    expect(res.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(0);
    expect(res.federal.involuntaryConversion?.recognizedGainCents).toBe(0);
    expect(res.federal.involuntaryConversion?.deferredGainCents).toBe(200_000_00);
    expect(res.federal.scheduleD.homeSaleTaxableGainCents).toBeUndefined();
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(0);
  });

  it("preserves separate homeSale gain on Schedule D when involuntaryConversion is non-residence or overrides irc121ExclusionCents", () => {
    const nonResidence = calculateReturn(
      baseInput({
        homeSale: { salePriceCents: 600_000_00, adjustedBasisCents: 200_000_00, ownershipMonths: 36, useMonths: 36 },
        involuntaryConversion: {
          propertyType: "business_or_investment",
          isFederallyDeclaredDisaster: false,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 300_000_00,
          adjustedBasisCents: 200_000_00,
          replacementPropertyCostCents: 250_000_00,
          electDeferral: true,
          term: "long",
        },
      }),
    );

    expect(nonResidence.federal.scheduleD.homeSaleTaxableGainCents).toBe(150_000_00);
    expect(nonResidence.federal.involuntaryConversion?.recognizedLongTermGainCents).toBe(50_000_00);
    expect(nonResidence.federal.scheduleD.netLongTermGainLossCents).toBe(200_000_00);

    const explicitOverride = calculateReturn(
      baseInput({
        homeSale: { salePriceCents: 600_000_00, adjustedBasisCents: 200_000_00, ownershipMonths: 36, useMonths: 36 },
        involuntaryConversion: {
          propertyType: "principal_residence",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 400_000_00,
          adjustedBasisCents: 100_000_00,
          replacementPropertyCostCents: 400_000_00,
          electDeferral: true,
          term: "long",
          irc121ExclusionCents: 250_000_00,
        },
      }),
    );

    expect(explicitOverride.federal.scheduleD.homeSaleTaxableGainCents).toBe(150_000_00);
    expect(explicitOverride.federal.involuntaryConversion?.recognizedLongTermGainCents).toBe(0);
    expect(explicitOverride.federal.scheduleD.netLongTermGainLossCents).toBe(150_000_00);
  });

  it("does not let suppressed homeSale gains reduce Form 4952 investment capital gains or diverge on PDF export", () => {
    const input = baseInput({
      homeSale: { salePriceCents: 700_000_00, adjustedBasisCents: 200_000_00, ownershipMonths: 36, useMonths: 36 },
      involuntaryConversion: {
        propertyType: "principal_residence",
        isFederallyDeclaredDisaster: true,
        conversionYear: 2025,
        insuranceOrCondemnationProceedsCents: 700_000_00,
        adjustedBasisCents: 200_000_00,
        replacementPropertyCostCents: 700_000_00,
        electDeferral: true,
        term: "long",
      },
      capitalLots: [
        {
          id: "inv-st",
          source: "1099-b",
          broker: "Broker",
          description: "ETF",
          term: "short",
          covered: true,
          proceedsCents: 60_000_00,
          costBasisCents: 10_000_00,
          washSaleDisallowedCents: 0,
        },
      ],
      scheduleA: {
        stateAndLocalTaxesCents: 10_000_00,
        mortgageInterestCents: 12_000_00,
        investmentInterest: { expensesCents: 40_000_00, carryforwardCents: 0, electionCents: 0, investmentExpensesCents: 0 },
      },
    });

    const res = calculateReturn(input);
    expect(res.invariants).toEqual([]);
    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(50_000_00);
    expect(res.federal.form4952?.grossInvestmentIncomeCents).toBe(50_000_00);
    expect(res.federal.form4952?.deductibleCents).toBe(40_000_00);

    const fields = mapForm4952Fields(input, res);
    expect(fields.divergence).toBeUndefined();

    const partial = baseInput({
      ...input,
      involuntaryConversion: { ...input.involuntaryConversion, term: "short", replacementPropertyCostCents: 300_000_00 },
    });
    const recognized = calculateReturn(partial);
    expect(recognized.federal.scheduleD.netShortTermGainLossCents).toBe(200_000_00);
    expect(recognized.federal.form4952?.grossInvestmentIncomeCents).toBe(50_000_00);
    expect(mapForm4952Fields(partial, recognized).divergence).toBeUndefined();

    for (const [cost, expected] of [
      [700_000_00, undefined],
      [440_000_00, 10_000_00],
    ] as const) {
      const mixed = calculateReturn(
        baseInput({
          ...input,
          homeSale: { ...input.homeSale, unrecapturedSection1250GainCents: 30_000_00 },
          involuntaryConversion: { ...input.involuntaryConversion, replacementPropertyCostCents: cost },
          capitalLots: input.capitalLots.map((lot) => ({ ...lot, term: "long" })),
        }),
      );
      expect(mixed.federal.scheduleD.unrecapturedSection1250GainCents).toBe(expected);
    }
  });

  it("matches independent statutory oracle across randomized Section 121 + Section 1033 combinations", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"principal_residence" | "business_or_investment" | "condemned_real_property" | "other_personal">(
          "principal_residence",
          "business_or_investment",
          "condemned_real_property",
          "other_personal",
        ),
        fc.constantFrom<"short" | "long">("short", "long"),
        fc.integer({ min: 300_000_00, max: 900_000_00 }),
        fc.integer({ min: 50_000_00, max: 250_000_00 }),
        fc.integer({ min: 0, max: 900_000_00 }),
        fc.boolean(),
        fc.boolean(),
        (propertyType, term, proceedsCents, basisCents, replacementCostCents, electDeferral, meetsTwoYearTest) => {
          const months = meetsTwoYearTest ? 36 : 6;
          const res = calculateReturn(
            baseInput({
              homeSale: {
                salePriceCents: proceedsCents,
                adjustedBasisCents: basisCents,
                ownershipMonths: months,
                useMonths: months,
                isShortTerm: term === "short",
              },
              involuntaryConversion: {
                propertyType,
                isFederallyDeclaredDisaster: true,
                conversionYear: 2025,
                insuranceOrCondemnationProceedsCents: proceedsCents,
                adjustedBasisCents: basisCents,
                replacementPropertyCostCents: replacementCostCents,
                electDeferral,
                term,
              },
            }),
          );

          const realizedGain = Math.max(0, proceedsCents - basisCents);
          const homeSaleExcluded = meetsTwoYearTest ? Math.min(realizedGain, 250_000_00) : 0;
          const homeSaleTaxable = Math.max(0, realizedGain - homeSaleExcluded);
          const residence = propertyType === "principal_residence";
          const taxable = residence ? homeSaleTaxable : realizedGain;
          const pendingReplacement = replacementCostCents === 0;
          const deferred = electDeferral
            ? pendingReplacement
              ? taxable
              : Math.min(taxable, Math.max(0, replacementCostCents - basisCents))
            : 0;
          const expectedScheduleDGain = taxable - deferred + (residence ? 0 : homeSaleTaxable);

          expect(res.invariants).toEqual([]);
          expect(res.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(homeSaleExcluded);
          if (term === "short") {
            expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(expectedScheduleDGain);
            expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(0);
          } else {
            expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(0);
            expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(expectedScheduleDGain);
          }
          expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(expectedScheduleDGain);
        },
      ),
      { numRuns: 80 },
    );
  });
});
