import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { nonJointFilingStatus, taxParamsFor } from "../../src/tax/core/params.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { form1040BalanceLines } from "../../src/tax/form-1040-balance.js";
import {
  applyScenarioToInput,
  planTaxScenarios,
  type ScenarioCliffEvaluation,
  type ScenarioCliffId,
  type ScenarioSpec,
} from "../../src/tax/scenario-plan.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";

const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const STATES = ["none", "NC", "CA", "NY"] as const;
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function oracleTotals(input: TaxReturnInputDraft) {
  const res = calculateReturnWithState(input, resolveSyncStateModule);
  const stateRows = res.stateReturns ?? (res.state.status !== "federal_only" ? [res.state] : []);
  const federalTaxCents = res.federal.totalTaxCents;
  const stateTaxCents = sumSafeCents(stateRows.map((s) => s.totalTaxCents));
  const totalTaxCents = sumSafeCents([federalTaxCents, stateTaxCents]);
  const balance = form1040BalanceLines(res.federal);
  const federalRefund = sumSafeCents([balance.refundCents, -balance.owedCents]);
  const stateRefund = sumSafeCents(stateRows.map((s) => sumSafeCents([s.refundCents, -s.amountOwedCents])));
  const refundOrOwedCents = sumSafeCents([federalRefund, stateRefund]);
  return { res, federalTaxCents, stateTaxCents, totalTaxCents, refundOrOwedCents };
}

function oracleRateBps(taxDeltaCents: number, denomCents: number): number {
  if (taxDeltaCents === 0 || denomCents === 0) return 0;
  const neg = taxDeltaCents < 0 !== denomCents < 0;
  const num = BigInt(Math.abs(taxDeltaCents)) * 10_000n;
  const den = BigInt(Math.abs(denomCents));
  const val = Number((2n * num + den) / (2n * den));
  return neg ? -val : val;
}

function makeBaseReturn(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  state: (typeof STATES)[number],
  roundingMode: RoundingMode,
  wagesCents: number,
  spouseWagesCents = 0,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-primary",
        owner: "primary",
        employer: "Primary Co",
        state: state === "none" ? "" : state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.floor(wagesCents / 5),
        box16StateWagesCents: state === "none" ? 0 : wagesCents,
        box17StateWithheldCents: state === "none" ? 0 : Math.floor(wagesCents / 20),
      },
      ...(spouseWagesCents > 0
        ? [
            {
              id: "w2-spouse",
              owner: "spouse" as const,
              employer: "Spouse Co",
              state: state === "none" ? "" : state,
              box1WagesCents: spouseWagesCents,
              box2FedWithheldCents: Math.floor(spouseWagesCents / 5),
              box16StateWagesCents: state === "none" ? 0 : spouseWagesCents,
              box17StateWithheldCents: state === "none" ? 0 : Math.floor(spouseWagesCents / 20),
            },
          ]
        : []),
    ],
  };
}

function cliffExceeded(cliff: ScenarioCliffEvaluation, input: TaxReturnInput): boolean {
  const res = calculateReturnWithState(input, () => undefined);
  const f = res.federal;
  switch (cliff.id) {
    case "ltcg_15_bracket":
    case "ltcg_20_bracket":
      return f.taxableIncomeCents > cliff.thresholdCents;
    case "niit_threshold":
      return f.niitMagiCents > cliff.thresholdCents;
    case "irmaa_tier1":
      return sumSafeCents([f.agiCents, f.taxExemptInterestCents]) > cliff.thresholdCents;
    case "salt_phaseout":
      return f.agiCents > cliff.thresholdCents;
    case "ctc_phaseout":
      return (f.dependentCredits.schedule8812?.lines[3] ?? f.agiCents) > cliff.thresholdCents;
    case "qbi_threshold":
      return sumSafeCents([f.taxableIncomeCents, f.qbiDeductionCents]) > cliff.thresholdCents;
    case "eitc_phaseout":
      return (f.earnedIncomeCredit?.phaseoutBaseCents ?? f.agiCents) > cliff.thresholdCents;
    case "eitc_complete_phaseout":
      return (f.earnedIncomeCredit?.phaseoutBaseCents ?? f.agiCents) >= cliff.thresholdCents;
    case "eitc_investment_cliff":
      return f.earnedIncomeCredit?.disqualifiedReason === "investment_income_limit";
    case "obbb_senior_phaseout":
    case "obbb_tips_phaseout":
    case "obbb_overtime_phaseout":
    case "obbb_auto_loan_phaseout":
      return (f.obbbDeductions?.magiCents ?? f.agiCents) > cliff.thresholdCents;
    case "amt_exemption_phaseout": {
      const amti =
        f.form6251?.amtiCents ??
        sumSafeCents([f.taxableIncomeCents, f.deductionUsed === "standard" ? f.deductionCents : (f.scheduleA?.saltCappedCents ?? 0)]);
      return amti > cliff.thresholdCents;
    }
  }
}

function addProbeDelta(input: TaxReturnInput, cliff: ScenarioCliffEvaluation, deltaCents: number): TaxReturnInput {
  if (deltaCents <= 0) return input;
  if (cliff.probeKind === "investment_income") {
    return {
      ...input,
      form1099Ints: [
        ...input.form1099Ints,
        {
          id: "oracle-probe-int",
          payer: "Oracle Bank",
          box1InterestCents: deltaCents,
          box3UsTreasuryInterestCents: 0,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ],
    };
  }
  return { ...input, additionalIncomeCents: sumSafeCents([input.additionalIncomeCents, deltaCents]) };
}

function assertCliffBinarySearchAccuracy(input: TaxReturnInput, cliff: ScenarioCliffEvaluation): void {
  if (cliff.active) {
    expect(cliff.additionalIncomeToTriggerCents).toBe(0);
    expect(cliffExceeded(cliff, input)).toBe(true);
    return;
  }
  expect(cliffExceeded(cliff, input)).toBe(false);
  if (cliff.additionalIncomeToTriggerCents === null) return;
  const delta = cliff.additionalIncomeToTriggerCents;
  expect(delta).toBeGreaterThan(0);
  const step = input.roundingMode === "wholeDollar" ? 100 : 1;
  expect(step).toBeLessThanOrEqual(100);
  const below = Math.max(0, sumSafeCents([delta, -step]));
  expect(cliffExceeded(cliff, addProbeDelta(input, cliff, below))).toBe(false);
  expect(cliffExceeded(cliff, addProbeDelta(input, cliff, delta))).toBe(true);
}

describe("deterministic scenario planner properties", () => {
  it("satisfies exact zero-delta identity for every no-op scenario kind across years, statuses, states, and rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...STATUSES),
        fc.constantFrom(...STATES),
        fc.constantFrom(...ROUNDING_MODES),
        fc.integer({ min: 2_500_000, max: 35_000_000 }),
        (taxYear, status, state, roundingMode, wagesCents) => {
          const base = makeBaseReturn(taxYear, status, state, roundingMode, wagesCents);
          const noOpScenarios: ScenarioSpec[] = [
            { kind: "roth_conversion", amountCents: 0 },
            { kind: "capital_gain_harvest", amountCents: 0, term: "long" },
            { kind: "capital_gain_harvest", amountCents: 0, term: "short" },
            { kind: "traditional_401k_or_ira", amountCents: 0, accountType: "401k" },
            { kind: "traditional_401k_or_ira", amountCents: 0, accountType: "ira" },
            { kind: "hsa_contribution", amountCents: 0 },
            { kind: "charitable_gift", amountCents: 0 },
            { kind: "custom_patch", patch: {} },
            ...(status === "mfj" || status === "mfs" ? [{ kind: "filing_status_compare" as const, targetFilingStatus: status }] : []),
          ];
          const plan = planTaxScenarios(base, noOpScenarios);
          for (const sc of plan.scenarios) {
            expect(sc.federalTaxDeltaCents).toBe(0);
            expect(sc.stateTaxDeltaCents).toBe(0);
            expect(sc.totalTaxDeltaCents).toBe(0);
            expect(sc.agiDeltaCents).toBe(0);
            expect(sc.taxableIncomeDeltaCents).toBe(0);
            expect(sc.refundOrOwedDeltaCents).toBe(0);
            expect(sc.marginalEffectiveRateBps).toBe(0);
            expect(sc.cliffsTriggered).toEqual([]);
            expect(sc.cliffsResolved).toEqual([]);
            expect(sc.warningsAdded).toEqual([]);
            expect(sc.warningsResolved).toEqual([]);
            expect(sc.totalTaxCents).toBe(plan.base.totalTaxCents);
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("reconciles every scenario totalTaxCents, deltas, and marginal bps to a fresh calculateReturnWithState oracle to the exact cent", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025, 2026) as fc.Arbitrary<TaxYear>,
        fc.constantFrom("single", "mfj", "hoh") as fc.Arbitrary<FilingStatus>,
        fc.constantFrom(...STATES),
        fc.constantFrom(...ROUNDING_MODES),
        fc.integer({ min: 4_000_000, max: 30_000_000 }),
        fc.integer({ min: 100_000, max: 5_000_000 }),
        fc.integer({ min: 50_000, max: 1_500_000 }),
        fc.integer({ min: 50_000, max: 400_000 }),
        fc.integer({ min: 100_000, max: 2_500_000 }),
        (taxYear, status, state, roundingMode, wagesCents, rothCents, deferralCents, hsaCents, charityCents) => {
          const spouseWagesCents = status === "mfj" ? 4_500_000 : 0;
          const base = makeBaseReturn(taxYear, status, state, roundingMode, wagesCents, spouseWagesCents);
          const parsedBase = TaxReturnInputSchema.parse(base);
          const scenarios: ScenarioSpec[] = [
            { id: "roth", kind: "roth_conversion", amountCents: rothCents },
            { id: "ltcg", kind: "capital_gain_harvest", amountCents: rothCents, term: "long" },
            { id: "stcg", kind: "capital_gain_harvest", amountCents: Math.floor(rothCents / 2), term: "short" },
            { id: "k401", kind: "traditional_401k_or_ira", amountCents: deferralCents, accountType: "401k" },
            { id: "ira", kind: "traditional_401k_or_ira", amountCents: Math.min(deferralCents, 600_000), accountType: "ira" },
            { id: "hsa", kind: "hsa_contribution", amountCents: hsaCents },
            { id: "charity", kind: "charitable_gift", amountCents: charityCents },
            { id: "patch", kind: "custom_patch", patch: { additionalIncomeCents: 250_000 } },
            ...(status === "mfj" ? [{ id: "mfs", kind: "filing_status_compare" as const }] : []),
          ];

          const plan = planTaxScenarios(base, scenarios);
          const baseOracle = oracleTotals(parsedBase);
          expect(plan.base.federalTaxCents).toBe(baseOracle.federalTaxCents);
          expect(plan.base.stateTaxCents).toBe(baseOracle.stateTaxCents);
          expect(plan.base.totalTaxCents).toBe(baseOracle.totalTaxCents);
          expect(plan.base.refundOrOwedCents).toBe(baseOracle.refundOrOwedCents);

          scenarios.forEach((spec, index) => {
            const sc = plan.scenarios[index];
            if (!sc) throw new Error("Missing scenario outcome");
            const applied = applyScenarioToInput(parsedBase, spec, index);
            const expected = oracleTotals(applied.input);
            expect(sc.federalTaxCents).toBe(expected.federalTaxCents);
            expect(sc.stateTaxCents).toBe(expected.stateTaxCents);
            expect(sc.totalTaxCents).toBe(expected.totalTaxCents);
            expect(sc.agiCents).toBe(expected.res.federal.agiCents);
            expect(sc.taxableIncomeCents).toBe(expected.res.federal.taxableIncomeCents);
            expect(sc.refundOrOwedCents).toBe(expected.refundOrOwedCents);

            const expectedFedDelta = sumSafeCents([expected.federalTaxCents, -baseOracle.federalTaxCents]);
            const expectedStateDelta = sumSafeCents([expected.stateTaxCents, -baseOracle.stateTaxCents]);
            const expectedTotalDelta = sumSafeCents([expected.totalTaxCents, -baseOracle.totalTaxCents]);
            expect(sc.federalTaxDeltaCents).toBe(expectedFedDelta);
            expect(sc.stateTaxDeltaCents).toBe(expectedStateDelta);
            expect(sc.totalTaxDeltaCents).toBe(expectedTotalDelta);

            const agiDelta = sumSafeCents([expected.res.federal.agiCents, -baseOracle.res.federal.agiCents]);
            const taxableDelta = sumSafeCents([expected.res.federal.taxableIncomeCents, -baseOracle.res.federal.taxableIncomeCents]);
            const denom =
              applied.actionIncomeDeltaCents !== null && applied.actionIncomeDeltaCents !== 0
                ? applied.actionIncomeDeltaCents
                : agiDelta !== 0
                  ? agiDelta
                  : taxableDelta;
            expect(sc.marginalEffectiveRateBps).toBe(oracleRateBps(expectedTotalDelta, denom));
          });
        },
      ),
      { numRuns: 18 },
    );
  });

  it("binary-searches cliff thresholds within $1 (<= 100 cents) across linear, deduction-buffered, and nonlinear Social Security cases", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025, 2026) as fc.Arbitrary<TaxYear>,
        fc.constantFrom("single", "mfj") as fc.Arbitrary<FilingStatus>,
        fc.constantFrom(...ROUNDING_MODES),
        fc.integer({ min: 800_000, max: 18_000_000 }),
        (taxYear, status, roundingMode, wagesCents) => {
          const base = makeBaseReturn(taxYear, status, "none", roundingMode, wagesCents);
          const parsedBase = TaxReturnInputSchema.parse(base);
          const plan = planTaxScenarios(base, [{ kind: "roth_conversion", amountCents: 1_500_000 }], { includeAllCliffs: true });
          for (const cliff of plan.base.cliffs) {
            assertCliffBinarySearchAccuracy(parsedBase, cliff);
          }
          const scenarioInput = applyScenarioToInput(parsedBase, { kind: "roth_conversion", amountCents: 1_500_000 }, 0).input;
          for (const cliff of plan.scenarios[0]?.cliffs ?? []) {
            assertCliffBinarySearchAccuracy(scenarioInput, cliff);
          }
        },
      ),
      { numRuns: 14 },
    );

    const ssTorpedoInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Part Time Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 3_600_000, box6FederalTaxWithheldCents: 0 }],
      federalDependentCredits: { dependents: [] },
    });
    const ssPlan = planTaxScenarios(ssTorpedoInput, [{ kind: "roth_conversion", amountCents: 1_000_000 }]);
    const seniorCliff = ssPlan.base.cliffs.find((c) => c.id === "obbb_senior_phaseout");
    const ltcgCliff = ssPlan.base.cliffs.find((c) => c.id === "ltcg_15_bracket");
    expect(seniorCliff?.id).toBe("obbb_senior_phaseout");
    expect(ltcgCliff?.id).toBe("ltcg_15_bracket");
    if (!seniorCliff || !ltcgCliff) throw new Error("Expected senior and LTCG cliffs");
    assertCliffBinarySearchAccuracy(ssTorpedoInput, seniorCliff);
    assertCliffBinarySearchAccuracy(ssTorpedoInput, ltcgCliff);
    expect(seniorCliff.additionalIncomeToTriggerCents ?? 0).toBeLessThan(seniorCliff.distanceCents);
  });

  it("detects NIIT, IRMAA, SALT OBBB, CTC, QBI, LTCG, EITC, and all OBBB phaseout triggers and resolutions", () => {
    const rich2025: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          state: "CA",
          box1WagesCents: 18_000_000,
          box2FedWithheldCents: 3_500_000,
          box16StateWagesCents: 18_000_000,
          box17StateWithheldCents: 1_500_000,
        },
      ],
      form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: 300_000, box1bQualifiedDividendsCents: 300_000 }],
      scheduleCNetProfitCents: 1_000_000,
      scheduleA: { stateAndLocalTaxesCents: 3_000_000, realEstateTaxesCents: 1_000_000 },
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        specialSituations: false,
      },
      obbbDeductions: {
        qualifiedTipsCents: 400_000,
        qualifiedOvertimeCents: 400_000,
        qualifiedAutoLoanInterestCents: 200_000,
        primaryAge65OrOlder: true,
      },
    };
    const plan = planTaxScenarios(rich2025, [
      { id: "push-niit-ctc", kind: "roth_conversion", amountCents: 1_000_000 },
      { id: "push-salt-ltcg20", kind: "roth_conversion", amountCents: 38_000_000 },
      { id: "drop-below-qbi", kind: "traditional_401k_or_ira", amountCents: 2_000_000, accountType: "401k" },
    ]);

    const baseCliffIds = new Set<ScenarioCliffId>(plan.base.cliffs.map((c) => c.id));
    for (const expectedId of [
      "ltcg_15_bracket",
      "ltcg_20_bracket",
      "niit_threshold",
      "irmaa_tier1",
      "salt_phaseout",
      "ctc_phaseout",
      "qbi_threshold",
      "obbb_senior_phaseout",
      "obbb_tips_phaseout",
      "obbb_overtime_phaseout",
      "obbb_auto_loan_phaseout",
    ] as const) {
      expect(baseCliffIds.has(expectedId), expectedId).toBe(true);
    }

    const pushNiit = plan.scenarios[0];
    const pushSalt = plan.scenarios[1];
    const drop401k = plan.scenarios[2];
    expect(pushNiit?.cliffsTriggered).toContain("niit_threshold");
    expect(pushNiit?.cliffsTriggered).toContain("ctc_phaseout");
    expect(pushSalt?.cliffsTriggered).toContain("salt_phaseout");
    expect(pushSalt?.cliffsTriggered).toContain("ltcg_20_bracket");
    expect(drop401k?.totalTaxDeltaCents).toBeLessThan(0);
    expect(drop401k?.marginalEffectiveRateBps).toBeGreaterThan(0);

    const parsedRich = TaxReturnInputSchema.parse(rich2025);
    const k401Input = applyScenarioToInput(
      parsedRich,
      { kind: "traditional_401k_or_ira", amountCents: 2_000_000, accountType: "401k" },
      2,
    ).input;
    expect(k401Input.w2s[0]?.box1WagesCents).toBe(16_000_000);
    expect(k401Input.w2s[0]?.box5MedicareWagesCents).toBe(18_000_000);
    expect(k401Input.w2s[0]?.box12).toContainEqual({ code: "D", amountCents: 2_000_000 });
  });

  it("detects EITC phaseout and EITC investment income cliff accurately within $1", () => {
    const eicBase = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Shop", box1WagesCents: 1_200_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 1_000_000 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        specialSituations: false,
      },
    });
    const plan = planTaxScenarios(eicBase, [
      { id: "cg-triggers-eic-cliff", kind: "capital_gain_harvest", amountCents: 300_000, term: "long" },
    ]);
    const eicInv = plan.base.cliffs.find((c) => c.id === "eitc_investment_cliff");
    const eicPhase = plan.base.cliffs.find((c) => c.id === "eitc_phaseout");
    expect(eicInv?.thresholdCents).toBe(EIC_YEAR_PARAMS[2025].investmentIncomeLimitCents);
    expect(eicInv?.active).toBe(false);
    expect(eicPhase?.active).toBe(false);
    if (!eicInv || !eicPhase) throw new Error("Missing EITC cliffs");
    assertCliffBinarySearchAccuracy(eicBase, eicInv);
    assertCliffBinarySearchAccuracy(eicBase, eicPhase);
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("eitc_investment_cliff");
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("eitc_phaseout");
  });

  it("computes MFJ vs MFS household comparison while reconciling primary MFS return to the exact cent", () => {
    const mfjBase = makeBaseReturn(2025, "mfj", "NC", "wholeDollar", 16_000_000, 12_000_000);
    const parsedBase = TaxReturnInputSchema.parse(mfjBase);
    const plan = planTaxScenarios(mfjBase, [{ id: "compare-mfs", kind: "filing_status_compare" }]);
    const sc = plan.scenarios[0];
    if (!sc) throw new Error("Missing MFS scenario");
    const expectedPrimaryMfs = oracleTotals({ ...parsedBase, filingStatus: "mfs", qualifyingSurvivingSpouse: false });
    expect(sc.filingStatus).toBe("mfs");
    expect(sc.totalTaxCents).toBe(expectedPrimaryMfs.totalTaxCents);
    expect(sc.mfsHouseholdComparison?.primaryMfsTotalTaxCents).toBe(expectedPrimaryMfs.totalTaxCents);
    expect(sc.mfsHouseholdComparison?.spouseMfsTotalTaxCents).toBeGreaterThan(0);
    expect(sc.mfsHouseholdComparison?.combinedMfsTotalTaxCents).toBe(
      sumSafeCents([sc.mfsHouseholdComparison?.primaryMfsTotalTaxCents ?? 0, sc.mfsHouseholdComparison?.spouseMfsTotalTaxCents ?? 0]),
    );
    expect(sc.mfsHouseholdComparison?.combinedMfsDeltaVsBaseCents).toBe(
      sumSafeCents([sc.mfsHouseholdComparison?.combinedMfsTotalTaxCents ?? 0, -plan.base.totalTaxCents]),
    );
    const paramsSingle = taxParamsFor(2025, "single");
    const paramsMfs = taxParamsFor(2025, "mfs");
    expect(nonJointFilingStatus(paramsSingle)).toBe("single");
    expect(paramsMfs.federal.niitThresholdCents).toBe(12_500_000);
  });
});
