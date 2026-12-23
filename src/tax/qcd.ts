import { healthGivingParamsFor, type QcdSpouseInput } from "./core/index.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { EngineWarning } from "./guards.js";

interface QcdSpouseResult {
  claimedQcdCents: number;
  splitInterestClaimedCents?: number;
  splitInterestCapCents?: number;
  splitInterestAllowedCents?: number;
  splitInterestDisallowedCents?: number;
  age70HalfOrOlder: boolean;
  annualCapCents: number;
  taxableIraBeforeQcdCents: number;
  tentativeQcdCents: number;
  antiAbuseReductionCents: number;
  excludedQcdCents: number;
  taxableIraAfterQcdCents: number;
  disallowedIneligibleAgeCents: number;
  disallowedOverCapCents: number;
  disallowedOverTaxableIraCents: number;
}

export interface QcdResult {
  annualCapPerTaxpayerCents: number;
  splitInterestCapPerTaxpayerCents: number;
  grossIraDistributionsCents: number;
  claimedQcdCents: number;
  antiAbuseReductionCents: number;
  excludedQcdCents: number;
  taxableIraBeforeQcdCents: number;
  taxableIraAfterQcdCents: number;
  primary: QcdSpouseResult;
  spouse?: QcdSpouseResult;
}

interface QcdDistributionContext {
  grossIraDistributionsCents: number;
  primaryTaxableIraCents: number;
  spouseTaxableIraCents: number;
  primaryCurrentYearDeductibleIraCents?: number;
  spouseCurrentYearDeductibleIraCents?: number;
}

function resolveAge70Half(entry: QcdSpouseInput | undefined, returnAge: number | undefined): boolean {
  if (entry?.age70HalfOrOlder !== undefined) return entry.age70HalfOrOlder;
  return returnAge !== undefined && returnAge >= 71;
}

function evaluateSpouseQcd(
  entry: QcdSpouseInput | undefined,
  age70HalfOrOlder: boolean,
  annualCapCents: number,
  splitInterestCapCents: number,
  taxableIraBeforeQcdCents: number,
  currentYearDeductibleIraCents: number,
  line: LineMath["line"],
): QcdSpouseResult {
  const regularClaimedCents = line(entry?.distributionCents ?? 0);
  const splitInterestClaimedCents = line(entry?.splitInterestDistributionCents ?? 0);
  const splitInterestEligible =
    age70HalfOrOlder && Boolean(entry?.splitInterestElection) && !entry?.priorSplitInterestElectionUsed && splitInterestCapCents > 0;
  const splitInterestAllowedCents = splitInterestEligible ? Math.min(splitInterestClaimedCents, splitInterestCapCents) : 0;
  const splitInterestDisallowedCents = sumSafeCents([splitInterestClaimedCents, -splitInterestAllowedCents]);
  const splitFields =
    splitInterestClaimedCents > 0
      ? { splitInterestClaimedCents, splitInterestCapCents, splitInterestAllowedCents, splitInterestDisallowedCents }
      : {};
  const claimedQcdCents = sumSafeCents([regularClaimedCents, splitInterestAllowedCents]);
  if (!age70HalfOrOlder || claimedQcdCents <= 0) {
    return {
      claimedQcdCents,
      ...splitFields,
      age70HalfOrOlder,
      annualCapCents,
      taxableIraBeforeQcdCents,
      tentativeQcdCents: 0,
      antiAbuseReductionCents: 0,
      excludedQcdCents: 0,
      taxableIraAfterQcdCents: taxableIraBeforeQcdCents,
      disallowedIneligibleAgeCents: age70HalfOrOlder ? 0 : sumSafeCents([regularClaimedCents, splitInterestClaimedCents]),
      disallowedOverCapCents: 0,
      disallowedOverTaxableIraCents: 0,
    };
  }
  const cappedByAnnual = Math.min(claimedQcdCents, annualCapCents);
  const disallowedOverCapCents = Math.max(0, sumSafeCents([claimedQcdCents, -cappedByAnnual]));
  const tentativeQcdCents = Math.min(cappedByAnnual, Math.max(0, taxableIraBeforeQcdCents));
  const disallowedOverTaxableIraCents = Math.max(0, sumSafeCents([cappedByAnnual, -tentativeQcdCents]));
  const post70HalfDeductiblePool = Math.max(
    0,
    sumSafeCents([
      line(entry?.postAge70HalfDeductibleIraCents ?? 0),
      currentYearDeductibleIraCents,
      -line(entry?.priorReducedQcdCents ?? 0),
    ]),
  );
  const antiAbuseReductionCents = Math.min(tentativeQcdCents, post70HalfDeductiblePool);
  const excludedQcdCents = sumSafeCents([tentativeQcdCents, -antiAbuseReductionCents]);
  const taxableIraAfterQcdCents = sumSafeCents([taxableIraBeforeQcdCents, -excludedQcdCents]);
  return {
    claimedQcdCents,
    ...splitFields,
    age70HalfOrOlder,
    annualCapCents,
    taxableIraBeforeQcdCents,
    tentativeQcdCents,
    antiAbuseReductionCents,
    excludedQcdCents,
    taxableIraAfterQcdCents,
    disallowedIneligibleAgeCents: 0,
    disallowedOverCapCents,
    disallowedOverTaxableIraCents,
  };
}

export function calculateQcd(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  dist: QcdDistributionContext,
  math: LineMath,
): { result: QcdResult; warnings: EngineWarning[] } | undefined {
  const qcdInput = input.qcd;
  if (!qcdInput) return undefined;
  const { line } = math;
  const annualCapCents = individualBreaksParamsFor(params.taxYear).qcdAnnualCapCents;
  const splitInterestCapCents = healthGivingParamsFor(params.taxYear).qcdSplitInterestCapCents;
  const warnings: EngineWarning[] = [];

  const primaryAge70Half = resolveAge70Half(qcdInput.primary, input.primaryAge);
  const primary = evaluateSpouseQcd(
    qcdInput.primary,
    primaryAge70Half,
    annualCapCents,
    splitInterestCapCents,
    dist.primaryTaxableIraCents,
    dist.primaryCurrentYearDeductibleIraCents ?? 0,
    line,
  );

  let spouse: QcdSpouseResult | undefined;
  if (params.includesSpouseWages && qcdInput.spouse) {
    const spouseAge70Half = resolveAge70Half(qcdInput.spouse, input.spouseAge);
    spouse = evaluateSpouseQcd(
      qcdInput.spouse,
      spouseAge70Half,
      annualCapCents,
      splitInterestCapCents,
      dist.spouseTaxableIraCents,
      dist.spouseCurrentYearDeductibleIraCents ?? 0,
      line,
    );
  } else if (
    !params.includesSpouseWages &&
    qcdInput.spouse &&
    (qcdInput.spouse.distributionCents > 0 || (qcdInput.spouse.splitInterestDistributionCents ?? 0) > 0)
  ) {
    warnings.push({
      code: "QCD_SPOUSE_IGNORED_NON_JOINT",
      message: "Spouse qualified charitable distributions apply only on a married filing jointly return and were excluded.",
    });
  }

  const claimedQcdCents = sumSafeCents([primary.claimedQcdCents, spouse?.claimedQcdCents ?? 0]);
  const antiAbuseReductionCents = sumSafeCents([primary.antiAbuseReductionCents, spouse?.antiAbuseReductionCents ?? 0]);
  const excludedQcdCents = sumSafeCents([primary.excludedQcdCents, spouse?.excludedQcdCents ?? 0]);
  const taxableIraBeforeQcdCents = sumSafeCents([dist.primaryTaxableIraCents, dist.spouseTaxableIraCents]);
  const taxableIraAfterQcdCents = sumSafeCents([taxableIraBeforeQcdCents, -excludedQcdCents]);
  const ineligibleAgeCents = sumSafeCents([primary.disallowedIneligibleAgeCents, spouse?.disallowedIneligibleAgeCents ?? 0]);
  const overCapCents = sumSafeCents([primary.disallowedOverCapCents, spouse?.disallowedOverCapCents ?? 0]);

  if (ineligibleAgeCents > 0) {
    warnings.push({
      code: "QCD_INELIGIBLE_AGE",
      message: `Qualified charitable distribution of ${formatUsd(ineligibleAgeCents)} was not excluded because IRC section 408(d)(8) requires the IRA owner to be age 70.5 or older on the distribution date.`,
    });
  }
  if (overCapCents > 0) {
    warnings.push({
      code: "QCD_OVER_ANNUAL_CAP",
      message: `Qualified charitable distributions exceed the ${params.taxYear} per-taxpayer annual limit of ${formatUsd(annualCapCents)} by ${formatUsd(overCapCents)}.`,
    });
  }
  if (antiAbuseReductionCents > 0) {
    warnings.push({
      code: "QCD_ANTI_ABUSE_REDUCTION",
      message: `Qualified charitable distribution exclusion was reduced by ${formatUsd(antiAbuseReductionCents)} under IRC section 408(d)(8)(A) due to deductible traditional IRA contributions made for tax years in which the IRA owner was age 70.5 or older at year-end.`,
    });
  }

  const splitDisallowedCents = sumSafeCents([primary.splitInterestDisallowedCents ?? 0, spouse?.splitInterestDisallowedCents ?? 0]);
  if (splitDisallowedCents > 0) {
    warnings.push({
      code: "QCD_SPLIT_INTEREST_LIMITED",
      message: `Split-interest QCD amount of ${formatUsd(splitDisallowedCents)} was disallowed under IRC section 408(d)(8)(F) (2023+ one-time lifetime election cap ${formatUsd(splitInterestCapCents)}).`,
    });
  }

  return {
    result: {
      annualCapPerTaxpayerCents: annualCapCents,
      splitInterestCapPerTaxpayerCents: splitInterestCapCents,
      grossIraDistributionsCents: dist.grossIraDistributionsCents,
      claimedQcdCents,
      antiAbuseReductionCents,
      excludedQcdCents,
      taxableIraBeforeQcdCents,
      taxableIraAfterQcdCents,
      primary,
      ...(spouse && { spouse }),
    },
    warnings,
  };
}

export function applyQcdScheduleAGuard(
  input: TaxReturnInput,
  qcd: QcdResult | undefined,
  math: LineMath,
): { input: TaxReturnInput; warnings: EngineWarning[] } {
  if (!qcd || qcd.excludedQcdCents <= 0) return { input, warnings: [] };
  const rawScheduleACash = math.line(input.scheduleA?.charitableCashCents ?? 0);
  const rawObbbCash = math.line(input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0);
  if (rawScheduleACash <= 0 && rawObbbCash <= 0) return { input, warnings: [] };
  const warnings: EngineWarning[] = [];
  if (input.qcd?.charitableCashIncludesQcd === false) {
    warnings.push({
      code: "QCD_NO_SCHEDULE_A_DOUBLE_COUNT",
      message: `Ensure the ${formatUsd(qcd.excludedQcdCents)} qualified charitable distribution excluded from Form 1040 line 4b is not also included in Schedule A charitable contributions.`,
    });
    return { input, warnings };
  }
  const adjustedScheduleA =
    input.scheduleA && rawScheduleACash > 0
      ? { ...input.scheduleA, charitableCashCents: Math.max(0, sumSafeCents([rawScheduleACash, -qcd.excludedQcdCents])) }
      : input.scheduleA;
  const adjustedObbb =
    input.obbbDeductions && rawObbbCash > 0
      ? { ...input.obbbDeductions, nonItemizerCharitableCashCents: Math.max(0, sumSafeCents([rawObbbCash, -qcd.excludedQcdCents])) }
      : input.obbbDeductions;
  const nextInput: TaxReturnInput = {
    ...input,
    ...(adjustedScheduleA && { scheduleA: adjustedScheduleA }),
    ...(adjustedObbb && { obbbDeductions: adjustedObbb }),
  };
  warnings.push({
    code: "QCD_EXCLUDED_FROM_SCHEDULE_A",
    message: `Removed up to ${formatUsd(qcd.excludedQcdCents)} of excluded QCD from charitable cash deductions so it is not double-counted under IRC section 408(d)(8)(E). If those cash gifts were separate from the QCD, set charitableCashIncludesQcd to false.`,
  });
  return { input: nextInput, warnings };
}
