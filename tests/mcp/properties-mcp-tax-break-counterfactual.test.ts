import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { sumSafeCents } from "../../src/tax/core/index.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function discover(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const snapshot = JSON.stringify(input);
  const baseline = calculateReturn(input);
  const breaks = discoverEligibleTaxBreaks(input, baseline);
  expect(JSON.stringify(input)).toBe(snapshot);
  for (const item of breaks) {
    expect(item.maxPotentialBenefitCents).not.toBeNull();
    expect(Number.isInteger(item.maxPotentialBenefitCents)).toBe(true);
    expect(item.maxPotentialBenefitCents ?? 0).toBeGreaterThan(0);
  }
  return { input, baseline, breaks, map: new Map<string, EligibleTaxBreak>(breaks.map((b) => [b.id, b])) };
}

describe("Property: counterfactual tax-break simulation parity across all 12 benchmark profiles", () => {
  it("Profile 1: matches exact EITC phase-out ($388.93 vs static $4,328.00) in cents mode", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 32,
      roundingMode: "cents",
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true }] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(48_000), box2FedWithheldCents: d(3_000) }],
    };
    const { map } = discover(draft);
    expect(map.get("eitc")?.maxPotentialBenefitCents).toBe(38_893);
  });

  it("Profile 2: matches exact Traditional IRA MAGI phase-out ($308.00 vs static $1,540.00)", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 38,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Corp",
          box1WagesCents: d(87_000),
          box2FedWithheldCents: d(12_000),
          box13: { retirementPlan: true },
        },
      ],
    };
    const { map } = discover(draft);
    expect(map.get("traditional_ira")?.maxPotentialBenefitCents).toBe(d(308));
    expect(map.get("traditional_ira")?.inputField).toBe("iraDeduction.primary.traditionalContributionCents");
  });

  it("Profile 3: emits spouse inputField for spouse-only MFJ Traditional IRA eligibility", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 40,
      spouseAge: 39,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Corp",
          box1WagesCents: d(180_000),
          box2FedWithheldCents: d(25_000),
          box13: { retirementPlan: true },
        },
      ],
    };
    const { map } = discover(draft);
    const ira = map.get("traditional_ira");
    expect(ira?.inputField).toBe("iraDeduction.spouse.traditionalContributionCents");
    expect(ira?.maxPotentialBenefitCents).toBe(d(1_540));
  });

  it("Profile 4: suppresses Form 2441 child_dependent_care_credit for single-earner MFJ returns", () => {
    const singleEarner: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 35,
      spouseAge: 34,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(100_000), box2FedWithheldCents: d(10_000) }],
    };
    expect(discover(singleEarner).map.has("child_dependent_care_credit")).toBe(false);

    const dualEarner: TaxReturnInputDraft = {
      ...singleEarner,
      w2s: [
        ...(singleEarner.w2s ?? []),
        { id: "w2", owner: "spouse", employer: "Co2", box1WagesCents: d(40_000), box2FedWithheldCents: d(4_000) },
      ],
    };
    const { map } = discover(dualEarner);
    expect(map.get("child_dependent_care_credit")?.maxPotentialBenefitCents).toBe(d(600));
  });

  it("Profile 5: suppresses Saver's Credit when Form 5695 already zeroes out federal tax liability", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 34,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(30_000), box2FedWithheldCents: d(2_000) }],
      form5695: { solarElectricCostCents: d(20_000) },
    };
    expect(discover(draft).map.has("savers_credit")).toBe(false);
  });

  it("Profile 6: enforces nonrefundable state tax-liability floors for CA, WI, and IL zero-tax filers", () => {
    for (const [state, breakId] of [
      ["CA", "ca_renters_credit"],
      ["WI", "wi_school_property_tax_credit"],
      ["WI", "wi_renters_school_property_tax_credit"],
      ["IL", "il_property_tax_credit"],
      ["IL", "il_educator_expense_credit"],
    ] as const) {
      const zeroTaxDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state,
        primaryAge: 35,
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", state, box1WagesCents: d(2_000), box2FedWithheldCents: 0 }],
      };
      expect(discover(zeroTaxDraft).map.has(breakId), `${state}:${breakId}`).toBe(false);
    }
  });

  it("Profile 7 & 8: computes exact LTCG preferential rate and AMT marginal rate savings", () => {
    const ltcgDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(15_000), box2FedWithheldCents: 0 }],
      capitalLots: [
        {
          id: "lt1",
          owner: "primary",
          source: "1099-b",
          broker: "Broker",
          description: "Index ETF",
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          quantity: 100,
          proceedsCents: d(100_000),
          costBasisCents: d(20_000),
          term: "long",
        },
      ],
    };
    expect(discover(ltcgDraft).map.get("traditional_ira")?.maxPotentialBenefitCents).toBe(d(1_050));

    const amtDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 42,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Tech",
          box1WagesCents: d(250_000),
          box2FedWithheldCents: d(50_000),
          box13: { retirementPlan: true },
        },
      ],
      isoExercises: [
        {
          id: "iso1",
          corporation: "Tech Corp",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 160_000_000,
          sharesTransferred: 1_000,
          bargainElementCents: d(150_000),
        },
      ],
    };
    const amtResult = calculateReturn(amtDraft);
    expect(amtResult.federal.amtCents).toBeGreaterThan(0);
    expect(discover(amtDraft).map.get("hsa_contribution")?.maxPotentialBenefitCents).toBe(120_400);
  });

  it("Profile 9: returns positive non-null simulated deltas for all 6 previously-null state breaks", () => {
    const cases: readonly [TaxReturnInputDraft["state"], string, number][] = [
      ["NJ", "nj_property_tax_benefit", 86_300],
      ["MN", "mn_charitable_subtraction", 14_900],
      ["IL", "il_property_tax_credit", 50_000],
      ["NY", "ny_star_credit", 50_000],
      ["GA", "ga_path2college_529", 20_700],
      ["SC", "sc_529_deduction", 24_000],
    ];
    for (const [state, breakId, expected] of cases) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state,
        primaryAge: 40,
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", state, box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
      };
      const { map } = discover(draft);
      const found = map.get(breakId);
      if (!found) throw new Error(`Expected break ${state}:${breakId} to be discovered`);
      expect(found.maxPotentialBenefitCents).toBe(expected);
    }
  });

  it("Profile 10: suppresses HSA for age-72 SSA-1099 Medicare enrollees and retains HSA when a joint spouse is eligible", () => {
    const single72: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 72,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(60_000), box2FedWithheldCents: d(6_000) }],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000), box6FederalTaxWithheldCents: 0 }],
    };
    expect(discover(single72).map.has("hsa_contribution")).toBe(false);

    const mfjMixed: TaxReturnInputDraft = { ...single72, filingStatus: "mfj", spouseAge: 62 };
    expect(discover(mfjMixed).map.has("hsa_contribution")).toBe(true);

    const mfjBothMedicare: TaxReturnInputDraft = {
      ...mfjMixed,
      spouseAge: 68,
      ssa1099s: [
        { recipient: "primary", box5NetBenefitsCents: d(24_000), box6FederalTaxWithheldCents: 0 },
        { recipient: "spouse", box5NetBenefitsCents: d(18_000), box6FederalTaxWithheldCents: 0 },
      ],
    };
    expect(discover(mfjBothMedicare).map.has("hsa_contribution")).toBe(false);
  });

  it("Profile 11: keeps taxharness_check_gaps opportunities consistent with eligibleTaxBreaks at $500,000 AGI", () => {
    const highIncomeSingle: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      primaryAge: 45,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "BigCo",
          state: "CA",
          box1WagesCents: d(500_000),
          box2FedWithheldCents: d(120_000),
          box13: { retirementPlan: true },
        },
      ],
    };
    const res = dispatchReasoningTool("taxharness_check_gaps", { input: highIncomeSingle });
    expect(res.isError).not.toBe(true);
    const payload = JSON.parse(res.content[0]?.text ?? "{}") as {
      opportunities: Array<{ id: string; status: string }>;
      eligibleTaxBreaks: EligibleTaxBreak[];
    };
    const breakIds = new Set(payload.eligibleTaxBreaks.map((b) => b.id));
    expect(payload.opportunities.some((o) => o.id === "obbb" && o.status === "available")).toBe(false);
    expect([...breakIds].some((id) => id.startsWith("obbb_"))).toBe(false);
    expect(breakIds.has("traditional_ira")).toBe(false);
    expect(breakIds.has("hsa_contribution")).toBe(true);

    const highIncomeMedicare: TaxReturnInputDraft = {
      ...highIncomeSingle,
      primaryAge: 72,
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(30_000), box6FederalTaxWithheldCents: 0 }],
    };
    const medRes = dispatchReasoningTool("taxharness_check_gaps", { input: highIncomeMedicare });
    const medPayload = JSON.parse(medRes.content[0]?.text ?? "{}") as {
      opportunities: Array<{ id: string; status: string }>;
      eligibleTaxBreaks: EligibleTaxBreak[];
    };
    expect(medPayload.opportunities.some((o) => o.id === "hsa_ira" && o.status === "available")).toBe(false);
    expect(medPayload.opportunities.some((o) => o.id === "obbb" && o.status === "available")).toBe(false);
    expect(medPayload.eligibleTaxBreaks.some((b) => b.id === "hsa_contribution" || b.id === "traditional_ira")).toBe(false);
  });

  it("Profile 12: preserves caller input and baseline immutability and produces deterministic positive estimates", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      primaryAge: 35,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "CA", box1WagesCents: d(45_000), box2FedWithheldCents: d(5_000) }],
    };
    const input = TaxReturnInputSchema.parse(draft);
    const baseline = calculateReturn(input);
    const inputBefore = JSON.stringify(input);
    const baselineBefore = JSON.stringify(baseline);
    const first = discoverEligibleTaxBreaks(input, baseline);
    const second = discoverEligibleTaxBreaks(input, baseline);
    expect(JSON.stringify(input)).toBe(inputBefore);
    expect(JSON.stringify(baseline)).toBe(baselineBefore);
    expect(first.length).toBeGreaterThan(0);
    expect(first).toEqual(second);
    for (const item of first) {
      expect(typeof item.maxPotentialBenefitCents).toBe("number");
      expect(item.maxPotentialBenefitCents).toBeGreaterThan(0);
    }
  });

  it("splits family HSA probe evenly when both joint spouses are eligible and 55 or older", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 57,
      spouseAge: 59,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(120_000), box2FedWithheldCents: d(15_000) }],
    };
    const { map } = discover(draft);
    const fullHsaInput: TaxReturnInputDraft = {
      ...draft,
      hsa: {
        coverage: "family",
        directContributionsCents: d(5_275),
        age55OrOlder: true,
        eligibleMonths: 12,
        spouseCoverage: "family",
        spouseDirectContributionsCents: d(5_275),
        spouseAge55OrOlder: true,
        spouseEligibleMonths: 12,
      },
    };
    const fullHsaResult = calculateReturn(fullHsaInput);
    expect(fullHsaResult.federal.hsa?.deductionCents).toBe(d(10_550));
    expect(map.get("hsa_contribution")?.maxPotentialBenefitCents).toBe(126_600);
  });

  it("keeps EITC prompt for MFS with a qualifying child when mfsLivedApartAllYear is unset and suppresses when false", () => {
    const baseMfs: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      state: "TX",
      primaryAge: 32,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true }] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(30_000), box2FedWithheldCents: d(2_000) }],
    };
    const unknownSeparation = discover(baseMfs).map.get("eitc");
    if (!unknownSeparation) throw new Error("Expected EITC break for MFS with qualifying child and unset mfsLivedApartAllYear");
    expect(unknownSeparation.maxPotentialBenefitCents).toBe(326_100);

    const notSeparated: TaxReturnInputDraft = { ...baseMfs, mfsLivedApartAllYear: false };
    expect(discover(notSeparated).map.has("eitc")).toBe(false);
  });

  it("surfaces 2025 Oregon kicker with null maxPotentialBenefitCents when 2024 liability is missing", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      primaryAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "OR", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
    };
    const input = TaxReturnInputSchema.parse(draft);
    const breaks = discoverEligibleTaxBreaks(input, calculateReturn(input));
    const kicker = breaks.find((b) => b.id === "or_kicker_credit");
    if (!kicker) throw new Error("Expected or_kicker_credit to be surfaced for 2025 OR filer with missing 2024 liability");
    expect(kicker.scope).toBe("OR");
    expect(kicker.inputField).toBe("or2024TaxLiabilityCents");
    expect(kicker.maxPotentialBenefitCents).toBeNull();
  });
});

function directStateDeltaCents(baseline: TaxCalculationResult, probed: TaxCalculationResult, code: StateCode): number {
  const findNet = (result: TaxCalculationResult): number => {
    const entries = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [result.state];
    const match = entries.find((entry) => entry.code === code && entry.status === "calculated");
    if (!match) throw new Error(`Expected calculated state ${code}`);
    return sumSafeCents([match.refundCents, -match.amountOwedCents]);
  };
  return Math.max(0, sumSafeCents([findNet(probed), -findNet(baseline)]));
}

function itemizerDraft(
  state: StateCode,
  roundingMode: "cents" | "wholeDollar",
  wages: number,
  mortgage: number,
  fedWithheld: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    primaryAge: 40,
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Co",
        state,
        box1WagesCents: d(wages),
        box2FedWithheldCents: d(fedWithheld),
        box17StateWithheldCents: d(5_000),
      },
    ],
    scheduleA: { mortgageInterestCents: d(mortgage) },
  };
}

describe("Property: state-scoped probe deltas isolate target state balance changes", () => {
  it("reports NJ-only property tax benefit for itemizers and ranks it below higher-value federal breaks", () => {
    const reproDraft = itemizerDraft("NJ", "cents", 140_000, 20_000, 20_000);
    const { input, baseline, breaks, map } = discover(reproDraft);
    const probed = calculateReturn({ ...input, scheduleA: { ...input.scheduleA, realEstateTaxesCents: d(15_000) } });
    const njBreak = map.get("nj_property_tax_benefit");
    const overtimeBreak = map.get("obbb_overtime");
    expect(njBreak?.maxPotentialBenefitCents).toBe(95_550);
    expect(njBreak?.maxPotentialBenefitCents).toBe(directStateDeltaCents(baseline, probed, "NJ"));
    expect(overtimeBreak?.maxPotentialBenefitCents).toBe(300_000);
    expect(breaks.findIndex((b) => b.id === "obbb_overtime")).toBeLessThan(breaks.findIndex((b) => b.id === "nj_property_tax_benefit"));

    fc.assert(
      fc.property(fc.integer({ min: 110_000, max: 180_000 }), fc.integer({ min: 18_000, max: 30_000 }), (wages, mortgage) => {
        const run = discover(itemizerDraft("NJ", "cents", wages, mortgage, 20_000));
        const direct = calculateReturn({ ...run.input, scheduleA: { ...run.input.scheduleA, realEstateTaxesCents: d(15_000) } });
        expect(run.map.get("nj_property_tax_benefit")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(run.baseline, direct, "NJ"));
      }),
      { numRuns: 10 },
    );
  });

  it("caps WI school property tax credit to the WI-only delta for federal itemizers", () => {
    const reproDraft = itemizerDraft("WI", "wholeDollar", 120_000, 20_000, 18_000);
    const { input, baseline, map } = discover(reproDraft);
    const probed = calculateReturn({ ...input, scheduleA: { ...input.scheduleA, realEstateTaxesCents: d(2_500) } });
    expect(map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(30_000);
    expect(map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(baseline, probed, "WI"));

    fc.assert(
      fc.property(fc.integer({ min: 90_000, max: 200_000 }), fc.integer({ min: 18_000, max: 35_000 }), (wages, mortgage) => {
        const run = discover(itemizerDraft("WI", "wholeDollar", wages, mortgage, 18_000));
        const direct = calculateReturn({ ...run.input, scheduleA: { ...run.input.scheduleA, realEstateTaxesCents: d(2_500) } });
        const reported = run.map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents ?? 0;
        expect(reported).toBe(directStateDeltaCents(run.baseline, direct, "WI"));
        expect(reported).toBeLessThanOrEqual(30_000);
      }),
      { numRuns: 10 },
    );
  });

  it("separates 2026 MN charitable subtraction from federal OBBB non-itemizer charitable benefit", () => {
    const reproDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      primaryAge: 40,
      spouseAge: 39,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "MN", box1WagesCents: d(150_000), box2FedWithheldCents: d(18_000) }],
    };
    const { input, baseline, map } = discover(reproDraft);
    const probed = calculateReturn({ ...input, obbbDeductions: { nonItemizerCharitableCashCents: d(5_000) } });
    expect(map.get("mn_charitable_subtraction")?.maxPotentialBenefitCents).toBe(10_200);
    expect(map.get("mn_charitable_subtraction")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(baseline, probed, "MN"));
    expect(map.get("obbb_non_itemizer_charitable")?.maxPotentialBenefitCents).toBe(44_000);

    fc.assert(
      fc.property(fc.integer({ min: 80_000, max: 220_000 }), (wages) => {
        const draft: TaxReturnInputDraft = {
          ...reproDraft,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "MN", box1WagesCents: d(wages), box2FedWithheldCents: d(18_000) }],
        };
        const run = discover(draft);
        const direct = calculateReturn({ ...run.input, obbbDeductions: { nonItemizerCharitableCashCents: d(5_000) } });
        expect(run.map.get("mn_charitable_subtraction")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(run.baseline, direct, "MN"));
      }),
      { numRuns: 10 },
    );
  });

  it("prevents cross-state spillover between part-year NJ and WI property tax probes", () => {
    const reproDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      partYearStates: [
        { state: "NJ", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "WI", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      primaryAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", owner: "primary", employer: "CoNJ", state: "NJ", box1WagesCents: d(50_000), box2FedWithheldCents: d(6_000) },
        { id: "w2", owner: "primary", employer: "CoWI", state: "WI", box1WagesCents: d(50_000), box2FedWithheldCents: d(6_000) },
      ],
    };
    const { input, baseline, map } = discover(reproDraft);
    const probedNj = calculateReturn({ ...input, scheduleA: { ...input.scheduleA, realEstateTaxesCents: d(15_000) } });
    const probedWi = calculateReturn({ ...input, scheduleA: { ...input.scheduleA, realEstateTaxesCents: d(2_500) } });
    expect(map.get("nj_property_tax_benefit")?.maxPotentialBenefitCents).toBe(41_500);
    expect(map.get("nj_property_tax_benefit")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(baseline, probedNj, "NJ"));
    expect(map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(15_000);
    expect(map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(baseline, probedWi, "WI"));

    fc.assert(
      fc.property(fc.integer({ min: 35_000, max: 80_000 }), fc.integer({ min: 35_000, max: 80_000 }), (njWages, wiWages) => {
        const draft: TaxReturnInputDraft = {
          ...reproDraft,
          w2s: [
            { id: "w1", owner: "primary", employer: "CoNJ", state: "NJ", box1WagesCents: d(njWages), box2FedWithheldCents: d(6_000) },
            { id: "w2", owner: "primary", employer: "CoWI", state: "WI", box1WagesCents: d(wiWages), box2FedWithheldCents: d(6_000) },
          ],
        };
        const run = discover(draft);
        const directNj = calculateReturn({ ...run.input, scheduleA: { ...run.input.scheduleA, realEstateTaxesCents: d(15_000) } });
        const directWi = calculateReturn({ ...run.input, scheduleA: { ...run.input.scheduleA, realEstateTaxesCents: d(2_500) } });
        expect(run.map.get("nj_property_tax_benefit")?.maxPotentialBenefitCents).toBe(directStateDeltaCents(run.baseline, directNj, "NJ"));
        expect(run.map.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(
          directStateDeltaCents(run.baseline, directWi, "WI"),
        );
      }),
      { numRuns: 10 },
    );
  });
});
