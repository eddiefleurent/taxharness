import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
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
          const expectedNontaxable = Number(
            (2n * BigInt(conversion) * BigInt(basis) + BigInt(yearEndBalance)) / (2n * BigInt(yearEndBalance)),
          );
          expect(res.federal.form8606?.nontaxableConversionCents).toBe(expectedNontaxable);
          expect(res.federal.form8606?.taxableConversionCents).toBe(sumSafeCents([conversion, -expectedNontaxable]));
        },
      ),
      { numRuns: 20 },
    );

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
});
