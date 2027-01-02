import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { applyScenarioToInput, planTaxScenarios } from "../../src/tax/scenario-plan.js";
import { buildMfsSplitInputs } from "../../src/tax/scenario-plan-mfs.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

describe("scenario planner MFS, Form 8606, state 401(k), and charitable subtotal properties", () => {
  it("partitions MFJ joint Schedule A and itemized subtotals without duplication and enforces IRC section 63(c)(6)(A)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5_000_000, max: 25_000_000 }),
        fc.integer({ min: 1_000_000, max: 25_000_000 }),
        fc.integer({ min: 0, max: 6_000_000 }),
        fc.integer({ min: 0, max: 4_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (primaryWages, spouseWages, cashGift, mortgageInterest, salt) => {
          const base = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [
              { id: "w1", owner: "primary", employer: "A", box1WagesCents: primaryWages, box2FedWithheldCents: 0 },
              { id: "w2", owner: "spouse", employer: "B", box1WagesCents: spouseWages, box2FedWithheldCents: 0 },
            ],
            scheduleA: { charitableCashCents: cashGift, mortgageInterestCents: mortgageInterest, stateAndLocalTaxesCents: salt },
          });
          const split = buildMfsSplitInputs(base);
          expect(sumSafeCents([split.primary.scheduleA?.charitableCashCents ?? 0, split.spouse.scheduleA?.charitableCashCents ?? 0])).toBe(
            cashGift,
          );
          expect(
            sumSafeCents([split.primary.scheduleA?.mortgageInterestCents ?? 0, split.spouse.scheduleA?.mortgageInterestCents ?? 0]),
          ).toBe(mortgageInterest);
          expect(
            sumSafeCents([split.primary.scheduleA?.stateAndLocalTaxesCents ?? 0, split.spouse.scheduleA?.stateAndLocalTaxesCents ?? 0]),
          ).toBe(salt);

          const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
          const sc = plan.scenarios[0];
          if (!sc?.mfsHouseholdComparison) throw new Error("Expected MFS household comparison");
          expect(sc.mfsHouseholdComparison.primaryMfsTotalTaxCents).toBe(sc.totalTaxCents);
          expect(sc.notes?.some((n) => n.includes("50/50"))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );

    const asymmetric: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 1_000_000, box2FedWithheldCents: 0 },
      ],
      scheduleA: { charitableCashCents: 3_600_000 },
    };
    const plan = planTaxScenarios(asymmetric, [{ kind: "filing_status_compare" }]);
    const sc = plan.scenarios[0];
    if (!sc?.mfsHouseholdComparison) throw new Error("Missing MFS comparison");
    const split = buildMfsSplitInputs(TaxReturnInputSchema.parse(asymmetric));
    const bothItemizedTax = sumSafeCents([
      calculateReturnWithState({ ...split.primary, electItemized: true, spouseItemizes: true }, resolveSyncStateModule).federal
        .totalTaxCents,
      calculateReturnWithState({ ...split.spouse, electItemized: true, spouseItemizes: true }, resolveSyncStateModule).federal
        .totalTaxCents,
    ]);
    const bothStandardTax = sumSafeCents([
      calculateReturnWithState({ ...split.primary, scheduleA: undefined, itemizedDeductionsCents: 0 }, resolveSyncStateModule).federal
        .totalTaxCents,
      calculateReturnWithState({ ...split.spouse, scheduleA: undefined, itemizedDeductionsCents: 0 }, resolveSyncStateModule).federal
        .totalTaxCents,
    ]);
    expect(sc.mfsHouseholdComparison.combinedMfsTotalTaxCents).toBe(Math.min(bothItemizedTax, bothStandardTax));
  });

  it("conserves owner-tagged Schedule C and SSA-1099 income across primary and spouse MFS returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("primary", "spouse") as fc.Arbitrary<"primary" | "spouse">,
        fc.integer({ min: 500_000, max: 8_000_000 }),
        fc.integer({ min: 0, max: 400_000 }),
        fc.integer({ min: 500_000, max: 8_000_000 }),
        fc.integer({ min: 0, max: 4_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        (scheduleCOwner, mainProfit, mainExpenses, spouseProfit, spouseBizReceipts, spouseSsa) => {
          const base = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            scheduleCOwner,
            scheduleCNetProfitCents: mainProfit,
            scheduleCExpensesCents: mainExpenses,
            spouseScheduleCNetProfitCents: spouseProfit,
            scheduleCBusinesses:
              spouseBizReceipts > 0 ? [{ owner: "spouse", businessName: "Shop", grossReceiptsCents: spouseBizReceipts }] : [],
            ssa1099s: spouseSsa > 0 ? [{ recipient: "spouse", box5NetBenefitsCents: spouseSsa, box6FederalTaxWithheldCents: 0 }] : [],
          });
          const mfjRes = calculateReturnWithState(base, resolveSyncStateModule);
          const split = buildMfsSplitInputs(base);
          const primaryRes = calculateReturnWithState(split.primary, resolveSyncStateModule);
          const spouseRes = calculateReturnWithState(split.spouse, resolveSyncStateModule);

          expect(sumSafeCents([primaryRes.federal.scheduleCNetProfitCents, spouseRes.federal.scheduleCNetProfitCents])).toBe(
            mfjRes.federal.scheduleCNetProfitCents,
          );
          expect(sumSafeCents([primaryRes.federal.socialSecurityGrossCents ?? 0, spouseRes.federal.socialSecurityGrossCents ?? 0])).toBe(
            mfjRes.federal.socialSecurityGrossCents ?? 0,
          );
          expect(spouseRes.federal.scheduleCNetProfitCents).toBeGreaterThan(0);

          const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
          expect(plan.scenarios[0]?.mfsHouseholdComparison?.spouseMfsTotalTaxCents).toBe(spouseRes.federal.totalTaxCents);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("preserves Form 8606 total IRA pool invariant during Roth conversions and notes over-balance requests", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000_000, max: 20_000_000 }),
        fc.integer({ min: 100_000, max: 10_000_000 }),
        fc.integer({ min: 100_000, max: 20_000_000 }),
        (yearEndBalance, rawBasis, rawConversion) => {
          const basis = Math.min(rawBasis, yearEndBalance);
          const conversion = Math.min(rawConversion, yearEndBalance);
          const base = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
            form8606: { priorBasisCents: basis, yearEndTraditionalIraValueCents: yearEndBalance },
          });
          const applied = applyScenarioToInput(base, { kind: "roth_conversion", amountCents: conversion }, 0);
          expect(applied.input.form8606?.yearEndTraditionalIraValueCents).toBe(sumSafeCents([yearEndBalance, -conversion]));
          const res = calculateReturnWithState(applied.input, resolveSyncStateModule);
          expect(res.federal.form8606?.totalIraValueCents).toBe(yearEndBalance);
          const actualNontaxable = res.federal.form8606?.nontaxableConversionCents;
          if (actualNontaxable === undefined) throw new Error("Expected Form 8606 result");
          const exactNum = BigInt(conversion) * BigInt(basis);
          const exactDen = BigInt(yearEndBalance);
          const q = BigInt(actualNontaxable);
          expect((2n * q - 1n) * exactDen <= 2n * exactNum).toBe(true);
          expect(2n * exactNum < (2n * q + 1n) * exactDen).toBe(true);
          expect(res.federal.form8606?.taxableConversionCents).toBe(sumSafeCents([conversion, -actualNontaxable]));
        },
      ),
      { numRuns: 20 },
    );

    const fractionalCases = [
      { yearEndBalance: 2_000_000, basis: 1_000_001, conversion: 1_000_000, expectedNontaxable: 500_001 },
      { yearEndBalance: 3_000_000, basis: 1_000_000, conversion: 1_000_000, expectedNontaxable: 333_333 },
      { yearEndBalance: 3_000_000, basis: 2_000_000, conversion: 1_000_000, expectedNontaxable: 666_667 },
    ] as const;
    for (const tc of fractionalCases) {
      const base = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
        form8606: { priorBasisCents: tc.basis, yearEndTraditionalIraValueCents: tc.yearEndBalance },
      });
      const applied = applyScenarioToInput(base, { kind: "roth_conversion", amountCents: tc.conversion }, 0);
      const res = calculateReturnWithState(applied.input, resolveSyncStateModule);
      expect(res.federal.form8606?.nontaxableConversionCents).toBe(tc.expectedNontaxable);
      expect(res.federal.form8606?.taxableConversionCents).toBe(sumSafeCents([tc.conversion, -tc.expectedNontaxable]));
    }

    const overBalancePlan = planTaxScenarios(
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        form8606: { priorBasisCents: 1_000_000, yearEndTraditionalIraValueCents: 2_000_000 },
      },
      [{ kind: "roth_conversion", amountCents: 5_000_000 }],
    );
    expect(overBalancePlan.scenarios[0]?.notes?.some((n) => n.includes("floored at $0"))).toBe(true);
  });

  it("preserves PA Box 16 wages on 401(k) deferral while reducing non-PA states and avoiding false Box 13 warnings", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("PA", "NC", "CA", "NJ") as fc.Arbitrary<"PA" | "NC" | "CA" | "NJ">,
        fc.integer({ min: 5_000_000, max: 18_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        (state, wages, deferral) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state,
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Employer",
                state,
                box1WagesCents: wages,
                box2FedWithheldCents: 0,
                box16StateWagesCents: wages,
                box17StateWithheldCents: 0,
              },
            ],
            iraDeduction: { primary: { traditionalContributionCents: 300_000 } },
          };
          const plan = planTaxScenarios(base, [{ kind: "traditional_401k_or_ira", amountCents: deferral, accountType: "401k" }]);
          const sc = plan.scenarios[0];
          expect(sc?.warningsAdded).not.toContain("W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX");
          if (state === "PA") {
            expect(sc?.stateTaxDeltaCents).toBe(0);
          } else {
            expect(sc?.stateTaxDeltaCents ?? 1).toBeLessThan(0);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("preserves itemizedDeductionsCents subtotal across charitable cash gifts without overwriting with a gift-only Schedule A", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2_500_000, max: 6_000_000 }), fc.integer({ min: 10_000, max: 500_000 }), (subtotalCents, giftCents) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
          itemizedDeductionsCents: subtotalCents,
        };
        const plan = planTaxScenarios(base, [{ kind: "charitable_gift", amountCents: giftCents }]);
        const sc = plan.scenarios[0];
        expect(sc?.deductionUsed).toBe("itemized");
        expect(sc?.taxableIncomeDeltaCents).toBe(-giftCents);
        expect(sc?.totalTaxDeltaCents ?? 1).toBeLessThan(0);
        expect(sc?.notes?.some((n) => n.includes("itemizedDeductionsCents"))).toBe(true);
      }),
      { numRuns: 16 },
    );
  });

  it("applies explicit HSA scenario coverage over existing return coverage while falling back when omitted", () => {
    fc.assert(
      fc.property(fc.constantFrom(2022, 2023, 2024, 2025, 2026) as fc.Arbitrary<TaxYear>, (taxYear) => {
        const limits = taxParamsFor(taxYear, "single").federal.hsa;
        const contributionCents = sumSafeCents([limits.self, 150_000]);
        expect(contributionCents).toBeLessThanOrEqual(limits.family);
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: "self", directContributionsCents: 0 },
        };
        const plan = planTaxScenarios(base, [
          { kind: "hsa_contribution", amountCents: contributionCents, coverage: "family" },
          { kind: "hsa_contribution", amountCents: contributionCents },
        ]);
        expect(plan.scenarios[0]?.agiDeltaCents).toBe(-contributionCents);
        expect(plan.scenarios[1]?.agiDeltaCents).toBe(-limits.self);
      }),
      { numRuns: 10 },
    );

    const family2025 = planTaxScenarios(
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        hsa: { coverage: "self", directContributionsCents: 0 },
      },
      [{ kind: "hsa_contribution", amountCents: 800_000, coverage: "family" }],
    );
    expect(family2025.scenarios[0]?.agiDeltaCents).toBe(-800_000);

    const spouseOverride = applyScenarioToInput(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [
          { id: "w1", owner: "primary", employer: "A", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
          { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
        ],
        hsa: { coverage: "self", spouseCoverage: "self", directContributionsCents: 0, spouseDirectContributionsCents: 0 },
      }),
      { kind: "hsa_contribution", amountCents: 400_000, owner: "spouse", coverage: "family" },
      0,
    );
    expect(spouseOverride.input.hsa?.spouseCoverage).toBe("family");
  });

  it("does not double-count Form 6252 installment gains or other unowned schedules on MFS comparison", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000_000, max: 40_000_000 }),
        fc.integer({ min: 1_000_000, max: 9_000_000 }),
        fc.integer({ min: 1_000_000, max: 8_000_000 }),
        (sellingPriceCents, adjustedBasisCents, paymentCents) => {
          const base = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [
              { id: "w1", owner: "primary", employer: "A", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 },
              { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 7_000_000, box2FedWithheldCents: 0 },
            ],
            form6252: {
              sellingPriceCents,
              adjustedBasisCents,
              paymentsReceivedCurrentYearCents: paymentCents,
              isYearOfSale: true,
              term: "long",
              propertyType: "capital",
            },
          });
          const mfjRes = calculateReturnWithState(base, resolveSyncStateModule);
          const split = buildMfsSplitInputs(base);
          expect(split.spouse.form6252).toBeUndefined();
          expect(split.notes.some((n) => n.includes("double-counting"))).toBe(true);

          const primaryRes = calculateReturnWithState(split.primary, resolveSyncStateModule);
          const spouseRes = calculateReturnWithState(split.spouse, resolveSyncStateModule);
          const mfjGain = mfjRes.federal.scheduleD?.form6252LongTermGainCents ?? 0;
          const primaryGain = primaryRes.federal.scheduleD?.form6252LongTermGainCents ?? 0;
          const spouseGain = spouseRes.federal.scheduleD?.form6252LongTermGainCents ?? 0;
          expect(mfjGain).toBeGreaterThan(0);
          expect(spouseGain).toBe(0);
          expect(sumSafeCents([primaryGain, spouseGain])).toBe(mfjGain);

          const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
          expect(plan.scenarios[0]?.mfsHouseholdComparison?.spouseMfsTotalTaxCents).toBe(spouseRes.federal.totalTaxCents);
        },
      ),
      { numRuns: 16 },
    );

    const baseWith6781 = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 },
      ],
      form6781: { netSection1256GainLossCents: 2_000_000 },
    });
    const split6781 = buildMfsSplitInputs(baseWith6781);
    expect(split6781.spouse.form6781).toBeUndefined();
    const primary6781 = calculateReturnWithState(split6781.primary, resolveSyncStateModule);
    const spouse6781 = calculateReturnWithState(split6781.spouse, resolveSyncStateModule);
    const mfj6781 = calculateReturnWithState(baseWith6781, resolveSyncStateModule);
    expect(
      sumSafeCents([
        primary6781.federal.scheduleD?.combinedCapitalGainLossCents ?? 0,
        spouse6781.federal.scheduleD?.combinedCapitalGainLossCents ?? 0,
      ]),
    ).toBe(mfj6781.federal.scheduleD?.combinedCapitalGainLossCents ?? 0);
  });

  it("splits joint QOF deferred gain and Section 1045 rollover cost across MFS returns without doubling", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5_000_000, max: 30_000_000 }),
        fc.integer({ min: 1_000_000, max: 4_000_000 }),
        fc.integer({ min: 100_001, max: 1_000_001 }),
        (proceedsCents, costBasisCents, deferredCents) => {
          const base = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [
              { id: "w1", owner: "primary", employer: "A", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
              { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
            ],
            capitalLots: [
              {
                id: "qof-joint-1",
                source: "1099-b",
                broker: "Broker",
                description: "Joint QOF Sale",
                term: "long",
                covered: true,
                dateAcquired: "2022-01-10",
                dateSold: "2025-05-10",
                proceedsCents,
                costBasisCents,
                qofDeferredGainCents: deferredCents,
                qofEin: "12-3456789",
                qofInvestmentDate: "2025-06-01",
                owner: "joint",
              },
            ],
          });
          const split = buildMfsSplitInputs(base);
          const pLot = split.primary.capitalLots[0];
          const sLot = split.spouse.capitalLots[0];
          expect(sumSafeCents([pLot?.qofDeferredGainCents ?? 0, sLot?.qofDeferredGainCents ?? 0])).toBe(deferredCents);
          expect(sumSafeCents([pLot?.proceedsCents ?? 0, sLot?.proceedsCents ?? 0])).toBe(proceedsCents);
          expect(sumSafeCents([pLot?.costBasisCents ?? 0, sLot?.costBasisCents ?? 0])).toBe(costBasisCents);

          const mfjRes = calculateReturnWithState(base, resolveSyncStateModule);
          const pRes = calculateReturnWithState(split.primary, resolveSyncStateModule);
          const sRes = calculateReturnWithState(split.spouse, resolveSyncStateModule);
          expect(
            sumSafeCents([pRes.federal.scheduleD?.netLongTermGainLossCents ?? 0, sRes.federal.scheduleD?.netLongTermGainLossCents ?? 0]),
          ).toBe(mfjRes.federal.scheduleD?.netLongTermGainLossCents ?? 0);
        },
      ),
      { numRuns: 16 },
    );

    const qsbsBase = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      capitalLots: [
        {
          id: "qsbs-joint-1",
          source: "1099-b",
          broker: "Broker",
          description: "Joint Section 1045 Rollover",
          term: "long",
          covered: true,
          dateAcquired: "2020-01-10",
          dateSold: "2025-05-10",
          proceedsCents: 2_000_001,
          costBasisCents: 500_001,
          isQsbs: true,
          qsbsIssuer: "Startup Inc",
          qsbsAcquiredDate: "2020-01-10",
          qsbsAggregateBasisCents: 500_001,
          section1045RolloverCostCents: 1_500_001,
          section1045ReplacementDate: "2025-06-01",
          section1045ReplacementIssuer: "Next Startup Inc",
          owner: "joint",
        },
      ],
    });
    const qsbsSplit = buildMfsSplitInputs(qsbsBase);
    expect(
      sumSafeCents([
        qsbsSplit.primary.capitalLots[0]?.section1045RolloverCostCents ?? 0,
        qsbsSplit.spouse.capitalLots[0]?.section1045RolloverCostCents ?? 0,
      ]),
    ).toBe(1_500_001);
    expect(
      sumSafeCents([
        qsbsSplit.primary.capitalLots[0]?.qsbsAggregateBasisCents ?? 0,
        qsbsSplit.spouse.capitalLots[0]?.qsbsAggregateBasisCents ?? 0,
      ]),
    ).toBe(500_001);
  });

  it("emits explicit explanatory notes when non-MFJ returns request spouse-owned scenarios", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          { filingStatus: "mfs" as const, qualifyingSurvivingSpouse: false, label: "MFS" },
          { filingStatus: "single" as const, qualifyingSurvivingSpouse: false, label: "SINGLE" },
          { filingStatus: "hoh" as const, qualifyingSurvivingSpouse: false, label: "HOH" },
          { filingStatus: "mfj" as const, qualifyingSurvivingSpouse: true, label: "QSS" },
        ),
        fc.integer({ min: 100_000, max: 1_500_000 }),
        (statusCfg, amountCents) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: statusCfg.filingStatus,
            qualifyingSurvivingSpouse: statusCfg.qualifyingSurvivingSpouse,
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [
              { id: "w1", owner: "primary", employer: "Primary Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
              { id: "w2", owner: "spouse", employer: "Spouse Co", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
            ],
          };
          const plan = planTaxScenarios(base, [
            { kind: "roth_conversion", amountCents, owner: "spouse" },
            { kind: "capital_gain_harvest", amountCents, owner: "spouse" },
            { kind: "traditional_401k_or_ira", amountCents, accountType: "401k", owner: "spouse" },
            { kind: "traditional_401k_or_ira", amountCents, accountType: "ira", owner: "spouse" },
            { kind: "hsa_contribution", amountCents, owner: "spouse" },
          ]);
          for (const sc of plan.scenarios) {
            expect(sc.agiDeltaCents).toBe(0);
            expect(sc.totalTaxDeltaCents).toBe(0);
            expect(sc.marginalEffectiveRateBps).toBe(0);
            expect(sc.notes?.some((n) => n.includes("not applicable") && n.includes(statusCfg.label))).toBe(true);
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});
