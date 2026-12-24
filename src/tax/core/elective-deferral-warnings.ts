import type { EngineWarning, WarningTarget } from "./engine-warning.js";
import { formatUsd } from "./money.js";
import type { TaxYear } from "./schemas.js";

interface ExcessDeferralWarningInput {
  owner: "primary" | "spouse";
  taxYear: TaxYear;
  hasSepOrSimple: boolean;
  rothDeferralsCents: number;
  pretaxDeferralsCents: number;
  totalDeferralsCents: number;
  section501c18dDeferralsCents: number;
  maxSimplePlanDeferralsCents: number;
  rawSimpleExcessCents: number;
  rawExcessCents: number;
  rawDesignatedRothExcessCents: number;
  rawSection501c18dExcessCents: number;
  rawRothExcessCents: number;
  rawSimpleBinding: boolean;
  rawPretaxExcessCents: number;
  effectiveLimitCents: number;
  effectiveSimpleLimitCents: number;
  simpleApplicableCombinedLimitCents: number;
  taxableExcessAddBackCents: number;
  isMultiEmployer: boolean;
  employerCount: number;
  deadline: string;
  note403b: string;
  target: WarningTarget;
}

export function excessDeferralWarnings(input: ExcessDeferralWarningInput): EngineWarning[] {
  const {
    owner,
    taxYear,
    hasSepOrSimple,
    rothDeferralsCents,
    pretaxDeferralsCents,
    totalDeferralsCents,
    section501c18dDeferralsCents,
    maxSimplePlanDeferralsCents,
    rawSimpleExcessCents,
    rawExcessCents,
    rawDesignatedRothExcessCents,
    rawSection501c18dExcessCents,
    rawRothExcessCents,
    rawSimpleBinding,
    rawPretaxExcessCents,
    effectiveLimitCents,
    effectiveSimpleLimitCents,
    simpleApplicableCombinedLimitCents,
    taxableExcessAddBackCents,
    isMultiEmployer,
    employerCount,
    deadline,
    note403b,
    target,
  } = input;
  const planNote =
    hasSepOrSimple && taxYear >= 2023
      ? " Box 12 codes F and S are assumed pre-tax. Check for Roth SEP or SIMPLE amounts already included in Box 1 before using line 1h."
      : "";
  const allocationNote =
    rothDeferralsCents > 0 && pretaxDeferralsCents > 0
      ? " This estimate allocates excess to section 501(c)(18)(D) and pre-tax contributions first. Confirm the allocation with your plans before filing. Roth corrections already included in wages must be excluded from line 1h."
      : "";
  const secure2SimpleNote =
    taxYear >= 2024 && rawSimpleExcessCents > 0 && maxSimplePlanDeferralsCents <= simpleApplicableCombinedLimitCents
      ? ` Under SECURE 2.0 §117, eligible small employers (25 or fewer employees, or 26-100 employees meeting enhanced contribution rules) may qualify for a higher SIMPLE IRA limit (${formatUsd(simpleApplicableCombinedLimitCents)}); verify employer size with your plan administrator.`
      : "";
  if (rawPretaxExcessCents === 0 && rawDesignatedRothExcessCents > 0 && rawSection501c18dExcessCents === 0) {
    return [
      {
        code: "EXCESS_402G_ROTH_ONLY",
        message: `${owner} designated Roth elective deferrals (${formatUsd(rothDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawDesignatedRothExcessCents)}. No amount is added to Form 1040 line 1h because Roth deferrals are already included in W-2 Box 1 wages. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target,
      },
    ];
  }
  if (rawPretaxExcessCents === 0 && rawSection501c18dExcessCents > 0 && rawDesignatedRothExcessCents === 0) {
    return [
      {
        code: "EXCESS_402G_SECTION501C18D_ONLY",
        message: `${owner} combined W-2 Box 12 §402(g) elective deferrals (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Under the Code H-first allocation, ${formatUsd(rawSection501c18dExcessCents)} of section 501(c)(18)(D) deferrals (${formatUsd(section501c18dDeferralsCents)}) is treated as excess. No amount is added to Form 1040 line 1h because section 501(c)(18)(D) deferrals are already included in W-2 Box 1 wages; the excess reduces the Schedule 1 line 24f deduction. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target,
      },
    ];
  }
  if (rawPretaxExcessCents === 0 && rawRothExcessCents > 0) {
    return [
      {
        code: "EXCESS_402G_INCLUDED_IN_WAGES",
        message: `${owner} designated Roth and section 501(c)(18)(D) elective deferrals (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawRothExcessCents)}. No amount is added to Form 1040 line 1h because those deferrals are already included in W-2 Box 1 wages. Request a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}`,
        target,
      },
    ];
  }
  if (rawSimpleBinding) {
    const code = isMultiEmployer ? "EXCESS_SIMPLE_IRA_CROSS_EMPLOYER" : "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER";
    const scope = isMultiEmployer ? `for at least one of ${employerCount} employers` : "from one employer";
    const remedy = isMultiEmployer
      ? `Request a corrective distribution by ${deadline} under IRC §402(g)(2) to avoid double taxation.`
      : `Contact your employer plan administrator for a corrective distribution by ${deadline} under IRC §402(g)(2).`;
    return [
      {
        code,
        message: `${owner} W-2 Box 12 Code S SIMPLE IRA deferrals ${scope} (${formatUsd(maxSimplePlanDeferralsCents)}) exceed the ${taxYear} IRC §408(p)(2)(E) SIMPLE IRA limit (${formatUsd(effectiveSimpleLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. ${remedy}${note403b}${allocationNote}${planNote}${secure2SimpleNote}`,
        target,
      },
    ];
  }
  const code = isMultiEmployer ? "EXCESS_402G_CROSS_EMPLOYER" : "EXCESS_402G_SINGLE_EMPLOYER";
  const message = isMultiEmployer
    ? `${owner} combined W-2 Box 12 elective deferrals across ${employerCount} employers (${formatUsd(totalDeferralsCents)}) exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Request a corrective distribution by ${deadline} under IRC §402(g)(2) to avoid double taxation.${note403b}${allocationNote}${planNote}${secure2SimpleNote}`
    : `${owner} W-2 Box 12 elective deferrals (${formatUsd(totalDeferralsCents)}) from one employer exceed the ${taxYear} IRC §402(g) limit (${formatUsd(effectiveLimitCents)}) by ${formatUsd(rawExcessCents)}. Pre-tax excess of ${formatUsd(taxableExcessAddBackCents)} is added to Form 1040 line 1h. Contact your employer plan administrator for a corrective distribution by ${deadline} under IRC §402(g)(2).${note403b}${allocationNote}${planNote}${secure2SimpleNote}`;
  return [{ code, message, target }];
}
