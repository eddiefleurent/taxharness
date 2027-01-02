import { d } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { StateFederalContext } from "./types.js";

export function excludedDependentCareBenefitsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  expensesCents: number,
  earnedLimitCents: number,
  math: LineMath,
): number {
  if (federal.form2441ExcludedEmployerBenefitsCents !== undefined) {
    return Math.max(0, math.line(federal.form2441ExcludedEmployerBenefitsCents));
  }
  const rawBenefits = sumSafeCents([
    math.line(input.employerDependentCareBenefitsCents),
    math.line(
      sumSafeCents(
        input.w2s.map((w) =>
          Math.max(0, sumSafeCents([w.box10DependentCareBenefitsCents ?? 0, -(w.dependentCareBenefitsIncludedInBox1Cents ?? 0)])),
        ),
      ),
    ),
  ]);
  if (rawBenefits <= 0) return 0;
  const isMfs = input.filingStatus === "mfs" && !input.dependentCareMfsException;
  const exclLimit = input.taxYear >= 2026 ? (isMfs ? d(3_750) : d(7_500)) : isMfs ? d(2_500) : d(5_000);
  return Math.min(rawBenefits, expensesCents, exclLimit, earnedLimitCents);
}

export function preObbbaDependentCareExclusionLimitCents(input: TaxReturnInput): number {
  if (input.taxYear < 2026) return Number.POSITIVE_INFINITY;
  return input.filingStatus === "mfs" && !input.dependentCareMfsException ? d(2_500) : d(5_000);
}

export function preObbbaDependentCareAdditionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const excludedCents = Math.max(0, math.line(federal.form2441ExcludedEmployerBenefitsCents ?? 0));
  return sumSafeCents([excludedCents, -Math.min(excludedCents, preObbbaDependentCareExclusionLimitCents(input))]);
}

function form2441QualifyingPersons(input: TaxReturnInput): number {
  if (input.dependentCareQualifyingPersons !== undefined) return input.dependentCareQualifyingPersons;
  let count = 0;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    const age = dep.age ?? (dep.eicDetails?.birthYear !== undefined ? input.taxYear - dep.eicDetails.birthYear : undefined);
    if (disabled || (age !== undefined && age < 13)) count += 1;
  }
  if (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true && input.spouseIncapableOfSelfCare === true) {
    count += 1;
  }
  return count;
}

export function preObbbaForm2441EligibleExpensesCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (input.taxYear < 2026 || preObbbaDependentCareAdditionCents(input, federal, math) <= 0) {
    return Math.max(0, federal.form2441EligibleExpensesCents ?? 0);
  }
  if (input.filingStatus === "mfs" && !input.dependentCareMfsException) return 0;
  const qualifyingPersons = form2441QualifyingPersons(input);
  const dollarLimitCents = qualifyingPersons >= 2 ? d(6_000) : qualifyingPersons === 1 ? d(3_000) : 0;
  const qualifyingExpensesCents = math.line(input.dependentCareExpensesCents);
  if (dollarLimitCents <= 0 || qualifyingExpensesCents <= 0) return 0;
  const earnedIncomeLimitCents = federal.form2441EarnedIncomeLimitCents ?? Number.MAX_SAFE_INTEGER;
  const excludedCents = Math.min(
    excludedDependentCareBenefitsCents(input, federal, qualifyingExpensesCents, earnedIncomeLimitCents, math),
    preObbbaDependentCareExclusionLimitCents(input),
  );
  const reducedDollarLimitCents = Math.max(0, sumSafeCents([dollarLimitCents, -excludedCents]));
  return Math.max(0, Math.min(sumSafeCents([qualifyingExpensesCents, -excludedCents]), reducedDollarLimitCents, earnedIncomeLimitCents));
}
