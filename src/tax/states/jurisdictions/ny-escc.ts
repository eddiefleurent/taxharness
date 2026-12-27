import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn, isQss } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const NY_ESCC_PHASE_START: Record<FilingStatus, number> = { single: d(75_000), hoh: d(75_000), mfj: d(110_000), mfs: d(55_000) };
const BAND_CENTS = d(1_000);

function qualifyingChildAges(input: TaxReturnInput): (number | undefined)[] {
  const ages: (number | undefined)[] = [];
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    if (dep.tin === "none" || dep.meetsCitizenshipRequirement === false) continue;
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : sumSafeCents([input.taxYear, -dep.eicDetails.birthYear]));
    const eligible = age !== undefined ? age >= 0 && age < 17 && dep.qualifyingChildUnder17 !== false : dep.qualifyingChildUnder17 === true;
    if (eligible) ages.push(age);
  }
  return ages;
}

const isUnder4 = (age: number | undefined): boolean => age !== undefined && age < 4;

function expandedCreditCents(taxYear: number, ages: readonly (number | undefined)[], agiCents: number, thresholdCents: number): number {
  const olderChildCents = taxYear >= 2026 ? d(500) : d(330);
  const baseCents = sumSafeCents(ages.map((age) => (isUnder4(age) ? d(1_000) : olderChildCents)));
  const flooredAgiCents = Math.floor(Math.max(0, agiCents) / BAND_CENTS) * BAND_CENTS;
  const bands = Math.max(0, flooredAgiCents - thresholdCents) / BAND_CENTS;
  return Math.max(0, sumSafeCents([baseCents, -bands * 1_650]));
}

function additionalChildCreditCents(remainingCents: number, children: number, federal: StateFederalContext, math: LineMath): number {
  const schedule8812 = federal.schedule8812;
  const earnedCents = schedule8812?.earnedIncomeCents ?? federal.eicEarnedIncomeCents ?? 0;
  const earnedLimitCents = math.applyRationalRate(Math.max(0, sumSafeCents([earnedCents, -d(3_000)])), 15n, 100n);
  const payrollLimitCents = children >= 3 ? (schedule8812?.payrollTaxOverCreditsCents ?? 0) : 0;
  return Math.min(remainingCents, Math.max(earnedLimitCents, payrollLimitCents));
}

function it213CreditCents(
  taxYear: number,
  ages: readonly (number | undefined)[],
  federal: StateFederalContext,
  thresholdCents: number,
  math: LineMath,
): number {
  const children = ages.length;
  const creditedChildren = taxYear === 2022 ? ages.filter((age) => !isUnder4(age)).length : children;
  const excessCents = Math.max(0, sumSafeCents([federal.agiCents, -thresholdCents]));
  const perChildCents = excessCents > 0 ? 0 : creditedChildren * d(100);
  const federalClaimedCents = sumSafeCents([federal.childTaxCreditAndOdcCents, federal.additionalChildTaxCreditCents]);
  if (federalClaimedCents <= 0) return perChildCents;
  const worksheetCents = Math.max(0, sumSafeCents([children * d(1_000), -Math.ceil(excessCents / BAND_CENTS) * d(50)]));
  const taxLimitCents = federal.schedule8812?.taxLimitCents ?? 0;
  const childCreditCents = Math.min(worksheetCents, taxLimitCents);
  const remainingCents = sumSafeCents([worksheetCents, -childCreditCents]);
  const totalCents = sumSafeCents([childCreditCents, additionalChildCreditCents(remainingCents, children, federal, math)]);
  const attributableCents = taxYear === 2022 ? math.applyRationalRate(totalCents, 1n, BigInt(children)) * creditedChildren : totalCents;
  return Math.max(perChildCents, math.applyRationalRate(attributableCents, 33n, 100n));
}

export function nyEsccCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (input.primaryClaimable === true || (isJointSpouseReturn(input) && input.spouseClaimable === true)) return 0;
  const ages = qualifyingChildAges(input);
  if (ages.length === 0) return 0;
  const thresholdCents = isQss(input) ? d(75_000) : NY_ESCC_PHASE_START[input.filingStatus];
  return input.taxYear >= 2025
    ? expandedCreditCents(input.taxYear, ages, federal.agiCents, thresholdCents)
    : it213CreditCents(input.taxYear, ages, federal, thresholdCents, math);
}
