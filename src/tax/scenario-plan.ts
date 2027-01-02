import { sumSafeCents } from "./core/money.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "./core/schemas.js";
import { calculateReturn } from "./engine.js";
import { form1040BalanceLines } from "./form-1040-balance.js";
import type { TaxCalculationResult } from "./results.js";
import {
  applyScenarioToInput,
  buildSpouseMfsInput,
  defaultLabelFor,
  MAX_PLAN_SCENARIOS,
  ScenarioListSchema,
  type ScenarioSpec,
} from "./scenario-plan-apply.js";
import { evaluateReturnCliffs, type ScenarioCliffEvaluation, type ScenarioCliffId } from "./scenario-plan-cliffs.js";

export type { ScenarioCliffEvaluation, ScenarioCliffId };
export { applyScenarioToInput, MAX_PLAN_SCENARIOS, ScenarioListSchema, type ScenarioSpec };

interface ScenarioPlanOptions {
  includeAllCliffs?: boolean;
}

interface ScenarioStateSummary {
  code: string;
  totalTaxCents: number;
  refundOrOwedCents: number;
}

interface MfsHouseholdComparison {
  primaryMfsTotalTaxCents: number;
  spouseMfsTotalTaxCents: number;
  combinedMfsTotalTaxCents: number;
  combinedMfsDeltaVsBaseCents: number;
}

interface ScenarioBaselineSummary {
  agiCents: number;
  taxableIncomeCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  federalTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  refundOrOwedCents: number;
  effectiveRateBps: number;
  states: ScenarioStateSummary[];
  cliffs: ScenarioCliffEvaluation[];
}

interface ScenarioOutcome {
  id: string;
  label: string;
  kind: ScenarioSpec["kind"];
  filingStatus: FilingStatus;
  agiCents: number;
  agiDeltaCents: number;
  taxableIncomeCents: number;
  taxableIncomeDeltaCents: number;
  deductionUsed: "standard" | "itemized";
  federalTaxCents: number;
  federalTaxDeltaCents: number;
  stateTaxCents: number;
  stateTaxDeltaCents: number;
  totalTaxCents: number;
  totalTaxDeltaCents: number;
  refundOrOwedCents: number;
  refundOrOwedDeltaCents: number;
  marginalEffectiveRateBps: number;
  effectiveRateBps: number;
  states: ScenarioStateSummary[];
  cliffsTriggered: ScenarioCliffId[];
  cliffsResolved: ScenarioCliffId[];
  cliffs: ScenarioCliffEvaluation[];
  warningsAdded: string[];
  warningsResolved: string[];
  notes?: string[];
  mfsHouseholdComparison?: MfsHouseholdComparison;
}

export interface ScenarioPlanResult {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  base: ScenarioBaselineSummary;
  scenarios: ScenarioOutcome[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function summarizeStates(result: TaxCalculationResult): ScenarioStateSummary[] {
  const rows = result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : []);
  return rows.map((state) => ({
    code: state.code,
    totalTaxCents: state.totalTaxCents,
    refundOrOwedCents: sumSafeCents([state.refundCents, -state.amountOwedCents]),
  }));
}

function rateBps(taxDeltaCents: number, incomeDeltaCents: number): number {
  if (taxDeltaCents === 0 || incomeDeltaCents === 0) return 0;
  const negative = taxDeltaCents < 0 !== incomeDeltaCents < 0;
  const num = BigInt(Math.abs(taxDeltaCents)) * 10_000n;
  const den = BigInt(Math.abs(incomeDeltaCents));
  const rounded = Number((2n * num + den) / (2n * den));
  return negative ? -rounded : rounded;
}

function effectiveTaxRateBps(totalTaxCents: number, agiCents: number): number {
  if (agiCents <= 0 || totalTaxCents === 0) return 0;
  return rateBps(totalTaxCents, agiCents);
}

function totalsOf(result: TaxCalculationResult) {
  const states = summarizeStates(result);
  const stateRows = result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : []);
  const federalTaxCents = result.federal.totalTaxCents;
  const stateTaxCents = sumSafeCents(states.map((s) => s.totalTaxCents));
  const totalTaxCents = sumSafeCents([federalTaxCents, stateTaxCents]);
  const federalRefundableCreditsCents = sumSafeCents([
    result.federal.totalPaymentsCents,
    -result.federal.totalWithheldCents,
    -result.federal.estimatedPaymentsCents,
    -result.federal.excessSocialSecurityCreditCents,
  ]);
  const stateRefundableCreditsCents = sumSafeCents(stateRows.map((s) => s.refundableCreditsCents ?? 0));
  const netTaxCents = sumSafeCents([totalTaxCents, -federalRefundableCreditsCents, -stateRefundableCreditsCents]);
  const balance = form1040BalanceLines(result.federal);
  const federalRefundOrOwedCents = sumSafeCents([balance.refundCents, -balance.owedCents]);
  const stateRefundOrOwedCents = sumSafeCents(states.map((s) => s.refundOrOwedCents));
  const refundOrOwedCents = sumSafeCents([federalRefundOrOwedCents, stateRefundOrOwedCents]);
  return { states, federalTaxCents, stateTaxCents, totalTaxCents, netTaxCents, refundOrOwedCents };
}

function coordinateMfsHousehold(
  primaryInput: ReturnType<typeof TaxReturnInputSchema.parse>,
  spouseInput: ReturnType<typeof TaxReturnInputSchema.parse>,
  baseElectItemized: boolean,
) {
  const primaryResult = calculateReturn(primaryInput);
  const spouseResult = calculateReturn(spouseInput);
  if (primaryResult.federal.deductionUsed === spouseResult.federal.deductionUsed) {
    return { primaryInput, primaryResult, spouseResult };
  }
  const itemPrimaryInput = TaxReturnInputSchema.parse({ ...primaryInput, electItemized: true, spouseItemizes: true });
  const itemSpouseInput = TaxReturnInputSchema.parse({ ...spouseInput, electItemized: true, spouseItemizes: true });
  const itemPrimaryRes = calculateReturn(itemPrimaryInput);
  const itemSpouseRes = calculateReturn(itemSpouseInput);
  if (baseElectItemized) {
    return { primaryInput: itemPrimaryInput, primaryResult: itemPrimaryRes, spouseResult: itemSpouseRes };
  }
  const stdPrimaryInput = TaxReturnInputSchema.parse({
    ...primaryInput,
    electItemized: false,
    spouseItemizes: false,
    scheduleA: undefined,
    itemizedDeductionsCents: 0,
    form1098s: undefined,
  });
  const stdSpouseInput = TaxReturnInputSchema.parse({
    ...spouseInput,
    electItemized: false,
    spouseItemizes: false,
    scheduleA: undefined,
    itemizedDeductionsCents: 0,
    form1098s: undefined,
  });
  const stdPrimaryRes = calculateReturn(stdPrimaryInput);
  const stdSpouseRes = calculateReturn(stdSpouseInput);
  const itemCombined = sumSafeCents([totalsOf(itemPrimaryRes).totalTaxCents, totalsOf(itemSpouseRes).totalTaxCents]);
  const stdCombined = sumSafeCents([totalsOf(stdPrimaryRes).totalTaxCents, totalsOf(stdSpouseRes).totalTaxCents]);
  if (stdCombined < itemCombined) {
    return { primaryInput: stdPrimaryInput, primaryResult: stdPrimaryRes, spouseResult: stdSpouseRes };
  }
  return { primaryInput: itemPrimaryInput, primaryResult: itemPrimaryRes, spouseResult: itemSpouseRes };
}

export function planTaxScenarios(
  baseInput: TaxReturnInputDraft,
  scenarios: readonly ScenarioSpec[],
  options: ScenarioPlanOptions = {},
): ScenarioPlanResult {
  const parsedBase = TaxReturnInputSchema.parse(baseInput);
  const parsedScenarios = ScenarioListSchema.parse(scenarios);
  const includeAllCliffs = options.includeAllCliffs === true;
  const baseResult = calculateReturn(parsedBase);
  const baseTotals = totalsOf(baseResult);
  const baseCliffs = evaluateReturnCliffs(parsedBase, baseResult, { includeAllCliffs });
  const baseActiveById = new Map<ScenarioCliffId, boolean>(baseCliffs.map((c) => [c.id, c.active]));
  const baseWarningCodes = new Set(baseResult.warnings.map((w) => w.code));

  const outcomes: ScenarioOutcome[] = parsedScenarios.map((spec, index) => {
    const applied = applyScenarioToInput(parsedBase, spec, index);
    let effectiveInput = applied.input;
    let result: TaxCalculationResult;
    let spouseResult: TaxCalculationResult | undefined;
    if (applied.computeMfsHousehold) {
      const coordinated = coordinateMfsHousehold(
        applied.input,
        applied.spouseMfsInput ?? buildSpouseMfsInput(parsedBase),
        parsedBase.electItemized === true,
      );
      effectiveInput = coordinated.primaryInput;
      result = coordinated.primaryResult;
      spouseResult = coordinated.spouseResult;
    } else {
      result = calculateReturn(applied.input);
    }
    const totals = totalsOf(result);
    const federalTaxDeltaCents = sumSafeCents([totals.federalTaxCents, -baseTotals.federalTaxCents]);
    const stateTaxDeltaCents = sumSafeCents([totals.stateTaxCents, -baseTotals.stateTaxCents]);
    const totalTaxDeltaCents = sumSafeCents([totals.totalTaxCents, -baseTotals.totalTaxCents]);
    const netTaxDeltaCents = sumSafeCents([totals.netTaxCents, -baseTotals.netTaxCents]);
    const agiDeltaCents = sumSafeCents([result.federal.agiCents, -baseResult.federal.agiCents]);
    const taxableIncomeDeltaCents = sumSafeCents([result.federal.taxableIncomeCents, -baseResult.federal.taxableIncomeCents]);
    const refundOrOwedDeltaCents = sumSafeCents([totals.refundOrOwedCents, -baseTotals.refundOrOwedCents]);
    const marginalDenominator =
      applied.actionIncomeDeltaCents !== null && applied.actionIncomeDeltaCents !== 0
        ? applied.actionIncomeDeltaCents
        : agiDeltaCents !== 0
          ? agiDeltaCents
          : taxableIncomeDeltaCents;
    const marginalEffectiveRateBps = rateBps(netTaxDeltaCents, marginalDenominator);
    const cliffs = evaluateReturnCliffs(effectiveInput, result, { includeAllCliffs, baseActiveById });
    const cliffsTriggered = cliffs.filter((c) => c.triggeredByScenario === true).map((c) => c.id);
    const scenarioActiveById = new Map<ScenarioCliffId, boolean>(cliffs.map((c) => [c.id, c.active]));
    const cliffsResolved = baseCliffs.filter((c) => c.active && scenarioActiveById.get(c.id) !== true).map((c) => c.id);
    const scenarioWarningCodes = new Set(result.warnings.map((w) => w.code));
    const warningsAdded = [...scenarioWarningCodes].filter((code) => !baseWarningCodes.has(code)).sort(compareStrings);
    const warningsResolved = [...baseWarningCodes].filter((code) => !scenarioWarningCodes.has(code)).sort(compareStrings);
    let mfsHouseholdComparison: MfsHouseholdComparison | undefined;
    if (spouseResult) {
      const spouseTotals = totalsOf(spouseResult);
      const combinedMfsTotalTaxCents = sumSafeCents([totals.totalTaxCents, spouseTotals.totalTaxCents]);
      mfsHouseholdComparison = {
        primaryMfsTotalTaxCents: totals.totalTaxCents,
        spouseMfsTotalTaxCents: spouseTotals.totalTaxCents,
        combinedMfsTotalTaxCents,
        combinedMfsDeltaVsBaseCents: sumSafeCents([combinedMfsTotalTaxCents, -baseTotals.totalTaxCents]),
      };
    }

    return {
      id: spec.id ?? `scenario-${index + 1}`,
      label: spec.label ?? defaultLabelFor(spec),
      kind: spec.kind,
      filingStatus: result.filingStatus,
      agiCents: result.federal.agiCents,
      agiDeltaCents,
      taxableIncomeCents: result.federal.taxableIncomeCents,
      taxableIncomeDeltaCents,
      deductionUsed: result.federal.deductionUsed,
      federalTaxCents: totals.federalTaxCents,
      federalTaxDeltaCents,
      stateTaxCents: totals.stateTaxCents,
      stateTaxDeltaCents,
      totalTaxCents: totals.totalTaxCents,
      totalTaxDeltaCents,
      refundOrOwedCents: totals.refundOrOwedCents,
      refundOrOwedDeltaCents,
      marginalEffectiveRateBps,
      effectiveRateBps: effectiveTaxRateBps(totals.totalTaxCents, result.federal.agiCents),
      states: totals.states,
      cliffsTriggered,
      cliffsResolved,
      cliffs,
      warningsAdded,
      warningsResolved,
      ...(applied.notes.length > 0 ? { notes: applied.notes } : {}),
      ...(mfsHouseholdComparison ? { mfsHouseholdComparison } : {}),
    };
  });

  return {
    taxYear: baseResult.federal.taxYear,
    filingStatus: baseResult.filingStatus,
    roundingMode: baseResult.federal.roundingMode,
    base: {
      agiCents: baseResult.federal.agiCents,
      taxableIncomeCents: baseResult.federal.taxableIncomeCents,
      deductionUsed: baseResult.federal.deductionUsed,
      deductionCents: baseResult.federal.deductionCents,
      federalTaxCents: baseTotals.federalTaxCents,
      stateTaxCents: baseTotals.stateTaxCents,
      totalTaxCents: baseTotals.totalTaxCents,
      refundOrOwedCents: baseTotals.refundOrOwedCents,
      effectiveRateBps: effectiveTaxRateBps(baseTotals.totalTaxCents, baseResult.federal.agiCents),
      states: baseTotals.states,
      cliffs: baseCliffs,
    },
    scenarios: outcomes,
  };
}
