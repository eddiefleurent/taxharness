import { computeForm2441RatePercent, d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import type { StateFederalContext } from "../types.js";
import { caCdccMultiplierPercent } from "./ca-helpers.js";
import { caSourcedEarnedIncomeCents } from "./ca-nr-credits.js";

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

function californiaRatePercent(input: TaxReturnInput, federal: StateFederalContext): number {
  if (input.taxYear < 2026) return federal.form2441CreditRatePercent ?? 0;
  return computeForm2441RatePercent(federal.agiCents, taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus]);
}

export function caChildCareCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  californiaEarnedIncomeCents = Number.MAX_SAFE_INTEGER,
): number {
  const eligibleCents = Math.max(0, Math.min(preObbbaForm2441EligibleExpensesCents(input, federal, math), californiaEarnedIncomeCents));
  const line8Cents = math.applyRationalRate(eligibleCents, BigInt(californiaRatePercent(input, federal)), 100n);
  return math.applyRationalRate(line8Cents, caCdccMultiplierPercent(federal.agiCents), 100n);
}

export function caNonresidentCareEarnedIncomeCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  includesSpouse: boolean,
  math: LineMath,
  prorate: (amountCents: number) => number,
): number {
  const ownerEarnedCents = (owner: "primary" | "spouse", profitCents: number, halfSeTaxCents: number, deemedMonths: number): number => {
    if (deemedMonths > 0) return Number.MAX_SAFE_INTEGER;
    const w2s = input.w2s.filter((w2) => w2.owner === owner);
    const wagesCents = math.line(sumSafeCents(w2s.map((w2) => w2.box1WagesCents)));
    return caSourcedEarnedIncomeCents(w2s, wagesCents, sumSafeCents([wagesCents, profitCents, -halfSeTaxCents]), prorate);
  };
  const primaryCents = ownerEarnedCents(
    "primary",
    federal.primarySeProfitCents ?? 0,
    federal.primaryDeductibleHalfSeTaxCents ?? 0,
    input.dependentCarePrimaryStudentOrDisabledMonths,
  );
  if (!includesSpouse) return primaryCents;
  return Math.min(
    primaryCents,
    ownerEarnedCents(
      "spouse",
      federal.spouseSeProfitCents ?? 0,
      federal.spouseDeductibleHalfSeTaxCents ?? 0,
      input.dependentCareSpouseStudentOrDisabledMonths,
    ),
  );
}
