import { FORM_8962_STATUS_RULES, FORM_8962_YEAR_PARAMS } from "./core/index.js";
import { type LineMath, makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateFederalAdjustedIncome } from "./federal-adjusted-income.js";
import { MAX_FIXED_POINT_ITERATIONS } from "./federal-adjusted-income-fixed-point.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { evaluateForm8962Credits } from "./household-credits.js";
import type { AppliedPtcCoordination, SeHealthInsuranceResult } from "./se-benefits.js";

const CONVERGENCE_TOLERANCE_CENTS = 100;

type Form8962Outcome = NonNullable<ReturnType<typeof evaluateForm8962Credits>["form8962"]>;

interface SeHealthPtcIterationInput {
  specifiedPremiumsCents: number;
  limitCents: number;
  ptcForDeductionCents: (deductionCents: number) => number;
}

interface SeHealthPtcIterationResult {
  converged: boolean;
  iterations: number;
  deductionCents: number;
}

interface SpecifiedPremiumPlan {
  specifiedPremiumsCents: number;
  nonspecifiedPremiumsCents: number;
  nonspecifiedDeductionCents: number;
  regularNonspecifiedCents: number;
  specifiedMonths: number;
  aptcCents: number;
  enteredNetOfAptc: boolean;
}

export function iterateSeHealthPtc({
  specifiedPremiumsCents,
  limitCents,
  ptcForDeductionCents,
}: SeHealthPtcIterationInput): SeHealthPtcIterationResult {
  let deductionCents = Math.max(0, Math.min(limitCents, specifiedPremiumsCents));
  let ptcCents = ptcForDeductionCents(deductionCents);
  let bestFeasibleCents = 0;
  let converged = false;
  let iterations = 0;
  const seen = new Set<number>();
  while (iterations < MAX_FIXED_POINT_ITERATIONS && !seen.has(deductionCents)) {
    seen.add(deductionCents);
    if (sumSafeCents([deductionCents, ptcCents]) <= specifiedPremiumsCents) {
      bestFeasibleCents = Math.max(bestFeasibleCents, deductionCents);
    }
    iterations += 1;
    const nextDeductionCents = Math.min(limitCents, Math.max(0, sumSafeCents([specifiedPremiumsCents, -ptcCents])));
    const nextPtcCents = ptcForDeductionCents(nextDeductionCents);
    converged =
      Math.abs(nextDeductionCents - deductionCents) < CONVERGENCE_TOLERANCE_CENTS &&
      Math.abs(nextPtcCents - ptcCents) < CONVERGENCE_TOLERANCE_CENTS;
    deductionCents = nextDeductionCents;
    ptcCents = nextPtcCents;
  }
  return { converged, iterations, deductionCents: converged ? deductionCents : bestFeasibleCents };
}

function hasUniformFullYearCoverage(input: TaxReturnInput): boolean {
  const form = input.form8962;
  if (!form || form.sharedPolicyAllocations || form.alternativeMarriageYear) return false;
  const { months } = form;
  if (!months || months.length === 0) return form.annual !== undefined;
  const [first] = months;
  return (
    months.length === 12 &&
    months.every((month) => month.enrollmentPremiumsCents === first?.enrollmentPremiumsCents && month.slcspCents === first.slcspCents)
  );
}

function planSpecifiedPremiums(
  input: TaxReturnInput,
  health: SeHealthInsuranceResult,
  exact: Form8962Outcome,
  form8962: Form8962Outcome,
  { line, applyRationalRate }: LineMath,
): SpecifiedPremiumPlan | undefined {
  const premiumsEnteredCents = input.seHealthInsurance?.premiumsPaidCents ?? 0;
  const specifiedMonths = input.seHealthInsurance?.eligibleMonths ?? 12;
  const aptcCents = form8962.totalAptcCents;
  if (exact.totalEnrollmentPremiumsCents <= 0) return undefined;
  if (specifiedMonths < 12 && (aptcCents > 0 || !hasUniformFullYearCoverage(input))) return undefined;
  const enteredNetOfAptc =
    exact.totalAptcCents > 0 && premiumsEnteredCents === sumSafeCents([exact.totalEnrollmentPremiumsCents, -exact.totalAptcCents]);
  if (!enteredNetOfAptc && premiumsEnteredCents < exact.totalEnrollmentPremiumsCents) return undefined;
  if (!enteredNetOfAptc && exact.sharedPolicyAllocationApplied && premiumsEnteredCents !== exact.totalEnrollmentPremiumsCents)
    return undefined;

  const forSpecifiedMonths = (cents: number) => (specifiedMonths < 12 ? applyRationalRate(cents, BigInt(specifiedMonths), 12n) : cents);
  const eligibleRegularCents = forSpecifiedMonths(line(premiumsEnteredCents));
  const enrollmentCents = forSpecifiedMonths(form8962.totalEnrollmentPremiumsCents);
  const specifiedPremiumsCents = enteredNetOfAptc ? enrollmentCents : Math.min(enrollmentCents, eligibleRegularCents);
  const onlyMarketplacePremiums = enteredNetOfAptc || premiumsEnteredCents === exact.totalEnrollmentPremiumsCents;
  const regularNonspecifiedCents = onlyMarketplacePremiums ? 0 : sumSafeCents([eligibleRegularCents, -specifiedPremiumsCents]);
  const nonspecifiedPremiumsCents = sumSafeCents([health.eligiblePremiumsCents, -eligibleRegularCents, regularNonspecifiedCents]);
  return {
    specifiedPremiumsCents,
    nonspecifiedPremiumsCents,
    nonspecifiedDeductionCents: Math.min(nonspecifiedPremiumsCents, health.earnedIncomeLimitCents),
    regularNonspecifiedCents,
    specifiedMonths,
    aptcCents,
    enteredNetOfAptc,
  };
}

function applySpecifiedDeduction(
  health: SeHealthInsuranceResult,
  plan: SpecifiedPremiumPlan,
  specifiedDeductionCents: number,
  repaymentLimitationCents?: number | null,
  outcome?: { status: AppliedPtcCoordination["status"]; iterations: number; ptcCoveredPremiumsCents: number },
): SeHealthInsuranceResult {
  const deductionCents = sumSafeCents([plan.nonspecifiedDeductionCents, specifiedDeductionCents]);
  const ltcDeductionCents = Math.max(0, sumSafeCents([plan.nonspecifiedDeductionCents, -plan.regularNonspecifiedCents]));
  const ptcCoveredPremiumsCents = outcome?.ptcCoveredPremiumsCents ?? 0;
  return {
    ...health,
    deductionCents,
    ...(health.ltcDeductionCents !== undefined && {
      ltcDeductionCents,
      nonLtcDeductionCents: sumSafeCents([deductionCents, -ltcDeductionCents]),
    }),
    excessPremiumsForScheduleACents: Math.max(0, sumSafeCents([health.premiumsPaidCents, -deductionCents, -ptcCoveredPremiumsCents])),
    ptcCoordination: {
      status: outcome?.status ?? "not_converged",
      iterations: outcome?.iterations ?? 0,
      specifiedPremiumsCents: plan.specifiedPremiumsCents,
      specifiedDeductionCents,
      nonspecifiedPremiumsCents: plan.nonspecifiedPremiumsCents,
      nonspecifiedDeductionCents: plan.nonspecifiedDeductionCents,
      ptcCoveredPremiumsCents,
      ...(repaymentLimitationCents !== undefined && { repaymentLimitationCents }),
    },
  };
}

export function calculateCoordinatedAdjustedIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  wagesCents: number,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  unmergedK1CharitableCashCents = 0,
): ReturnType<typeof calculateFederalAdjustedIncome> {
  const adjustedIncomeWith = (evaluationMath: LineMath, health?: SeHealthInsuranceResult) =>
    calculateFederalAdjustedIncome(input, params, evaluationMath, wagesCents, sources, unmergedK1CharitableCashCents, health);
  const form8962With = (adj: ReturnType<typeof calculateFederalAdjustedIncome>, evaluationMath: LineMath) =>
    evaluateForm8962Credits(input, params, adj, sources.taxExemptInterestCents, evaluationMath).form8962;

  const base = adjustedIncomeWith(math);
  const health = base.seHealthInsurance;
  if (!health || health.disallowedReason || !input.form8962) return base;
  const exactMath = makeLineMath("cents");
  const baseForm8962 = form8962With(base, math);
  const exactForm8962 = form8962With(base, exactMath);
  if (!baseForm8962 || !exactForm8962) return base;
  if (
    health.deductionCents <= 0 &&
    (exactForm8962.totalAptcCents <= 0 || exactForm8962.totalAptcCents !== exactForm8962.totalEnrollmentPremiumsCents)
  )
    return base;
  const plan = planSpecifiedPremiums(input, health, exactForm8962, baseForm8962, math);
  if (!plan) return { ...base, seHealthInsurance: { ...health, ptcCoordination: { status: "unresolved" } } };

  const evaluateAt = (specifiedDeductionCents: number, evaluationMath: LineMath, repaymentLimitationCents?: number | null) => {
    const adj = adjustedIncomeWith(
      evaluationMath,
      applySpecifiedDeduction(health, plan, specifiedDeductionCents, repaymentLimitationCents),
    );
    const form8962 = form8962With(adj, evaluationMath) ?? baseForm8962;
    const ptcCents =
      plan.specifiedMonths < 12
        ? evaluationMath.roundRational(BigInt(form8962.totalPtcCents) * BigInt(plan.specifiedMonths), 12n)
        : form8962.totalPtcCents;
    return { adj, form8962, ptcCents };
  };

  const earnedIncomeRoomCents = sumSafeCents([health.earnedIncomeLimitCents, -plan.nonspecifiedDeductionCents]);
  const outOfPocketCents = Math.max(0, sumSafeCents([plan.specifiedPremiumsCents, -plan.aptcCents]));
  const repaymentLimitationCents =
    plan.aptcCents > 0
      ? resolveRepaymentLimitationCents(
          params,
          (limitationCents) =>
            evaluateAt(Math.min(earnedIncomeRoomCents, sumSafeCents([outOfPocketCents, limitationCents])), exactMath).form8962.fplPercent,
        )
      : undefined;
  const repayableAptcCents = repaymentLimitationCents ?? plan.aptcCents;
  const limitCents = Math.min(
    plan.specifiedPremiumsCents,
    earnedIncomeRoomCents,
    sumSafeCents([outOfPocketCents, plan.aptcCents > 0 ? repayableAptcCents : 0]),
  );
  const iteration = iterateSeHealthPtc({
    specifiedPremiumsCents: plan.specifiedPremiumsCents,
    limitCents,
    ptcForDeductionCents: (cents) => evaluateAt(cents, exactMath, repaymentLimitationCents).ptcCents,
  });

  let specifiedDeductionCents = Math.min(limitCents, math.line(iteration.deductionCents));
  let settled = evaluateAt(specifiedDeductionCents, math, repaymentLimitationCents);
  while (specifiedDeductionCents > 0 && sumSafeCents([specifiedDeductionCents, settled.ptcCents]) > plan.specifiedPremiumsCents) {
    specifiedDeductionCents = Math.max(0, sumSafeCents([plan.specifiedPremiumsCents, -settled.ptcCents]));
    settled = evaluateAt(specifiedDeductionCents, math, repaymentLimitationCents);
  }
  const { netPremiumTaxCreditCents, excessAptcRepaymentCents, totalAptcCents } = settled.form8962;
  const deductionForfeitsCredit =
    !settled.form8962.eligible && settled.form8962.fplPercent < 100 && evaluateAt(0, math, repaymentLimitationCents).ptcCents > 0;
  const seHealthInsurance = applySpecifiedDeduction(health, plan, specifiedDeductionCents, repaymentLimitationCents, {
    status: !iteration.converged ? "not_converged" : deductionForfeitsCredit ? "below_poverty_line" : "converged",
    iterations: iteration.iterations,
    ptcCoveredPremiumsCents: sumSafeCents([
      plan.enteredNetOfAptc ? 0 : totalAptcCents,
      netPremiumTaxCreditCents,
      -excessAptcRepaymentCents,
    ]),
  });
  return { ...settled.adj, seHealthInsurance };
}

function resolveRepaymentLimitationCents(
  params: ReturnTaxParams,
  fplPercentAtLimitation: (limitationCents: number) => number,
): number | null {
  const tier = FORM_8962_STATUS_RULES[params.filingStatus].repaymentCapTier;
  const caps = FORM_8962_YEAR_PARAMS[params.taxYear].repaymentCaps?.[tier];
  if (!caps) return null;
  const tests = [
    { belowFplPercent: 200, limitationCents: caps.under200Cents },
    { belowFplPercent: 300, limitationCents: caps.under300Cents },
    { belowFplPercent: 400, limitationCents: caps.under400Cents },
  ];
  return tests.find((test) => fplPercentAtLimitation(test.limitationCents) < test.belowFplPercent)?.limitationCents ?? null;
}
