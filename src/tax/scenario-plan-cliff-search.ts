import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateReturnWithState } from "./core-engine.js";
import { investmentCapitalGains } from "./form-4952.js";
import type { TaxCalculationResult } from "./results.js";
import type { ScenarioCliffId } from "./scenario-plan-cliff-tables.js";

export function ordinaryTaxableIncomeFor(result: TaxCalculationResult, ceiling24Cents: number): number {
  const f = result.federal;
  const prefCapGain =
    f.scheduleD.netLongTermGainLossCents > 0 && f.scheduleD.combinedCapitalGainLossCents > 0
      ? Math.min(f.scheduleD.netLongTermGainLossCents, f.scheduleD.combinedCapitalGainLossCents)
      : 0;
  const electedPref = f.deductionUsed === "itemized" ? (f.form4952?.electedQualifiedDividendsAndLtcgCents ?? 0) : 0;
  const netCapitalGainCents = Math.max(0, sumSafeCents([f.qualifiedDividendsCents, prefCapGain, -electedPref]));
  const unrecaptured1250Cents = f.scheduleD.unrecapturedSection1250GainCents ?? 0;
  const rate28GainCents = f.scheduleD.rate28GainCents ?? 0;
  if (unrecaptured1250Cents <= 0 && rate28GainCents <= 0) {
    return Math.max(0, sumSafeCents([f.taxableIncomeCents, -Math.min(f.taxableIncomeCents, netCapitalGainCents)]));
  }
  let electedCapGain = 0;
  if (electedPref > 0) {
    const inv = investmentCapitalGains({
      taxableInterestCents: f.taxableInterestCents,
      ordinaryDividendsCents: f.ordinaryDividendsCents,
      qualifiedDividendsCents: f.qualifiedDividendsCents,
      combinedCapitalGainLossCents: f.scheduleD.combinedCapitalGainLossCents,
      netLongTermGainLossCents: f.scheduleD.netLongTermGainLossCents,
      involuntaryConversion: f.involuntaryConversion,
      scheduleD: f.scheduleD,
      form6252: f.form6252,
      form8824: f.form8824,
    });
    const eligibleCapGain =
      inv.investmentNetLongTermCents > 0 && inv.investmentCombinedCents > 0
        ? Math.min(inv.investmentNetLongTermCents, inv.investmentCombinedCents)
        : 0;
    electedCapGain = Math.min(electedPref, eligibleCapGain);
  }
  const scheduleDLine10Cents = Math.max(0, sumSafeCents([prefCapGain, -electedCapGain]));
  const rateGainCapCents = Math.min(netCapitalGainCents, scheduleDLine10Cents);
  const s1250Cents = Math.min(rateGainCapCents, Math.max(0, unrecaptured1250Cents));
  const rate28Cents = Math.min(sumSafeCents([rateGainCapCents, -s1250Cents]), Math.max(0, rate28GainCents));
  const adjustedNetCapGainCents = Math.max(0, sumSafeCents([netCapitalGainCents, -s1250Cents, -rate28Cents]));
  const zeroFifteenTwentyCents = Math.min(f.taxableIncomeCents, adjustedNetCapGainCents);
  const ordinaryTaxableIncomeCents = Math.max(0, sumSafeCents([f.taxableIncomeCents, -netCapitalGainCents]));
  const taxableMinusLtcgCents = sumSafeCents([f.taxableIncomeCents, -zeroFifteenTwentyCents]);
  return Math.max(ordinaryTaxableIncomeCents, Math.min(ceiling24Cents, taxableMinusLtcgCents));
}

export type CliffProbeKind = "ordinary_income" | "investment_income";

export interface ScenarioCliffEvaluation {
  id: ScenarioCliffId;
  label: string;
  metric: string;
  probeKind: CliffProbeKind;
  thresholdCents: number;
  currentMetricCents: number;
  distanceCents: number;
  active: boolean;
  additionalIncomeToTriggerCents: number | null;
  triggeredByScenario?: boolean;
  resolvedByScenario?: boolean;
}

export interface CliffSpec {
  id: ScenarioCliffId;
  label: string;
  metric: string;
  probeKind: CliffProbeKind;
  thresholdCents: number;
  measure: (result: TaxCalculationResult, input: TaxReturnInput) => number;
  isTriggered: (result: TaxCalculationResult, input: TaxReturnInput) => boolean;
}

const MAX_BINARY_SEARCH_CENTS = 1_000_000_000;

type ProbeEvaluator = (probeKind: CliffProbeKind, deltaCents: number) => { input: TaxReturnInput; result: TaxCalculationResult };

function probeInputWithDelta(input: TaxReturnInput, probeKind: CliffProbeKind, deltaCents: number): TaxReturnInput {
  if (deltaCents <= 0) return input;
  if (probeKind === "investment_income") {
    return {
      ...input,
      form1099Ints: [
        ...input.form1099Ints,
        {
          id: "__scenario-probe-int__",
          payer: "Scenario Probe",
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

function findAdditionalIncomeToTriggerCents(
  input: TaxReturnInput,
  spec: CliffSpec,
  distanceCents: number,
  probeAt: ProbeEvaluator,
): number | null {
  const step = input.roundingMode === "wholeDollar" ? 100 : 1;
  const evalAt = (deltaCents: number) => {
    const probed = probeAt(spec.probeKind, deltaCents);
    return { triggered: spec.isTriggered(probed.result, probed.input), metricCents: spec.measure(probed.result, probed.input) };
  };
  const triggersAt = (deltaCents: number): boolean => evalAt(deltaCents).triggered;
  let lo = 0;
  let hi = 0;
  const alignedDist = distanceCents > 0 ? Math.max(step, Math.floor(distanceCents / step) * step) : step;
  const nearHigh = sumSafeCents([alignedDist, step]);

  const first = evalAt(alignedDist);
  if (first.triggered) {
    const nearLow = Math.max(0, sumSafeCents([alignedDist, -step]));
    if (nearLow === 0 || !triggersAt(nearLow)) return alignedDist;
    lo = 0;
    hi = nearLow;
  } else if (triggersAt(nearHigh)) {
    return nearHigh;
  } else {
    lo = nearHigh;
    const residual = sumSafeCents([spec.thresholdCents, -first.metricCents]);
    const guessStep = residual > 0 ? Math.max(step, Math.floor(residual / step) * step) : 0;
    const guess = guessStep > 0 ? Math.min(MAX_BINARY_SEARCH_CENTS, sumSafeCents([alignedDist, guessStep])) : 0;
    if (guess > nearHigh) {
      const atGuess = evalAt(guess);
      if (atGuess.triggered) {
        const guessLow = sumSafeCents([guess, -step]);
        if (guessLow <= nearHigh || !triggersAt(guessLow)) return guess;
        hi = guessLow;
      } else {
        const guessHigh = sumSafeCents([guess, step]);
        if (guessHigh <= MAX_BINARY_SEARCH_CENTS && triggersAt(guessHigh)) return guessHigh;
        lo = Math.min(MAX_BINARY_SEARCH_CENTS, guessHigh);
      }
    }
    if (hi === 0) {
      if (lo >= MAX_BINARY_SEARCH_CENTS) return null;
      hi = Math.min(MAX_BINARY_SEARCH_CENTS, Math.max(sumSafeCents([lo, step]), lo * 2));
      while (!triggersAt(hi)) {
        if (hi >= MAX_BINARY_SEARCH_CENTS) return null;
        lo = hi;
        hi = Math.min(MAX_BINARY_SEARCH_CENTS, hi * 2);
      }
    }
  }

  while (hi - lo > step) {
    const midRaw = Math.floor((lo + hi) / 2);
    const mid = step === 1 ? midRaw : Math.floor(midRaw / step) * step;
    const probe = mid <= lo ? sumSafeCents([lo, step]) : mid >= hi ? sumSafeCents([hi, -step]) : mid;
    if (triggersAt(probe)) hi = probe;
    else lo = probe;
  }
  return hi;
}

export function evaluateCliffSpecs(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  specs: readonly CliffSpec[],
  baseActiveById?: ReadonlyMap<ScenarioCliffId, boolean>,
): ScenarioCliffEvaluation[] {
  const cache = new Map<string, { input: TaxReturnInput; result: TaxCalculationResult }>();
  const probeAt: ProbeEvaluator = (probeKind, deltaCents) => {
    const key = `${probeKind}:${deltaCents}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const probedInput = probeInputWithDelta(input, probeKind, deltaCents);
    const entry = { input: probedInput, result: calculateReturnWithState(probedInput, () => undefined) };
    cache.set(key, entry);
    return entry;
  };
  return specs.map((spec) => {
    const currentMetricCents = spec.measure(result, input);
    const active = spec.isTriggered(result, input);
    const distanceCents = sumSafeCents([spec.thresholdCents, -currentMetricCents]);
    const additionalIncomeToTriggerCents = active ? 0 : findAdditionalIncomeToTriggerCents(input, spec, distanceCents, probeAt);
    const baseActive = baseActiveById ? (baseActiveById.get(spec.id) ?? false) : undefined;
    return {
      id: spec.id,
      label: spec.label,
      metric: spec.metric,
      probeKind: spec.probeKind,
      thresholdCents: spec.thresholdCents,
      currentMetricCents,
      distanceCents,
      active,
      additionalIncomeToTriggerCents,
      ...(baseActive !== undefined ? { triggeredByScenario: !baseActive && active, resolvedByScenario: baseActive && !active } : {}),
    };
  });
}
