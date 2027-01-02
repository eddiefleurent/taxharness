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
  const fedRefundable = sumSafeCents([
    res.federal.additionalChildTaxCreditCents,
    res.federal.earnedIncomeCreditCents,
    res.federal.educationRefundableCreditCents,
    res.federal.netPremiumTaxCreditCents,
    res.federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0,
    res.federal.irc1341?.schedule3Line13zCreditCents ?? 0,
  ]);
  const stateRefundable = sumSafeCents(stateRows.map((s) => s.refundableCreditsCents ?? 0));
  const netTaxCents = sumSafeCents([totalTaxCents, -fedRefundable, -stateRefundable]);
  const balance = form1040BalanceLines(res.federal);
  const federalRefund = sumSafeCents([balance.refundCents, -balance.owedCents]);
  const stateRefund = sumSafeCents(stateRows.map((s) => sumSafeCents([s.refundCents, -s.amountOwedCents])));
  const refundOrOwedCents = sumSafeCents([federalRefund, stateRefund]);
  return { res, federalTaxCents, stateTaxCents, totalTaxCents, netTaxCents, refundOrOwedCents };
}

function assertHalfUpBps(actualBps: number, taxDeltaCents: number, denomCents: number): void {
  if (taxDeltaCents === 0 || denomCents === 0) {
    expect(actualBps).toBe(0);
    return;
  }
  const absBps = BigInt(Math.abs(actualBps));
  const absNum = BigInt(Math.abs(taxDeltaCents)) * 10_000n;
  const absDen = BigInt(Math.abs(denomCents));
  expect((2n * absBps - 1n) * absDen <= 2n * absNum).toBe(true);
  expect(2n * absNum < (2n * absBps + 1n) * absDen).toBe(true);
  if (absBps > 0n) {
    expect(actualBps > 0).toBe(taxDeltaCents > 0 === denomCents > 0);
  }
}

function expectedDenomForSpec(spec: ScenarioSpec, agiDeltaCents: number, taxableDeltaCents: number): number {
  switch (spec.kind) {
    case "roth_conversion":
    case "capital_gain_harvest":
      return spec.amountCents;
    case "traditional_401k_or_ira":
    case "hsa_contribution":
    case "charitable_gift":
      return -spec.amountCents;
    case "filing_status_compare":
    case "custom_patch":
      return agiDeltaCents !== 0 ? agiDeltaCents : taxableDeltaCents;
  }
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

function assertCliffBoundaryTransition(input: TaxReturnInput, cliff: ScenarioCliffEvaluation): void {
  expect(cliff.distanceCents).toBe(sumSafeCents([cliff.thresholdCents, -cliff.currentMetricCents]));
  if (cliff.active) {
    expect(cliff.additionalIncomeToTriggerCents).toBe(0);
    return;
  }
  if (cliff.additionalIncomeToTriggerCents === null) return;
  const delta = cliff.additionalIncomeToTriggerCents;
  expect(delta).toBeGreaterThan(0);
  const step = input.roundingMode === "wholeDollar" ? 100 : 1;
  expect(step).toBeLessThanOrEqual(100);
  const below = Math.max(0, sumSafeCents([delta, -step]));
  const belowCliff = planTaxScenarios(addProbeDelta(input, cliff, below), [{ kind: "custom_patch", patch: {} }], {
    includeAllCliffs: true,
  }).base.cliffs.find((c) => c.id === cliff.id);
  const atCliff = planTaxScenarios(addProbeDelta(input, cliff, delta), [{ kind: "custom_patch", patch: {} }], {
    includeAllCliffs: true,
  }).base.cliffs.find((c) => c.id === cliff.id);
  expect(belowCliff?.active).toBe(false);
  expect(atCliff?.active).toBe(true);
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
            if (sc.kind === "filing_status_compare" || (sc.kind === "custom_patch" && sc.agiDeltaCents === 0)) {
              expect(sc.marginalEffectiveRateBps).toBeNull();
            } else {
              expect(sc.marginalEffectiveRateBps).toBe(0);
            }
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

  it("reconciles every scenario totalTaxCents, deltas, and half-up marginal bps to an independent calculateReturnWithState oracle", () => {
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
            expect(sc.federalTaxDeltaCents).toBe(sumSafeCents([expected.federalTaxCents, -baseOracle.federalTaxCents]));
            expect(sc.stateTaxDeltaCents).toBe(sumSafeCents([expected.stateTaxCents, -baseOracle.stateTaxCents]));
            expect(sc.totalTaxDeltaCents).toBe(sumSafeCents([expected.totalTaxCents, -baseOracle.totalTaxCents]));

            const netDelta = sumSafeCents([expected.netTaxCents, -baseOracle.netTaxCents]);
            const agiDelta = sumSafeCents([expected.res.federal.agiCents, -baseOracle.res.federal.agiCents]);
            const taxableDelta = sumSafeCents([expected.res.federal.taxableIncomeCents, -baseOracle.res.federal.taxableIncomeCents]);
            if (spec.kind === "filing_status_compare" || (spec.kind === "custom_patch" && agiDelta === 0)) {
              expect(sc.marginalEffectiveRateBps).toBeNull();
            } else {
              expect(sc.marginalEffectiveRateBps).not.toBeNull();
              assertHalfUpBps(sc.marginalEffectiveRateBps ?? 0, netDelta, expectedDenomForSpec(spec, agiDelta, taxableDelta));
            }
          });
        },
      ),
      { numRuns: 16 },
    );
  });

  it("verifies hand-computed marginal bps signs, rounding, and refundable EITC cliff sensitivity without withholding distortion", () => {
    const bracket22Base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
    };
    const bracketPlan = planTaxScenarios(bracket22Base, [
      { kind: "roth_conversion", amountCents: 1_000_000 },
      { kind: "traditional_401k_or_ira", amountCents: 1_000_000, accountType: "401k" },
    ]);
    expect(bracketPlan.scenarios[0]?.marginalEffectiveRateBps).toBe(2200);
    expect(bracketPlan.scenarios[1]?.marginalEffectiveRateBps).toBe(2200);

    const eicBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: 1_200_000, box2FedWithheldCents: 250_000 }],
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 1_000_000 }],
      fedEstimatedPaymentsCents: 100_000,
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        specialSituations: false,
      },
    };
    const baseEic = calculateReturnWithState(eicBase, resolveSyncStateModule).federal.earnedIncomeCreditCents;
    expect(baseEic).toBeGreaterThan(300_000);
    const eicPlan = planTaxScenarios(eicBase, [{ kind: "capital_gain_harvest", amountCents: 300_000, term: "long" }]);
    const eicSc = eicPlan.scenarios[0];
    expect(eicSc?.totalTaxDeltaCents).toBe(0);
    expect(eicSc?.refundOrOwedDeltaCents).toBe(-baseEic);
    assertHalfUpBps(eicSc?.marginalEffectiveRateBps ?? 0, baseEic, 300_000);
    expect(eicSc?.marginalEffectiveRateBps).toBeGreaterThan(10_000);

    const zeroWithholdingPlan = planTaxScenarios(
      {
        ...eicBase,
        fedEstimatedPaymentsCents: 0,
        w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: 1_200_000, box2FedWithheldCents: 0 }],
      },
      [{ kind: "capital_gain_harvest", amountCents: 300_000, term: "long" }],
    );
    expect(zeroWithholdingPlan.scenarios[0]?.marginalEffectiveRateBps).toBe(eicSc?.marginalEffectiveRateBps);
  });

  it("binary-searches cliff thresholds within $1 and verifies observable tax effects across cliff boundaries", () => {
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
            assertCliffBoundaryTransition(parsedBase, cliff);
          }
        },
      ),
      { numRuns: 10 },
    );

    const niitBase = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 19_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 500_000 }],
      federalDependentCredits: { dependents: [] },
    });
    const niitCliff = planTaxScenarios(niitBase, [{ kind: "custom_patch", patch: {} }]).base.cliffs.find((c) => c.id === "niit_threshold");
    if (!niitCliff || niitCliff.additionalIncomeToTriggerCents === null) throw new Error("Missing NIIT cliff");
    const niitBefore = calculateReturnWithState(
      addProbeDelta(niitBase, niitCliff, niitCliff.additionalIncomeToTriggerCents - 1),
      () => undefined,
    );
    const niitAt = calculateReturnWithState(addProbeDelta(niitBase, niitCliff, niitCliff.additionalIncomeToTriggerCents), () => undefined);
    const niitAbove = calculateReturnWithState(
      addProbeDelta(niitBase, niitCliff, niitCliff.additionalIncomeToTriggerCents + 100),
      () => undefined,
    );
    expect(niitBefore.federal.niitCents).toBe(0);
    expect(niitBefore.federal.niitMagiCents).toBe(20_000_000);
    expect(niitAt.federal.niitMagiCents).toBe(20_000_001);
    expect(niitAbove.federal.niitCents).toBeGreaterThan(0);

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
    if (!seniorCliff || seniorCliff.additionalIncomeToTriggerCents === null) throw new Error("Missing senior cliff");
    expect(seniorCliff.additionalIncomeToTriggerCents).toBeLessThan(seniorCliff.distanceCents);
    const seniorBefore = calculateReturnWithState(
      addProbeDelta(ssTorpedoInput, seniorCliff, seniorCliff.additionalIncomeToTriggerCents - 1),
      () => undefined,
    );
    const seniorAt = calculateReturnWithState(
      addProbeDelta(ssTorpedoInput, seniorCliff, seniorCliff.additionalIncomeToTriggerCents),
      () => undefined,
    );
    const seniorAbove = calculateReturnWithState(
      addProbeDelta(ssTorpedoInput, seniorCliff, seniorCliff.additionalIncomeToTriggerCents + 100),
      () => undefined,
    );
    expect(seniorBefore.federal.agiCents).toBeLessThanOrEqual(7_500_000);
    expect(seniorAt.federal.agiCents).toBeGreaterThan(7_500_000);
    expect(seniorBefore.federal.obbbDeductions?.seniorDeductionCents).toBe(600_000);
    expect(seniorAbove.federal.obbbDeductions?.seniorDeductionCents ?? 600_000).toBeLessThan(600_000);
  });

  it("detects NIIT, IRMAA, SALT OBBB, CTC, QBI, LTCG, EITC, OBBB triggers and ended-phaseout resolutions", () => {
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

    expect(plan.scenarios[0]?.cliffsTriggered).toContain("niit_threshold");
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("ctc_phaseout");
    expect(plan.scenarios[1]?.cliffsTriggered).toContain("salt_phaseout");
    expect(plan.scenarios[1]?.cliffsTriggered).toContain("ltcg_20_bracket");
    expect(plan.scenarios[2]?.totalTaxDeltaCents).toBeLessThan(0);
    expect(plan.scenarios[2]?.marginalEffectiveRateBps).toBeGreaterThan(0);

    const k401Input = applyScenarioToInput(
      TaxReturnInputSchema.parse(rich2025),
      { kind: "traditional_401k_or_ira", amountCents: 2_000_000, accountType: "401k" },
      2,
    ).input;
    expect(k401Input.w2s[0]?.box1WagesCents).toBe(16_000_000);
    expect(k401Input.w2s[0]?.box5MedicareWagesCents).toBe(18_000_000);
    expect(k401Input.w2s[0]?.box12).toContainEqual({ code: "D", amountCents: 2_000_000 });
    expect(k401Input.w2s[0]?.box13?.retirementPlan).toBe(true);

    const ctcActiveBase: TaxReturnInputDraft = {
      ...rich2025,
      w2s: [{ ...rich2025.w2s![0]!, box1WagesCents: 22_000_000, box16StateWagesCents: 22_000_000 }],
    };
    const removeDepPlan = planTaxScenarios(ctcActiveBase, [
      { kind: "custom_patch", patch: { federalDependentCredits: { dependents: [] } } },
    ]);
    expect(removeDepPlan.scenarios[0]?.cliffsResolved).toContain("ctc_phaseout");
  });

  it("detects EITC investment income cliff at the exact dollar boundary and triggers observable credit loss", () => {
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
    if (!eicInv || !eicPhase || eicInv.additionalIncomeToTriggerCents === null) throw new Error("Missing EITC cliffs");
    const beforeCliff = calculateReturnWithState(
      addProbeDelta(eicBase, eicInv, eicInv.additionalIncomeToTriggerCents - 1),
      () => undefined,
    );
    const atCliff = calculateReturnWithState(addProbeDelta(eicBase, eicInv, eicInv.additionalIncomeToTriggerCents), () => undefined);
    expect(beforeCliff.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(atCliff.federal.earnedIncomeCreditCents).toBe(0);
    assertCliffBoundaryTransition(eicBase, eicPhase);
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("eitc_investment_cliff");
    expect(plan.scenarios[0]?.cliffsTriggered).toContain("eitc_phaseout");
  });

  it("reconciles MFJ vs MFS household comparison, joint Schedule A splitting, and non-joint notes", () => {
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
    expect(nonJointFilingStatus(taxParamsFor(2025, "single"))).toBe("single");
    expect(taxParamsFor(2025, "mfs").federal.niitThresholdCents).toBe(12_500_000);

    const mfjGiftApplied = applyScenarioToInput(
      TaxReturnInputSchema.parse({
        ...mfjBase,
        state: "none",
        roundingMode: "cents",
        scheduleA: { charitableCashCents: 3_600_000, mortgageInterestCents: 2_400_000 },
      }),
      { kind: "filing_status_compare" },
      0,
    );
    expect(mfjGiftApplied.input.scheduleA?.charitableCashCents).toBe(1_800_000);
    expect(mfjGiftApplied.spouseMfsInput?.scheduleA?.charitableCashCents).toBe(1_800_000);
    expect(mfjGiftApplied.input.scheduleA?.mortgageInterestCents).toBe(1_200_000);
    expect(mfjGiftApplied.spouseMfsInput?.scheduleA?.mortgageInterestCents).toBe(1_200_000);

    const mfsSingleSpousePlan = planTaxScenarios(
      {
        taxYear: 2025,
        filingStatus: "mfs",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      },
      [{ kind: "filing_status_compare" }, { kind: "hsa_contribution", amountCents: 200_000, owner: "spouse" }],
    );
    expect(mfsSingleSpousePlan.scenarios[0]?.notes?.some((n) => n.includes("one spouse"))).toBe(true);
    expect(mfsSingleSpousePlan.scenarios[1]?.notes?.some((n) => n.includes("Spouse HSA"))).toBe(true);
    expect(mfsSingleSpousePlan.scenarios[1]?.totalTaxDeltaCents).toBe(0);
  });
});
