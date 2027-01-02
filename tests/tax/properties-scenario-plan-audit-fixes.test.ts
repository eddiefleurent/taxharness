import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { planTaxScenarios, type ScenarioCliffEvaluation, type ScenarioCliffId } from "../../src/tax/scenario-plan.js";
import { buildMfsSplitInputs } from "../../src/tax/scenario-plan-mfs.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

function oracleNetTotals(input: TaxReturnInputDraft) {
  const res = calculateReturnWithState(input, resolveSyncStateModule);
  const stateRows = res.stateReturns ?? (res.state.status !== "federal_only" ? [res.state] : []);
  const federalTaxCents = res.federal.totalTaxCents;
  const stateTaxCents = sumSafeCents(stateRows.map((s) => s.totalTaxCents));
  const totalTaxCents = sumSafeCents([federalTaxCents, stateTaxCents]);
  const fedRefundable = sumSafeCents([
    res.federal.additionalChildTaxCreditCents,
    res.federal.earnedIncomeCreditCents,
    res.federal.educationRefundableCreditCents,
    res.federal.netPremiumTaxCreditCents,
    res.federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0,
    res.federal.irc1341?.schedule3Line13zCreditCents ?? 0,
  ]);
  const stateRefundable = sumSafeCents(stateRows.map((s) => s.refundableCreditsCents ?? 0));
  const refundableCreditsCents = sumSafeCents([fedRefundable, stateRefundable]);
  const netTaxCents = sumSafeCents([totalTaxCents, -refundableCreditsCents]);
  return { res, federalTaxCents, stateTaxCents, totalTaxCents, refundableCreditsCents, netTaxCents };
}

function addOrdinaryProbe(input: TaxReturnInputDraft, deltaCents: number): TaxReturnInputDraft {
  const parsed = TaxReturnInputSchema.parse(input);
  return { ...parsed, additionalIncomeCents: sumSafeCents([parsed.additionalIncomeCents, deltaCents]) };
}

function assertCliffExactBoundary(input: TaxReturnInputDraft, cliff: ScenarioCliffEvaluation): void {
  expect(cliff.distanceCents).toBe(sumSafeCents([cliff.thresholdCents, -cliff.currentMetricCents]));
  if (cliff.active) {
    expect(cliff.additionalIncomeToTriggerCents).toBe(0);
    return;
  }
  if (cliff.additionalIncomeToTriggerCents === null) return;
  const delta = cliff.additionalIncomeToTriggerCents;
  expect(delta).toBeGreaterThan(0);
  const step = input.roundingMode === "wholeDollar" ? 100 : 1;
  const below = Math.max(0, sumSafeCents([delta, -step]));
  const belowCliff = planTaxScenarios(addOrdinaryProbe(input, below), [{ kind: "custom_patch", patch: {} }], {
    includeAllCliffs: true,
  }).base.cliffs.find((c) => c.id === cliff.id);
  const atCliff = planTaxScenarios(addOrdinaryProbe(input, delta), [{ kind: "custom_patch", patch: {} }], {
    includeAllCliffs: true,
  }).base.cliffs.find((c) => c.id === cliff.id);
  expect(belowCliff?.active).toBe(false);
  expect(atCliff?.active).toBe(true);
}

describe("scenario planner audit fixes: P0 MFS netTax, P1 guards & cliffs, P2 rate & notes", () => {
  it("P0: compares MFS vs MFJ by netTaxCents after refundable EITC/ACTC, breaks down fed/state/refundable, and surfaces spouse warnings", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026) as fc.Arbitrary<TaxYear>,
        fc.integer({ min: 1_500_000, max: 3_500_000 }),
        fc.integer({ min: 0, max: 1_200_000 }),
        fc.constantFrom("none", "NY") as fc.Arbitrary<"none" | "NY">,
        (taxYear, primaryWages, spouseWages, state) => {
          const base: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "mfj",
            state,
            roundingMode: "cents",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "A",
                state: state === "none" ? "" : state,
                box1WagesCents: primaryWages,
                box2FedWithheldCents: 0,
                box16StateWagesCents: state === "none" ? 0 : primaryWages,
                box17StateWithheldCents: 0,
              },
              ...(spouseWages > 0
                ? [
                    {
                      id: "w2",
                      owner: "spouse" as const,
                      employer: "B",
                      state: state === "none" ? "" : state,
                      box1WagesCents: spouseWages,
                      box2FedWithheldCents: 0,
                      box16StateWagesCents: state === "none" ? 0 : spouseWages,
                      box17StateWithheldCents: 0,
                    },
                  ]
                : []),
            ],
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

          const baseOracle = oracleNetTotals(base);
          expect(baseOracle.refundableCreditsCents).toBeGreaterThan(200_000);

          const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
          const sc = plan.scenarios[0];
          const mfs = sc?.mfsHouseholdComparison;
          if (!sc || !mfs) throw new Error("Missing MFS household comparison");

          const split = buildMfsSplitInputs(TaxReturnInputSchema.parse(base));
          const pClaimsPrimary = oracleNetTotals(split.primary);
          const pClaimsSpouse = oracleNetTotals(split.spouse);
          const primaryAssignNet = sumSafeCents([pClaimsPrimary.netTaxCents, pClaimsSpouse.netTaxCents]);

          expect(plan.base.netTaxCents).toBe(baseOracle.netTaxCents);
          expect(plan.base.refundableCreditsCents).toBe(baseOracle.refundableCreditsCents);
          expect(mfs.baseTotalTaxCents).toBe(baseOracle.totalTaxCents);
          expect(mfs.baseNetTaxCents).toBe(baseOracle.netTaxCents);
          expect(mfs.combinedMfsTotalTaxCents).toBe(sumSafeCents([mfs.primaryMfsTotalTaxCents, mfs.spouseMfsTotalTaxCents]));
          expect(mfs.combinedMfsTaxDeltaVsBaseCents).toBe(sumSafeCents([mfs.combinedMfsTotalTaxCents, -baseOracle.totalTaxCents]));
          expect(mfs.combinedMfsDeltaVsBaseCents).toBe(mfs.combinedMfsTaxDeltaVsBaseCents);
          expect(mfs.combinedMfsNetTaxCents).toBe(sumSafeCents([mfs.primaryMfsNetTaxCents, mfs.spouseMfsNetTaxCents]));
          expect(mfs.combinedMfsNetTaxDeltaVsBaseCents).toBe(sumSafeCents([mfs.combinedMfsNetTaxCents, -baseOracle.netTaxCents]));
          expect(mfs.combinedMfsNetTaxCents).toBeLessThanOrEqual(primaryAssignNet);
          expect(mfs.combinedMfsNetTaxDeltaVsBaseCents).toBeGreaterThan(200_000);
          expect(mfs.combinedMfsRefundableCreditsCents).toBe(
            sumSafeCents([mfs.primaryMfsRefundableCreditsCents, mfs.spouseMfsRefundableCreditsCents]),
          );
          expect(sumSafeCents([mfs.primaryMfsFederalTaxCents, mfs.primaryMfsStateTaxCents])).toBe(mfs.primaryMfsTotalTaxCents);
          expect(sumSafeCents([mfs.spouseMfsFederalTaxCents, mfs.spouseMfsStateTaxCents])).toBe(mfs.spouseMfsTotalTaxCents);
          expect(sc.notes?.some((n) => n.toLowerCase().includes("dependent"))).toBe(true);
          expect(mfs.dependentsAssignedTo === "primary" || mfs.dependentsAssignedTo === "spouse").toBe(true);
          if (mfs.dependentsAssignedTo === "primary") {
            expect(mfs.combinedMfsNetTaxCents).toBe(primaryAssignNet);
          } else {
            expect(mfs.combinedMfsNetTaxCents).toBeLessThan(primaryAssignNet);
          }
          expect(pClaimsPrimary.res.federal.earnedIncomeCreditCents).toBe(0);
          expect(pClaimsSpouse.res.federal.earnedIncomeCreditCents).toBe(0);
        },
      ),
      { numRuns: 12 },
    );

    const spouseWarningReturn: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      primaryAge: 40,
      spouseAge: 67,
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
      ],
      obbbDeductions: { spouseAge65OrOlder: true },
    };
    const warnPlan = planTaxScenarios(spouseWarningReturn, [{ kind: "filing_status_compare" }]);
    const warnMfs = warnPlan.scenarios[0]?.mfsHouseholdComparison;
    expect(warnMfs?.spouseWarnings).toContain("OBBB_MFS_INELIGIBLE");
    expect(warnPlan.scenarios[0]?.warningsAdded).toContain("OBBB_MFS_INELIGIBLE");
  });

  it("P0: evaluates spouse dependent claim when spouse produces lower combined MFS netTaxCents than primary", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      w2s: [
        { id: "w1", owner: "primary", employer: "High Co", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "Mid Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
      ],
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
    const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
    const mfs = plan.scenarios[0]?.mfsHouseholdComparison;
    const split = buildMfsSplitInputs(TaxReturnInputSchema.parse(base));
    const primaryAssignNet = sumSafeCents([oracleNetTotals(split.primary).netTaxCents, oracleNetTotals(split.spouse).netTaxCents]);
    expect(mfs?.dependentsAssignedTo).toBe("spouse");
    expect(sumSafeCents([primaryAssignNet, -(mfs?.combinedMfsNetTaxCents ?? 0)])).toBe(440_000);
    expect(plan.scenarios[0]?.notes?.some((n) => n.includes("spouse"))).toBe(true);

    const tinBase: TaxReturnInputDraft = {
      ...base,
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
      ],
      federalDependentCredits: {
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "other_timely_tin",
        spouseTin: "work_ssn",
        specialSituations: false,
      },
    };
    const tinPlan = planTaxScenarios(tinBase, [{ kind: "filing_status_compare" }]);
    const tinMfs = tinPlan.scenarios[0]?.mfsHouseholdComparison;
    const tinSplit = buildMfsSplitInputs(TaxReturnInputSchema.parse(tinBase));
    const tinPrimaryAssignNet = sumSafeCents([oracleNetTotals(tinSplit.primary).netTaxCents, oracleNetTotals(tinSplit.spouse).netTaxCents]);
    expect(tinMfs?.dependentsAssignedTo).toBe("spouse");
    expect(sumSafeCents([tinPrimaryAssignNet, -(tinMfs?.combinedMfsNetTaxCents ?? 0)])).toBe(340_000);
  });

  it("P1: picks the spouse with smaller positive IRMAA headroom in joint-to-separate household cliffs", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 66,
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", owner: "primary", employer: "Primary Co", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "Spouse Co", box1WagesCents: 10_800_000, box2FedWithheldCents: 0 },
      ],
    };
    const plan = planTaxScenarios(base, [{ kind: "filing_status_compare" }]);
    const irmaa1 = plan.scenarios[0]?.cliffs.find((c) => c.id === "irmaa_tier1");
    expect(irmaa1?.active).toBe(false);
    expect(irmaa1?.thresholdCents).toBe(10_900_000);
    expect(irmaa1?.currentMetricCents).toBe(10_800_000);
    expect(irmaa1?.distanceCents).toBe(100_000);
    expect(irmaa1?.additionalIncomeToTriggerCents).toBe(100_001);
  });

  it("P1: blocks filing_status_compare on single, hoh, and QSS returns even when targetFilingStatus is explicit", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          { filingStatus: "single" as const, qualifyingSurvivingSpouse: false },
          { filingStatus: "hoh" as const, qualifyingSurvivingSpouse: false },
          { filingStatus: "mfj" as const, qualifyingSurvivingSpouse: true },
        ),
        fc.constantFrom("mfj", "mfs", undefined) as fc.Arbitrary<"mfj" | "mfs" | undefined>,
        fc.integer({ min: 4_000_000, max: 30_000_000 }),
        (statusCfg, targetFilingStatus, wagesCents) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: statusCfg.filingStatus,
            qualifyingSurvivingSpouse: statusCfg.qualifyingSurvivingSpouse,
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          };
          const plan = planTaxScenarios(base, [{ kind: "filing_status_compare", ...(targetFilingStatus ? { targetFilingStatus } : {}) }]);
          const sc = plan.scenarios[0];
          if (!sc) throw new Error("Missing scenario");
          expect(sc.filingStatus).toBe(statusCfg.filingStatus);
          expect(sc.federalTaxDeltaCents).toBe(0);
          expect(sc.stateTaxDeltaCents).toBe(0);
          expect(sc.totalTaxDeltaCents).toBe(0);
          expect(sc.netTaxDeltaCents).toBe(0);
          expect(sc.refundOrOwedDeltaCents).toBe(0);
          expect(sc.marginalEffectiveRateBps).toBeNull();
          expect(sc.mfsHouseholdComparison).toBeUndefined();
          expect(sc.notes?.some((n) => n.toLowerCase().includes("not applicable"))).toBe(true);
        },
      ),
      { numRuns: 18 },
    );
  });

  it("P1: removes phantom qbi_threshold, gates ltcg_* and IRMAA by return facts, and adds IRMAA Tiers 1-5 & ordinary bracket jumps", () => {
    const youngHighW2: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      primaryAge: 42,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
    };
    const defaultPlan = planTaxScenarios(youngHighW2, [{ kind: "roth_conversion", amountCents: 2_500_000 }]);
    const defaultIds = new Set<ScenarioCliffId>(defaultPlan.base.cliffs.map((c) => c.id));
    expect(defaultIds.has("qbi_threshold")).toBe(false);
    expect(defaultIds.has("ltcg_15_bracket")).toBe(false);
    expect(defaultIds.has("ltcg_20_bracket")).toBe(false);
    expect(defaultIds.has("irmaa_tier1")).toBe(false);
    expect(defaultIds.has("irmaa_tier2")).toBe(false);
    expect(defaultIds.has("irmaa_tier5")).toBe(false);
    expect(defaultIds.has("ordinary_32_bracket")).toBe(true);
    expect(defaultIds.has("ordinary_35_bracket")).toBe(true);

    const nextOrd = defaultPlan.base.cliffs.find((c) => c.id === "ordinary_35_bracket");
    const params2025 = taxParamsFor(2025, "single");
    const expected35Threshold = params2025.federal.ordinaryBrackets[4]?.upToCents;
    expect(nextOrd?.thresholdCents).toBe(expected35Threshold);
    expect(nextOrd?.active).toBe(false);
    if (!nextOrd) throw new Error("Missing ordinary_35_bracket cliff");
    assertCliffExactBoundary(youngHighW2, nextOrd);
    expect(defaultPlan.scenarios[0]?.cliffsTriggered).toContain("ordinary_35_bracket");

    const unknownAgeW2: TaxReturnInputDraft = { ...youngHighW2, primaryAge: undefined };
    const unknownAgeDefault = planTaxScenarios(unknownAgeW2, [{ kind: "custom_patch", patch: {} }]);
    expect(unknownAgeDefault.base.cliffs.some((c) => c.id.startsWith("irmaa_"))).toBe(false);
    const unknownAgeAll = planTaxScenarios(unknownAgeW2, [{ kind: "custom_patch", patch: {} }], { includeAllCliffs: true });
    const allIds = new Set(unknownAgeAll.base.cliffs.map((c) => c.id));
    for (const id of [
      "irmaa_tier1",
      "irmaa_tier2",
      "irmaa_tier3",
      "irmaa_tier4",
      "irmaa_tier5",
      "ltcg_15_bracket",
      "ltcg_20_bracket",
      "qbi_threshold",
      "ordinary_12_bracket",
      "ordinary_22_bracket",
      "ordinary_24_bracket",
      "ordinary_32_bracket",
      "ordinary_35_bracket",
      "ordinary_37_bracket",
    ] as const) {
      expect(allIds.has(id), id).toBe(true);
    }

    const age63Single: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      primaryAge: 63,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 13_000_000, box2FedWithheldCents: 0 }],
    };
    const irmaaPlan = planTaxScenarios(age63Single, [{ kind: "roth_conversion", amountCents: 40_000_000 }]);
    const irmaaById = new Map(irmaaPlan.base.cliffs.map((c) => [c.id, c]));
    expect(irmaaById.get("irmaa_tier1")?.thresholdCents).toBe(10_900_000);
    expect(irmaaById.get("irmaa_tier1")?.active).toBe(true);
    expect(irmaaById.get("irmaa_tier2")?.thresholdCents).toBe(13_700_000);
    expect(irmaaById.get("irmaa_tier2")?.active).toBe(false);
    expect(irmaaById.get("irmaa_tier3")?.thresholdCents).toBe(17_100_000);
    expect(irmaaById.get("irmaa_tier4")?.thresholdCents).toBe(20_500_000);
    expect(irmaaById.get("irmaa_tier5")?.thresholdCents).toBe(50_000_000);
    for (const tier of ["irmaa_tier2", "irmaa_tier3", "irmaa_tier4", "irmaa_tier5"] as const) {
      const cliff = irmaaById.get(tier);
      if (!cliff) throw new Error(`Missing ${tier}`);
      assertCliffExactBoundary(age63Single, cliff);
      expect(irmaaPlan.scenarios[0]?.cliffsTriggered).toContain(tier);
    }

    const mfsLivedTogether: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      roundingMode: "cents",
      primaryAge: 65,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    };
    const mfsIrmaaIds = new Map(
      planTaxScenarios(mfsLivedTogether, [{ kind: "custom_patch", patch: {} }]).base.cliffs.map((c) => [c.id, c]),
    );
    expect(mfsIrmaaIds.get("irmaa_tier1")?.thresholdCents).toBe(10_900_000);
    expect(mfsIrmaaIds.has("irmaa_tier2")).toBe(false);
    expect(mfsIrmaaIds.has("irmaa_tier3")).toBe(false);
    expect(mfsIrmaaIds.has("irmaa_tier4")).toBe(false);
    expect(mfsIrmaaIds.get("irmaa_tier5")?.thresholdCents).toBe(39_100_000);
  });

  it("P2: returns null marginalEffectiveRateBps for filing_status_compare and zero-AGI-delta custom_patch, notes MFJ HSA default, and avoids spurious TY2026 Schedule A warning", () => {
    const mfjBase: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          state: "NC",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 1_500_000,
          box16StateWagesCents: 12_000_000,
          box17StateWithheldCents: 500_000,
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "Spouse Co",
          state: "NC",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 900_000,
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 300_000,
        },
      ],
    };

    const plan = planTaxScenarios(mfjBase, [
      { id: "mfs", kind: "filing_status_compare" },
      { id: "zero-agi-patch", kind: "custom_patch", patch: { primaryBlind: true } },
      { id: "nonzero-agi-patch", kind: "custom_patch", patch: { additionalIncomeCents: 500_000 } },
      { id: "hsa-default", kind: "hsa_contribution", amountCents: 400_000 },
      { id: "hsa-explicit", kind: "hsa_contribution", amountCents: 400_000, coverage: "self" },
      { id: "ty2026-gift", kind: "charitable_gift", amountCents: 200_000 },
    ]);

    expect(plan.scenarios[0]?.marginalEffectiveRateBps).toBeNull();
    expect(plan.scenarios[1]?.agiDeltaCents).toBe(0);
    expect(plan.scenarios[1]?.marginalEffectiveRateBps).toBeNull();
    expect(plan.scenarios[2]?.marginalEffectiveRateBps).toBeTypeOf("number");
    expect(plan.scenarios[2]?.marginalEffectiveRateBps).toBeGreaterThan(0);

    expect(plan.scenarios[3]?.notes?.some((n) => n.includes('"family"') || n.toLowerCase().includes("family"))).toBe(true);
    expect(plan.scenarios[4]?.notes?.some((n) => n.toLowerCase().includes("family"))).not.toBe(true);

    const giftSc = plan.scenarios[5];
    expect(giftSc?.deductionUsed).toBe("standard");
    expect(giftSc?.federalTaxDeltaCents).toBeLessThan(0);
    expect(giftSc?.warningsAdded).not.toContain("SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");

    const largeGiftPlan = planTaxScenarios(mfjBase, [{ id: "ty2026-large-gift", kind: "charitable_gift", amountCents: 4_000_000 }]);
    expect(largeGiftPlan.scenarios[0]?.deductionUsed).toBe("itemized");
    expect(largeGiftPlan.scenarios[0]?.federalTaxDeltaCents).toBeLessThan(giftSc?.federalTaxDeltaCents ?? 0);
  });

  it("P1: measures ordinary bracket headroom on ordinary taxable income excluding preferential QDIV/LTCG, gates ltcg_* on QDIV/CG, and handles MFS lived-apart IRMAA", () => {
    const withQdiv: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      primaryAge: 45,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: 4_000_000, box1bQualifiedDividendsCents: 4_000_000 }],
    };
    const plan = planTaxScenarios(withQdiv, [{ kind: "roth_conversion", amountCents: 3_000_000 }]);
    const byId = new Map(plan.base.cliffs.map((c) => [c.id, c]));
    expect(byId.has("ltcg_15_bracket")).toBe(true);
    expect(byId.has("ltcg_20_bracket")).toBe(true);
    const ord24 = byId.get("ordinary_24_bracket");
    if (!ord24) throw new Error("Missing ordinary_24_bracket cliff");
    expect(ord24.active).toBe(false);
    expect(ord24.currentMetricCents).toBe(sumSafeCents([9_000_000, -taxParamsFor(2025, "single").federal.standardDeductionCents]));
    assertCliffExactBoundary(withQdiv, ord24);
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("ordinary_24_bracket");

    const mfsLivedApart: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfs",
      mfsLivedApartAllYear: true,
      state: "none",
      roundingMode: "cents",
      primaryAge: 65,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    };
    const apartById = new Map(planTaxScenarios(mfsLivedApart, [{ kind: "custom_patch", patch: {} }]).base.cliffs.map((c) => [c.id, c]));
    expect(apartById.get("irmaa_tier1")?.thresholdCents).toBe(10_900_000);
    expect(apartById.get("irmaa_tier2")?.thresholdCents).toBe(13_700_000);
    expect(apartById.get("irmaa_tier3")?.thresholdCents).toBe(17_100_000);
    expect(apartById.get("irmaa_tier4")?.thresholdCents).toBe(20_500_000);
    expect(apartById.get("irmaa_tier5")?.thresholdCents).toBe(50_000_000);
  });
});
