import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { planTaxScenarios } from "../../src/tax/scenario-plan.js";
import { buildMfsSplitInputs } from "../../src/tax/scenario-plan-mfs.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

function w2(id: string, owner: "primary" | "spouse", wagesCents: number, state = "", stateWithheldCents = 0) {
  return {
    id,
    owner,
    employer: `${owner} Co`,
    state,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box16StateWagesCents: state ? wagesCents : 0,
    box17StateWithheldCents: stateWithheldCents,
  };
}

describe("scenario planner PR 1155 review regression properties", () => {
  it("never borrows primary TIN status when spouseTin is missing during MFS dependent assignment", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026) as fc.Arbitrary<TaxYear>,
        fc.integer({ min: 25_000_000, max: 35_000_000 }),
        fc.integer({ min: 6_000_000, max: 14_000_000 }),
        (taxYear, primaryWages, spouseWages) => {
          const baseMissingSpouseTin: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            w2s: [w2("w1", "primary", primaryWages), w2("w2", "spouse", spouseWages)],
            federalDependentCredits: {
              dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
              primaryTin: "work_ssn",
              specialSituations: false,
            },
          };
          const baseValidSpouseTin: TaxReturnInputDraft = {
            ...baseMissingSpouseTin,
            federalDependentCredits: { ...baseMissingSpouseTin.federalDependentCredits!, spouseTin: "work_ssn" },
          };

          const missingPlan = planTaxScenarios(baseMissingSpouseTin, [{ kind: "filing_status_compare" }]);
          const validPlan = planTaxScenarios(baseValidSpouseTin, [{ kind: "filing_status_compare" }]);
          const missingMfs = missingPlan.scenarios[0]?.mfsHouseholdComparison;
          const validMfs = validPlan.scenarios[0]?.mfsHouseholdComparison;
          if (!missingMfs || !validMfs) throw new Error("Missing MFS comparison");

          const split = buildMfsSplitInputs(TaxReturnInputSchema.parse(baseMissingSpouseTin));
          const spouseNoTinRes = calculateReturnWithState(
            {
              ...split.spouse,
              federalDependentCredits: { ...split.primary.federalDependentCredits!, primaryTin: undefined, spouseTin: undefined },
            },
            resolveSyncStateModule,
          );
          expect(spouseNoTinRes.federal.childTaxCreditAndOdcCents).toBe(0);
          expect(spouseNoTinRes.federal.additionalChildTaxCreditCents).toBe(0);

          expect(validMfs.dependentsAssignedTo).toBe("spouse");
          expect(missingMfs.combinedMfsNetTaxCents).toBeGreaterThan(validMfs.combinedMfsNetTaxCents);
        },
      ),
      { numRuns: 10 },
    );
  });

  it("compares TY2026 standard+12f vs Schedule A monotonically and handles investment interest, K-1 charity, and prior non-itemizer gifts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfj") as fc.Arbitrary<"single" | "mfj">,
        fc.integer({ min: 8_000_000, max: 25_000_000 }),
        fc.integer({ min: 50_000, max: 3_500_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        (filingStatus, wagesCents, smallGiftCents, incrementCents) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2026,
            filingStatus,
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [w2("w1", "primary", wagesCents)],
          };
          const plan = planTaxScenarios(base, [
            { kind: "charitable_gift", amountCents: smallGiftCents },
            { kind: "charitable_gift", amountCents: sumSafeCents([smallGiftCents, incrementCents]) },
          ]);
          expect(plan.scenarios[1]!.federalTaxCents).toBeLessThanOrEqual(plan.scenarios[0]!.federalTaxCents);
        },
      ),
      { numRuns: 16 },
    );

    const single2026: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 10_000_000)],
    };
    const monotonicPlan = planTaxScenarios(single2026, [
      { kind: "charitable_gift", amountCents: 1_610_000 },
      { kind: "charitable_gift", amountCents: 1_650_000 },
    ]);
    expect(monotonicPlan.scenarios[0]?.deductionUsed).toBe("standard");
    expect(monotonicPlan.scenarios[1]?.deductionUsed).toBe("standard");
    expect(monotonicPlan.scenarios[1]?.federalTaxCents).toBe(monotonicPlan.scenarios[0]?.federalTaxCents);

    const invInterestSingle: TaxReturnInputDraft = {
      ...single2026,
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 2_000_000 }],
      investmentInterestExpenseCents: 1_000_000,
    };
    const invSinglePlan = planTaxScenarios(invInterestSingle, [{ kind: "charitable_gift", amountCents: 1_500_000 }]);
    expect(invSinglePlan.scenarios[0]?.deductionUsed).toBe("itemized");
    expect(invSinglePlan.scenarios[0]?.federalTaxDeltaCents).toBeLessThan(-100_000);

    const invInterestMfj: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 5_000_000)],
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 5_000_000 }],
      investmentInterestExpenseCents: 5_000_000,
    };
    const invMfjPlan = planTaxScenarios(invInterestMfj, [{ kind: "charitable_gift", amountCents: 100_000 }]);
    expect(invMfjPlan.scenarios[0]?.deductionUsed).toBe("itemized");
    expect(invMfjPlan.scenarios[0]?.federalTaxDeltaCents).toBeLessThan(0);

    const k1CharityBase: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 8_000_000)],
      scheduleK1s: [
        {
          id: "k1-1",
          form: "1065",
          entityName: "Partner LP",
          owner: "primary",
          ordinaryBusinessCents: 1_000_000,
          charitableCashCents: 50_000,
        },
      ],
    };
    const k1Plan = planTaxScenarios(k1CharityBase, [{ kind: "charitable_gift", amountCents: 10_000 }]);
    expect(k1Plan.scenarios[0]?.deductionUsed).toBe("standard");
    expect(k1Plan.scenarios[0]?.taxableIncomeDeltaCents).toBe(-10_000);
    expect(k1Plan.scenarios[0]?.federalTaxDeltaCents).toBeLessThan(0);

    const priorExplicitNonItemizer: TaxReturnInputDraft = { ...single2026, obbbDeductions: { nonItemizerCharitableCashCents: 30_000 } };
    const priorPlan = planTaxScenarios(priorExplicitNonItemizer, [
      { kind: "charitable_gift", amountCents: 1_650_000 },
      { kind: "charitable_gift", amountCents: 2_000_000 },
    ]);
    expect(priorPlan.scenarios[0]?.deductionUsed).toBe("standard");
    expect(priorPlan.scenarios[0]?.taxableIncomeDeltaCents).toBe(-70_000);
    expect(priorPlan.scenarios[1]?.deductionUsed).toBe("itemized");
    expect(priorPlan.scenarios[1]?.federalTaxCents).toBeLessThan(priorPlan.scenarios[0]!.federalTaxCents);

    const ncWithholdingBase: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "NC",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 10_000_000, "NC", 400_000)],
    };
    const ncPlan = planTaxScenarios(ncWithholdingBase, [
      { kind: "charitable_gift", amountCents: 100_000 },
      { kind: "charitable_gift", amountCents: 2_500_000 },
    ]);
    expect(ncPlan.scenarios[0]?.deductionUsed).toBe("standard");
    expect(ncPlan.scenarios[0]?.warningsAdded).not.toContain("SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");
    expect(ncPlan.scenarios[1]?.deductionUsed).toBe("itemized");
    expect(ncPlan.scenarios[1]?.warningsAdded).toContain("SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");
  });

  it("ignores unused Form 4952 elections on standard-deduction returns and includes 28% collectibles / 25% section 1250 gains in ordinary bracket headroom", () => {
    const std4952Base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 5_500_000)],
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: 3_000_000, box1bQualifiedDividendsCents: 3_000_000 }],
      investmentInterestExpenseCents: 500_000,
      electQualifiedDividendsAndLtcgCents: 2_000_000,
    };
    const std4952Plan = planTaxScenarios(std4952Base, [{ kind: "custom_patch", patch: {} }]);
    const stdDed2025 = taxParamsFor(2025, "single").federal.standardDeductionCents;
    const ord22Std = std4952Plan.base.cliffs.find((c) => c.id === "ordinary_22_bracket");
    expect(std4952Plan.base.deductionUsed).toBe("standard");
    expect(ord22Std?.active).toBe(false);
    expect(ord22Std?.currentMetricCents).toBe(sumSafeCents([5_500_000, -stdDed2025]));

    const item4952Base: TaxReturnInputDraft = { ...std4952Base, scheduleA: { mortgageInterestCents: 2_000_000 } };
    const item4952Plan = planTaxScenarios(item4952Base, [{ kind: "custom_patch", patch: {} }]);
    const ord22Item = item4952Plan.base.cliffs.find((c) => c.id === "ordinary_22_bracket");
    expect(item4952Plan.base.deductionUsed).toBe("itemized");
    expect(ord22Item?.active).toBe(true);
    expect(ord22Item?.currentMetricCents).toBe(5_000_000);

    const collectiblesBelow24: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 6_000_000)],
      form1099Divs: [
        {
          id: "coll-div-1",
          payer: "Gold ETF",
          box1aOrdinaryDividendsCents: 0,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 2_000_000,
          box2dCollectiblesGainCents: 2_000_000,
        },
      ],
    };
    const collPlan = planTaxScenarios(collectiblesBelow24, [{ kind: "custom_patch", patch: {} }]);
    const ord22Coll = collPlan.base.cliffs.find((c) => c.id === "ordinary_22_bracket");
    expect(ord22Coll?.active).toBe(true);
    expect(ord22Coll?.currentMetricCents).toBe(sumSafeCents([8_000_000, -stdDed2025]));

    const ceiling24 = taxParamsFor(2025, "single").federal.ordinaryBrackets[3]!.upToCents;
    const collectiblesAbove24: TaxReturnInputDraft = {
      ...collectiblesBelow24,
      w2s: [w2("w1", "primary", sumSafeCents([19_000_000, stdDed2025]))],
    };
    const collHighPlan = planTaxScenarios(collectiblesAbove24, [{ kind: "custom_patch", patch: {} }]);
    const ord32Coll = collHighPlan.base.cliffs.find((c) => c.id === "ordinary_32_bracket");
    expect(ord32Coll?.active).toBe(false);
    expect(ord32Coll?.currentMetricCents).toBe(ceiling24);
    expect(ord32Coll?.additionalIncomeToTriggerCents).toBe(sumSafeCents([ceiling24, -19_000_000, 1]));

    const sec1250Base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 6_000_000)],
      form1099Divs: [
        {
          id: "reit-1",
          payer: "REIT",
          box1aOrdinaryDividendsCents: 0,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 2_000_000,
          box2bUnrecap1250GainCents: 2_000_000,
        },
      ],
    };
    const sec1250Plan = planTaxScenarios(sec1250Base, [{ kind: "custom_patch", patch: {} }]);
    const ord22Sec1250 = sec1250Plan.base.cliffs.find((c) => c.id === "ordinary_22_bracket");
    expect(ord22Sec1250?.active).toBe(true);
    expect(ord22Sec1250?.currentMetricCents).toBe(sumSafeCents([8_000_000, -stdDed2025]));
  });

  it("evaluates household Medicare/IRMAA cliffs across both spouses on MFJ-to-MFS comparison and keeps standalone MFS primary-gated", () => {
    const devinExample: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      primaryAge: 60,
      spouseAge: 66,
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 11_500_000), w2("w2", "spouse", 13_000_000)],
    };
    const stillActivePlan = planTaxScenarios(devinExample, [{ kind: "filing_status_compare" }]);
    expect(stillActivePlan.base.cliffs.find((c) => c.id === "irmaa_tier1")?.active).toBe(true);
    expect(stillActivePlan.scenarios[0]?.cliffsResolved).not.toContain("irmaa_tier1");
    expect(stillActivePlan.scenarios[0]?.cliffs.find((c) => c.id === "irmaa_tier1")?.active).toBe(true);

    const genuinelyResolved: TaxReturnInputDraft = {
      ...devinExample,
      w2s: [w2("w1", "primary", 15_000_000), w2("w2", "spouse", 9_000_000)],
    };
    const resolvedPlan = planTaxScenarios(genuinelyResolved, [{ kind: "filing_status_compare" }]);
    expect(resolvedPlan.base.cliffs.find((c) => c.id === "irmaa_tier1")?.active).toBe(true);
    expect(resolvedPlan.scenarios[0]?.cliffsResolved).toContain("irmaa_tier1");

    const spouseTriggered: TaxReturnInputDraft = {
      ...devinExample,
      w2s: [w2("w1", "primary", 10_000_000), w2("w2", "spouse", 11_500_000)],
    };
    const triggeredPlan = planTaxScenarios(spouseTriggered, [{ kind: "filing_status_compare" }]);
    expect(triggeredPlan.base.cliffs.find((c) => c.id === "irmaa_tier1")?.active).toBe(false);
    expect(triggeredPlan.scenarios[0]?.cliffsTriggered).toContain("irmaa_tier1");

    const bothSeniorSpouseStillOver: TaxReturnInputDraft = {
      ...devinExample,
      primaryAge: 66,
      spouseAge: 67,
      w2s: [w2("w1", "primary", 9_000_000), w2("w2", "spouse", 13_000_000)],
    };
    const bothSeniorPlan = planTaxScenarios(bothSeniorSpouseStillOver, [{ kind: "filing_status_compare" }]);
    expect(bothSeniorPlan.base.cliffs.find((c) => c.id === "irmaa_tier1")?.active).toBe(true);
    expect(bothSeniorPlan.scenarios[0]?.cliffsResolved).not.toContain("irmaa_tier1");

    const standaloneMfsYoungPrimary: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      roundingMode: "cents",
      primaryAge: 60,
      spouseAge: 66,
      federalDependentCredits: { dependents: [] },
      w2s: [w2("w1", "primary", 12_000_000)],
    };
    const standalonePlan = planTaxScenarios(standaloneMfsYoungPrimary, [{ kind: "custom_patch", patch: {} }]);
    expect(standalonePlan.base.cliffs.some((c) => c.id.startsWith("irmaa_"))).toBe(false);
  });

  it("keeps mfsHouseholdComparison gross and net deltas 100% consistent with reported gross and net totals", () => {
    const eicMfjBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      w2s: [w2("w1", "primary", 2_200_000), w2("w2", "spouse", 600_000)],
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
      federalDependentCredits: {
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
      },
    };
    const plan = planTaxScenarios(eicMfjBase, [{ kind: "filing_status_compare" }]);
    const mfs = plan.scenarios[0]?.mfsHouseholdComparison;
    if (!mfs) throw new Error("Missing MFS comparison");
    expect(mfs.baseTotalTaxCents).toBe(plan.base.totalTaxCents);
    expect(mfs.baseNetTaxCents).toBe(plan.base.netTaxCents);
    expect(mfs.combinedMfsTaxDeltaVsBaseCents).toBe(sumSafeCents([mfs.combinedMfsTotalTaxCents, -plan.base.totalTaxCents]));
    expect(mfs.combinedMfsDeltaVsBaseCents).toBe(mfs.combinedMfsTaxDeltaVsBaseCents);
    expect(mfs.combinedMfsNetTaxDeltaVsBaseCents).toBe(sumSafeCents([mfs.combinedMfsNetTaxCents, -plan.base.netTaxCents]));
    expect(mfs.combinedMfsNetTaxDeltaVsBaseCents).not.toBe(mfs.combinedMfsTaxDeltaVsBaseCents);
    expect(sumSafeCents([mfs.combinedMfsNetTaxDeltaVsBaseCents, -mfs.combinedMfsTaxDeltaVsBaseCents])).toBe(
      sumSafeCents([plan.base.refundableCreditsCents, -mfs.combinedMfsRefundableCreditsCents]),
    );
  });
});
