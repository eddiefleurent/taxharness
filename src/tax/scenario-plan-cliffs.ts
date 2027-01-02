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
import type { TaxCalculationResult } from "./results.js";
import {
  type CliffProbeKind,
  type CliffSpec,
  evaluateCliffSpecs,
  ordinaryTaxableIncomeFor,
  type ScenarioCliffEvaluation,
} from "./scenario-plan-cliff-search.js";
import { irmaaTiersFor, isIrmaaCliffId, ORDINARY_BRACKET_CLIFFS, type ScenarioCliffId } from "./scenario-plan-cliff-tables.js";

export type { ScenarioCliffEvaluation, ScenarioCliffId };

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
const hasMedicareAgeFor = (input: TaxReturnInput, params: ReturnTaxParams): boolean =>
  countTaxpayersAtLeastAge(input, 63, params.includesSpouseWages) > 0 ||
  countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages) > 0;

function buildIrmaaSpecs(input: TaxReturnInput, params: ReturnTaxParams): CliffSpec[] {
  return irmaaTiersFor(params.taxYear, nonJointFilingStatus(params), input.mfsLivedApartAllYear === true).map((tier) =>
    tier.inclusive
      ? {
          id: tier.id,
          label: tier.label,
          metric: "irmaa_magi",
          probeKind: "ordinary_income" as const,
          thresholdCents: tier.thresholdCents,
          measure: irmaaMagiFor,
          isTriggered: (res) => irmaaMagiFor(res) >= tier.thresholdCents,
        }
      : gtCliff(tier.id, tier.label, "irmaa_magi", tier.thresholdCents, irmaaMagiFor),
  );
}

function buildCliffSpecs(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  params: ReturnTaxParams,
  includeAllCliffs: boolean,
): CliffSpec[] {
  const specs: CliffSpec[] = [];
  const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? Number.POSITIVE_INFINITY;
  const measureOrdinary = (res: TaxCalculationResult) => ordinaryTaxableIncomeFor(res, ceiling24Cents);
  const currentOrdinaryTaxableCents = measureOrdinary(result);
  let includedNextOrdinary = false;
  for (const meta of ORDINARY_BRACKET_CLIFFS) {
    const thresholdCents = params.federal.ordinaryBrackets[meta.index]?.upToCents;
    if (thresholdCents === undefined || !Number.isFinite(thresholdCents)) continue;
    const isActive = currentOrdinaryTaxableCents > thresholdCents;
    if (includeAllCliffs || isActive || !includedNextOrdinary) {
      specs.push(gtCliff(meta.id, meta.label, "ordinary_taxable_income", thresholdCents, measureOrdinary));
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

  if (includeAllCliffs || hasMedicareAgeFor(input, params)) {
    specs.push(...buildIrmaaSpecs(input, params));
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
  return evaluateCliffSpecs(
    input,
    result,
    buildCliffSpecs(input, result, params, options.includeAllCliffs === true),
    options.baseActiveById,
  );
}

export function evaluateMfsHouseholdCliffs(
  primaryInput: TaxReturnInput,
  primaryResult: TaxCalculationResult,
  spouseInput: TaxReturnInput,
  spouseResult: TaxCalculationResult,
  options: { includeAllCliffs?: boolean; baseActiveById?: ReadonlyMap<ScenarioCliffId, boolean> } = {},
): ScenarioCliffEvaluation[] {
  const primaryCliffs = evaluateReturnCliffs(primaryInput, primaryResult, options);
  const spouseParams = taxParamsFor(spouseInput.taxYear, spouseInput.filingStatus, spouseInput.qualifyingSurvivingSpouse === true);
  if (!hasMedicareAgeFor(spouseInput, spouseParams)) return primaryCliffs;
  const spouseIrmaa = evaluateCliffSpecs(spouseInput, spouseResult, buildIrmaaSpecs(spouseInput, spouseParams), options.baseActiveById);
  const spouseById = new Map(spouseIrmaa.map((c) => [c.id, c]));
  const primaryParams = taxParamsFor(primaryInput.taxYear, primaryInput.filingStatus, primaryInput.qualifyingSurvivingSpouse === true);
  if (!hasMedicareAgeFor(primaryInput, primaryParams)) {
    return [...primaryCliffs.filter((c) => !isIrmaaCliffId(c.id)), ...spouseIrmaa];
  }
  const merged = primaryCliffs.map((cliff) => {
    if (!isIrmaaCliffId(cliff.id)) return cliff;
    const spouseCliff = spouseById.get(cliff.id);
    if (!spouseCliff) return cliff;
    const householdActive = cliff.active || spouseCliff.active;
    const baseActive = options.baseActiveById ? (options.baseActiveById.get(cliff.id) ?? false) : undefined;
    const spouseCloser =
      !householdActive &&
      (spouseCliff.distanceCents < cliff.distanceCents ||
        (spouseCliff.distanceCents === cliff.distanceCents &&
          spouseCliff.additionalIncomeToTriggerCents !== null &&
          (cliff.additionalIncomeToTriggerCents === null ||
            spouseCliff.additionalIncomeToTriggerCents < cliff.additionalIncomeToTriggerCents)));
    const useSpouse = (householdActive && !cliff.active) || spouseCloser;
    return {
      ...cliff,
      active: householdActive,
      ...(useSpouse
        ? {
            currentMetricCents: spouseCliff.currentMetricCents,
            distanceCents: spouseCliff.distanceCents,
            additionalIncomeToTriggerCents: householdActive ? 0 : spouseCliff.additionalIncomeToTriggerCents,
          }
        : {}),
      ...(baseActive !== undefined
        ? { triggeredByScenario: !baseActive && householdActive, resolvedByScenario: baseActive && !householdActive }
        : {}),
    };
  });
  const presentIds = new Set(merged.map((c) => c.id));
  for (const sc of spouseIrmaa) {
    if (!presentIds.has(sc.id)) merged.push(sc);
  }
  return merged;
}
