import { EIC_YEAR_PARAMS } from "./core/eic-params.js";
import {
  countTaxpayersAtLeastAge,
  resolvedObbbOvertimeCents,
  resolveForm2555MagiContext,
  resolveTerritoryExclusionMagiContext,
} from "./core/index.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { nonJointFilingStatus, type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateReturnWithState } from "./core-engine.js";
import type { TaxCalculationResult } from "./results.js";
import { irmaaTiersFor, ORDINARY_BRACKET_CLIFFS, type ScenarioCliffId } from "./scenario-plan-cliff-tables.js";

export type { ScenarioCliffId };

type CliffProbeKind = "ordinary_income" | "investment_income";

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

const MAX_BINARY_SEARCH_CENTS = 1_000_000_000;

interface CliffSpec {
  id: ScenarioCliffId;
  label: string;
  metric: string;
  probeKind: CliffProbeKind;
  thresholdCents: number;
  measure: (result: TaxCalculationResult, input: TaxReturnInput) => number;
  isTriggered: (result: TaxCalculationResult, input: TaxReturnInput) => boolean;
}

function gtCliff(
  id: ScenarioCliffId,
  label: string,
  metric: string,
  thresholdCents: number,
  measure: (result: TaxCalculationResult, input: TaxReturnInput) => number,
  probeKind: CliffProbeKind = "ordinary_income",
): CliffSpec {
  return { id, label, metric, probeKind, thresholdCents, measure, isTriggered: (res, inp) => measure(res, inp) > thresholdCents };
}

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

function findAdditionalIncomeToTriggerCents(input: TaxReturnInput, spec: CliffSpec, distanceCents: number): number | null {
  const step = input.roundingMode === "wholeDollar" ? 100 : 1;
  const triggersAt = (deltaCents: number): boolean => {
    const probedInput = probeInputWithDelta(input, spec.probeKind, deltaCents);
    return spec.isTriggered(
      calculateReturnWithState(probedInput, () => undefined),
      probedInput,
    );
  };
  let lo = 0;
  let hi = 0;
  const alignedDist = distanceCents > 0 ? Math.max(step, Math.floor(distanceCents / step) * step) : step;
  const nearHigh = sumSafeCents([alignedDist, step]);

  if (triggersAt(alignedDist)) {
    lo = 0;
    hi = alignedDist;
  } else if (triggersAt(nearHigh)) {
    return nearHigh;
  } else {
    lo = nearHigh;
    hi = Math.min(MAX_BINARY_SEARCH_CENTS, Math.max(sumSafeCents([nearHigh, step]), nearHigh * 2));
    while (!triggersAt(hi)) {
      if (hi >= MAX_BINARY_SEARCH_CENTS) return null;
      lo = hi;
      hi = Math.min(MAX_BINARY_SEARCH_CENTS, hi * 2);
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

const saltMagiFor = (result: TaxCalculationResult, input: TaxReturnInput): number => {
  const math = makeLineMath(input.roundingMode);
  return sumSafeCents([
    result.federal.agiCents,
    resolveForm2555MagiContext(input, math).totalSection911AddBackCents,
    resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents,
  ]);
};

const ctcMagiFor = (result: TaxCalculationResult): number =>
  result.federal.dependentCredits.schedule8812?.lines[3] ?? result.federal.agiCents;
const qbiTaxableBeforeDeductionFor = (result: TaxCalculationResult): number =>
  sumSafeCents([result.federal.taxableIncomeCents, result.federal.qbiDeductionCents]);
const irmaaMagiFor = (result: TaxCalculationResult): number =>
  sumSafeCents([result.federal.agiCents, result.federal.taxExemptInterestCents]);
const obbbMagiFor = (result: TaxCalculationResult, input: TaxReturnInput): number =>
  result.federal.obbbDeductions?.magiCents ?? saltMagiFor(result, input);
const eicInvestmentIncomeFor = (result: TaxCalculationResult): number => {
  const f = result.federal;
  return sumSafeCents([
    f.taxableInterestCents,
    f.taxExemptInterestCents,
    f.ordinaryDividendsCents,
    Math.max(0, f.scheduleD.combinedCapitalGainLossCents),
    f.eicScheduleEInvestmentIncomeCents ?? 0,
  ]);
};
const amtiFor = (res: TaxCalculationResult): number =>
  res.federal.form6251?.amtiCents ??
  sumSafeCents([
    res.federal.taxableIncomeCents,
    res.federal.deductionUsed === "standard" ? res.federal.deductionCents : (res.federal.scheduleA?.saltCappedCents ?? 0),
  ]);
const ordinaryTaxableIncomeFor = (result: TaxCalculationResult): number => {
  const f = result.federal;
  const prefCapGain =
    f.scheduleD.netLongTermGainLossCents > 0 && f.scheduleD.combinedCapitalGainLossCents > 0
      ? Math.min(f.scheduleD.netLongTermGainLossCents, f.scheduleD.combinedCapitalGainLossCents)
      : 0;
  const electedPref = f.form4952?.electedQualifiedDividendsAndLtcgCents ?? 0;
  const preferential = Math.max(0, sumSafeCents([f.qualifiedDividendsCents, prefCapGain, -electedPref]));
  return Math.max(0, sumSafeCents([f.taxableIncomeCents, -Math.min(f.taxableIncomeCents, preferential)]));
};

function buildCliffSpecs(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  params: ReturnTaxParams,
  includeAllCliffs: boolean,
): CliffSpec[] {
  const specs: CliffSpec[] = [];
  const currentOrdinaryTaxableCents = ordinaryTaxableIncomeFor(result);
  let includedNextOrdinary = false;
  for (const meta of ORDINARY_BRACKET_CLIFFS) {
    const thresholdCents = params.federal.ordinaryBrackets[meta.index]?.upToCents;
    if (thresholdCents === undefined || !Number.isFinite(thresholdCents)) continue;
    const isActive = currentOrdinaryTaxableCents > thresholdCents;
    if (includeAllCliffs || isActive || !includedNextOrdinary) {
      specs.push(gtCliff(meta.id, meta.label, "ordinary_taxable_income", thresholdCents, ordinaryTaxableIncomeFor));
      if (!isActive) includedNextOrdinary = true;
    }
  }

  const hasLtcgOrQdiv =
    result.federal.qualifiedDividendsCents > 0 ||
    result.federal.scheduleD.netLongTermGainLossCents > 0 ||
    result.federal.scheduleD.combinedCapitalGainLossCents > 0;
  if (includeAllCliffs || hasLtcgOrQdiv) {
    specs.push(
      gtCliff(
        "ltcg_15_bracket",
        "LTCG 0% to 15% bracket jump",
        "taxable_income",
        params.federal.ltcgBrackets[0]?.upToCents ?? 0,
        (r) => r.federal.taxableIncomeCents,
      ),
      gtCliff(
        "ltcg_20_bracket",
        "LTCG 15% to 20% bracket jump",
        "taxable_income",
        params.federal.ltcgBrackets[1]?.upToCents ?? 0,
        (r) => r.federal.taxableIncomeCents,
      ),
    );
  }

  specs.push(
    gtCliff("niit_threshold", "NIIT 3.8% surtax threshold", "niit_magi", params.federal.niitThresholdCents, (r) => r.federal.niitMagiCents),
  );

  const hasMedicareAge =
    countTaxpayersAtLeastAge(input, 63, params.includesSpouseWages) > 0 ||
    countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages) > 0;
  if (includeAllCliffs || hasMedicareAge) {
    for (const tier of irmaaTiersFor(params.taxYear, nonJointFilingStatus(params), input.mfsLivedApartAllYear === true)) {
      specs.push(
        tier.inclusive
          ? {
              id: tier.id,
              label: tier.label,
              metric: "irmaa_magi",
              probeKind: "ordinary_income",
              thresholdCents: tier.thresholdCents,
              measure: irmaaMagiFor,
              isTriggered: (res) => irmaaMagiFor(res) >= tier.thresholdCents,
            }
          : gtCliff(tier.id, tier.label, "irmaa_magi", tier.thresholdCents, irmaaMagiFor),
      );
    }
  }

  const saltPhaseDown = params.federal.salt[params.filingStatus].phaseDown;
  if (saltPhaseDown) {
    specs.push(gtCliff("salt_phaseout", "OBBB SALT deduction phaseout", "salt_magi", saltPhaseDown.thresholdCents, saltMagiFor));
  }

  const hasDependents =
    (input.federalDependentCredits?.dependents?.length ?? 0) > 0 ||
    result.federal.childTaxCreditAndOdcCents > 0 ||
    result.federal.additionalChildTaxCreditCents > 0;
  if (includeAllCliffs || hasDependents) {
    specs.push(
      gtCliff("ctc_phaseout", "Child Tax Credit phaseout", "ctc_magi", params.federal.dependentCreditsPhaseoutThresholdCents, ctcMagiFor),
    );
  }

  const hasQbi =
    result.federal.qbiDeductionCents > 0 ||
    result.federal.scheduleCNetProfitCents > 0 ||
    (result.federal.scheduleF?.line34NetFarmProfitCents ?? 0) > 0 ||
    (result.federal.qbiTrades?.length ?? 0) > 0 ||
    (input.qbiTrades?.length ?? 0) > 0 ||
    (input.scheduleK1s?.length ?? 0) > 0 ||
    (input.k1s?.length ?? 0) > 0 ||
    input.form1099Divs.some((d) => (d.section199aDividendsCents ?? 0) > 0);
  if (includeAllCliffs || hasQbi) {
    specs.push(
      gtCliff(
        "qbi_threshold",
        "Section 199A QBI threshold",
        "taxable_income_before_qbi",
        params.federal.qbiThresholdCents,
        qbiTaxableBeforeDeductionFor,
      ),
    );
  }

  const eic = result.federal.earnedIncomeCredit;
  if (eic !== undefined) {
    const invLimit = EIC_YEAR_PARAMS[params.taxYear].investmentIncomeLimitCents;
    const eicBase = (r: TaxCalculationResult) => r.federal.earnedIncomeCredit?.phaseoutBaseCents ?? r.federal.agiCents;
    specs.push(
      gtCliff("eitc_phaseout", "EITC phaseout threshold", "eic_phaseout_base", eic.phaseoutStartCents, eicBase),
      {
        id: "eitc_complete_phaseout",
        label: "EITC complete phaseout cliff",
        metric: "eic_phaseout_base",
        probeKind: "ordinary_income",
        thresholdCents: eic.completedPhaseoutCents,
        measure: eicBase,
        isTriggered: (r) => eicBase(r) >= eic.completedPhaseoutCents,
      },
      {
        id: "eitc_investment_cliff",
        label: "EITC investment income cliff",
        metric: "eic_investment_income",
        probeKind: "investment_income",
        thresholdCents: invLimit,
        measure: eicInvestmentIncomeFor,
        isTriggered: (r) =>
          r.federal.earnedIncomeCredit?.disqualifiedReason === "investment_income_limit" || eicInvestmentIncomeFor(r) > invLimit,
      },
    );
  }

  const obbbCfg = params.federal.obbbDeductions?.[params.filingStatus];
  if (obbbCfg) {
    const obbbEntries: ReadonlyArray<[boolean, boolean, ScenarioCliffId, string, number]> = [
      [
        obbbCfg.senior.ok,
        countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages) > 0,
        "obbb_senior_phaseout",
        "OBBB senior deduction phaseout",
        obbbCfg.senior.at,
      ],
      [
        obbbCfg.tips.ok,
        (input.obbbDeductions?.qualifiedTipsCents ?? 0) > 0,
        "obbb_tips_phaseout",
        "OBBB qualified tips phaseout",
        obbbCfg.tips.at,
      ],
      [
        obbbCfg.overtime.ok,
        resolvedObbbOvertimeCents(input.obbbDeductions, params.includesSpouseWages) > 0,
        "obbb_overtime_phaseout",
        "OBBB qualified overtime phaseout",
        obbbCfg.overtime.at,
      ],
      [
        obbbCfg.auto.ok,
        (input.obbbDeductions?.qualifiedAutoLoanInterestCents ?? 0) > 0,
        "obbb_auto_loan_phaseout",
        "OBBB auto loan interest phaseout",
        obbbCfg.auto.at,
      ],
    ];
    for (const [ok, activeOnReturn, id, label, at] of obbbEntries) {
      if (ok && (includeAllCliffs || activeOnReturn)) specs.push(gtCliff(id, label, "obbb_magi", at, obbbMagiFor));
    }
  }

  const hasAmt =
    input.isoBargainElementCents > 0 ||
    (input.isoExercises?.length ?? 0) > 0 ||
    result.federal.amtCents > 0 ||
    result.federal.form6251 !== undefined;
  if (includeAllCliffs || hasAmt) {
    specs.push(gtCliff("amt_exemption_phaseout", "AMT exemption phaseout", "amti", params.federal.amt.phaseoutThresholdCents, amtiFor));
  }

  return specs;
}

export function evaluateReturnCliffs(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  options: { includeAllCliffs?: boolean; baseActiveById?: ReadonlyMap<ScenarioCliffId, boolean> } = {},
): ScenarioCliffEvaluation[] {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const specs = buildCliffSpecs(input, result, params, options.includeAllCliffs === true);
  return specs.map((spec) => {
    const currentMetricCents = spec.measure(result, input);
    const active = spec.isTriggered(result, input);
    const distanceCents = sumSafeCents([spec.thresholdCents, -currentMetricCents]);
    const additionalIncomeToTriggerCents = active ? 0 : findAdditionalIncomeToTriggerCents(input, spec, distanceCents);
    const baseActive = options.baseActiveById ? (options.baseActiveById.get(spec.id) ?? false) : undefined;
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
