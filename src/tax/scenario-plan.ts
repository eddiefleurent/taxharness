import { sumSafeCents } from "./core/money.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "./core/schemas.js";
import { calculateReturn } from "./engine.js";
import type { TaxCalculationResult } from "./results.js";
import {
  applyScenarioToInput,
  buildSpouseMfsInput,
  defaultLabelFor,
  MAX_PLAN_SCENARIOS,
  mergeCustomPatch,
  ScenarioListSchema,
  type ScenarioSpec,
} from "./scenario-plan-apply.js";
import {
  evaluateMfsHouseholdCliffs,
  evaluateReturnCliffs,
  type ScenarioCliffEvaluation,
  type ScenarioCliffId,
} from "./scenario-plan-cliffs.js";
import {
  buildMfsHouseholdComparison,
  coordinateMfsHousehold,
  type MfsHouseholdComparison,
  type ScenarioStateSummary,
  totalsOf,
} from "./scenario-plan-mfs-coord.js";

export type { ScenarioCliffEvaluation, ScenarioCliffId };
export { applyScenarioToInput, MAX_PLAN_SCENARIOS, mergeCustomPatch, ScenarioListSchema, type ScenarioSpec };

interface ScenarioPlanOptions {
  includeAllCliffs?: boolean;
}

interface ScenarioBaselineSummary {
  agiCents: number;
  taxableIncomeCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  federalTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  refundableCreditsCents: number;
  netTaxCents: number;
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
  refundableCreditsCents: number;
  netTaxCents: number;
  netTaxDeltaCents: number;
  refundOrOwedCents: number;
  refundOrOwedDeltaCents: number;
  marginalEffectiveRateBps: number | null;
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
    let spouseInput: TaxReturnInput | undefined;
    let result: TaxCalculationResult;
    let spouseResult: TaxCalculationResult | undefined;
    let dependentsAssignedTo: "primary" | "spouse" | undefined;
    const scenarioNotes = [...applied.notes];
    const unchangedBase = !applied.computeMfsHousehold && applied.input === parsedBase;
    if (applied.computeMfsHousehold) {
      const coordinated = coordinateMfsHousehold(
        applied.input,
        applied.spouseMfsInput ?? buildSpouseMfsInput(parsedBase),
        parsedBase.electItemized === true,
      );
      effectiveInput = coordinated.primaryInput;
      spouseInput = coordinated.spouseInput;
      result = coordinated.primaryResult;
      spouseResult = coordinated.spouseResult;
      dependentsAssignedTo = coordinated.dependentsAssignedTo;
      scenarioNotes.push(...coordinated.extraNotes);
    } else {
      result = unchangedBase ? baseResult : calculateReturn(applied.input);
    }
    const totals = unchangedBase ? baseTotals : totalsOf(result);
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
    const marginalEffectiveRateBps =
      spec.kind === "filing_status_compare" || (spec.kind === "custom_patch" && agiDeltaCents === 0)
        ? null
        : rateBps(netTaxDeltaCents, marginalDenominator);
    const cliffs = unchangedBase
      ? baseCliffs.map((cliff) => ({ ...cliff, triggeredByScenario: false, resolvedByScenario: false }))
      : spouseInput && spouseResult
        ? evaluateMfsHouseholdCliffs(effectiveInput, result, spouseInput, spouseResult, { includeAllCliffs, baseActiveById })
        : evaluateReturnCliffs(effectiveInput, result, { includeAllCliffs, baseActiveById });
    const cliffsTriggered = cliffs.filter((c) => c.triggeredByScenario === true).map((c) => c.id);
    const scenarioActiveById = new Map<ScenarioCliffId, boolean>(cliffs.map((c) => [c.id, c.active]));
    const cliffsResolved = baseCliffs.filter((c) => c.active && scenarioActiveById.get(c.id) !== true).map((c) => c.id);
    const spouseWarnings = spouseResult ? [...new Set(spouseResult.warnings.map((w) => w.code))].sort(compareStrings) : [];
    const suppressSyntheticScheduleAStateWarning =
      applied.synthesizedScheduleA === true &&
      result.federal.deductionUsed === "standard" &&
      !baseWarningCodes.has("SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");
    const primaryWarningCodes = suppressSyntheticScheduleAStateWarning
      ? result.warnings.map((w) => w.code).filter((code) => code !== "SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED")
      : result.warnings.map((w) => w.code);
    const scenarioWarningCodes = new Set([...primaryWarningCodes, ...spouseWarnings]);
    const warningsAdded = [...scenarioWarningCodes].filter((code) => !baseWarningCodes.has(code)).sort(compareStrings);
    const warningsResolved = [...baseWarningCodes].filter((code) => !scenarioWarningCodes.has(code)).sort(compareStrings);
    const mfsHouseholdComparison = spouseResult
      ? buildMfsHouseholdComparison(totals, totalsOf(spouseResult), baseTotals, spouseWarnings, dependentsAssignedTo)
      : undefined;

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
      refundableCreditsCents: totals.refundableCreditsCents,
      netTaxCents: totals.netTaxCents,
      netTaxDeltaCents,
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
      ...(scenarioNotes.length > 0 ? { notes: scenarioNotes } : {}),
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
      refundableCreditsCents: baseTotals.refundableCreditsCents,
      netTaxCents: baseTotals.netTaxCents,
      refundOrOwedCents: baseTotals.refundOrOwedCents,
      effectiveRateBps: effectiveTaxRateBps(baseTotals.totalTaxCents, baseResult.federal.agiCents),
      states: baseTotals.states,
      cliffs: baseCliffs,
    },
    scenarios: outcomes,
  };
}
