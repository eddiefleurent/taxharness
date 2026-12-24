import type { EngineWarning } from "./core/engine-warning.js";
import { capLtcPremiumsCents, catchUpLimitForAge, ownerW2ElectiveDeferralsCents } from "./core/index.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";

interface OwnerSeEarnings {
  profitCents: number;
  deductibleHalfSeTaxCents: number;
}

interface SeEarningsSnapshot {
  primary: OwnerSeEarnings;
  spouse: OwnerSeEarnings;
  totalProfitCents: number;
  totalDeductibleHalfSeTaxCents: number;
}

export function buildSeEarningsSnapshot(
  profits: {
    primarySeProfitCents: number;
    spouseSeProfitCents: number;
    primaryFarmProfitCents?: number;
    spouseFarmProfitCents?: number;
    primaryK1SeEarningsCents?: number;
    spouseK1SeEarningsCents?: number;
  },
  se: { primaryDeductibleHalfSeTaxCents: number; spouseDeductibleHalfSeTaxCents: number },
  includesSpouseWages: boolean,
): SeEarningsSnapshot {
  const primary: OwnerSeEarnings = {
    profitCents: sumSafeCents([profits.primarySeProfitCents, profits.primaryFarmProfitCents ?? 0, profits.primaryK1SeEarningsCents ?? 0]),
    deductibleHalfSeTaxCents: se.primaryDeductibleHalfSeTaxCents,
  };
  const spouse: OwnerSeEarnings = includesSpouseWages
    ? {
        profitCents: sumSafeCents([profits.spouseSeProfitCents, profits.spouseFarmProfitCents ?? 0, profits.spouseK1SeEarningsCents ?? 0]),
        deductibleHalfSeTaxCents: se.spouseDeductibleHalfSeTaxCents,
      }
    : { profitCents: 0, deductibleHalfSeTaxCents: 0 };
  return {
    primary,
    spouse,
    totalProfitCents: sumSafeCents([primary.profitCents, spouse.profitCents]),
    totalDeductibleHalfSeTaxCents: sumSafeCents([primary.deductibleHalfSeTaxCents, spouse.deductibleHalfSeTaxCents]),
  };
}

export interface SeRetirementResult {
  planType: "sep_ira" | "solo_401k";
  owner: "primary" | "spouse";
  netAdjustedSeEarningsCents: number;
  section415cLimitCents: number;
  electiveDeferral402gLimitCents: number;
  catchUpLimitCents: number;
  w2ElectiveDeferralsCents: number;
  allowedEmployeeDeferralCents: number;
  catchUpDeferralCents: number;
  employerContributionCapCents: number;
  allowedEmployerContributionCents: number;
  deductionCents: number;
  excessContributionCents: number;
}

export interface AppliedPtcCoordination {
  status: "converged" | "not_converged" | "below_poverty_line";
  iterations: number;
  specifiedPremiumsCents: number;
  specifiedDeductionCents: number;
  nonspecifiedPremiumsCents: number;
  nonspecifiedDeductionCents: number;
  ptcCoveredPremiumsCents: number;
  repaymentLimitationCents?: number | null;
}

export interface SeHealthInsuranceResult {
  owner: "primary" | "spouse";
  ownerSeProfitCents: number;
  ownerHalfSeTaxCents: number;
  premiumsPaidCents: number;
  ltcPremiumsEnteredCents?: number;
  ltcEligibleCapCents?: number;
  ltcAllowedCents?: number;
  ltcDeductionCents?: number;
  nonLtcDeductionCents?: number;
  eligiblePremiumsCents: number;
  earnedIncomeLimitCents: number;
  deductionCents: number;
  excessPremiumsForScheduleACents: number;
  disallowedReason?: "employer_subsidized_plan" | "no_eligible_months" | "no_net_se_earnings";
  ptcCoordination?: AppliedPtcCoordination | { status: "unresolved" };
}

export function appliedPtcCoordination(health: SeHealthInsuranceResult | undefined): AppliedPtcCoordination | undefined {
  const coordination = health?.ptcCoordination;
  return coordination && coordination.status !== "unresolved" ? coordination : undefined;
}

export function form7206DeductionCents(health: SeHealthInsuranceResult | undefined): number {
  return appliedPtcCoordination(health)?.nonspecifiedDeductionCents ?? health?.deductionCents ?? 0;
}

export function seHealthMedicalExpenseReductionCents(health: SeHealthInsuranceResult | undefined): number {
  const nonLtcDeductionCents = health?.nonLtcDeductionCents ?? health?.deductionCents ?? 0;
  return Math.max(0, sumSafeCents([nonLtcDeductionCents, appliedPtcCoordination(health)?.ptcCoveredPremiumsCents ?? 0]));
}

function ownerSeProfitAndHalfTax(
  owner: "primary" | "spouse",
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
): { profitCents: number; halfSeTaxCents: number } {
  if (owner === "primary") {
    return { profitCents: se.primary.profitCents, halfSeTaxCents: se.primary.deductibleHalfSeTaxCents };
  }
  if (!params.includesSpouseWages) {
    return { profitCents: 0, halfSeTaxCents: 0 };
  }
  return { profitCents: se.spouse.profitCents, halfSeTaxCents: se.spouse.deductibleHalfSeTaxCents };
}

export function calculateSeRetirementDeduction(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
  { line, applyRationalRate }: LineMath,
): SeRetirementResult | undefined {
  const plan = input.seRetirement;
  if (!plan) return undefined;
  const owner = plan.owner ?? input.scheduleCOwner;
  const yearLimits = individualBreaksParamsFor(params.taxYear).seRetirement;
  const { profitCents, halfSeTaxCents } = ownerSeProfitAndHalfTax(owner, params, se);
  const netAdjustedSeEarningsCents = Math.max(0, sumSafeCents([profitCents, -halfSeTaxCents]));
  const requestedEmployerCents = line(plan.employerContributionCents);
  const requestedEmployeeCents = line(plan.employeeDeferralCents);
  const employerRateCapCents = applyRationalRate(netAdjustedSeEarningsCents, 1n, 5n);

  if (plan.planType === "sep_ira") {
    const employerContributionCapCents = Math.min(employerRateCapCents, yearLimits.section415cLimitCents);
    const allowedEmployerContributionCents = Math.min(requestedEmployerCents, employerContributionCapCents);
    const excessContributionCents = Math.max(
      0,
      sumSafeCents([requestedEmployerCents, requestedEmployeeCents, -allowedEmployerContributionCents]),
    );
    return {
      planType: "sep_ira",
      owner,
      netAdjustedSeEarningsCents,
      section415cLimitCents: yearLimits.section415cLimitCents,
      electiveDeferral402gLimitCents: 0,
      catchUpLimitCents: 0,
      w2ElectiveDeferralsCents: 0,
      allowedEmployeeDeferralCents: 0,
      catchUpDeferralCents: 0,
      employerContributionCapCents,
      allowedEmployerContributionCents,
      deductionCents: allowedEmployerContributionCents,
      excessContributionCents,
    };
  }

  const ownerAge = owner === "primary" ? input.primaryAge : input.spouseAge;
  const catchUpLimitCents = catchUpLimitForAge(ownerAge, yearLimits.catchUp50PlusCents, yearLimits.superCatchUp60To63Cents);
  const w2ElectiveDeferralsCents = line(ownerW2ElectiveDeferralsCents(input.w2s, owner));
  const combinedElectiveCeilingCents = sumSafeCents([yearLimits.electiveDeferral402gCents, catchUpLimitCents]);
  const remainingElectiveRoomCents = Math.max(0, sumSafeCents([combinedElectiveCeilingCents, -w2ElectiveDeferralsCents]));
  const maxEmployeeDeferralCents = Math.min(netAdjustedSeEarningsCents, remainingElectiveRoomCents);
  const allowedEmployeeDeferralCents = Math.min(requestedEmployeeCents, maxEmployeeDeferralCents);
  const remainingRegular402gRoomCents = Math.max(0, sumSafeCents([yearLimits.electiveDeferral402gCents, -w2ElectiveDeferralsCents]));
  const regularEmployeeDeferralCents = Math.min(allowedEmployeeDeferralCents, remainingRegular402gRoomCents);
  const catchUpDeferralCents = sumSafeCents([allowedEmployeeDeferralCents, -regularEmployeeDeferralCents]);
  const remaining415cCents = Math.max(0, sumSafeCents([yearLimits.section415cLimitCents, -regularEmployeeDeferralCents]));
  const remainingCompRoomCents = Math.max(0, sumSafeCents([netAdjustedSeEarningsCents, -allowedEmployeeDeferralCents]));
  const employerContributionCapCents = Math.min(employerRateCapCents, remaining415cCents, remainingCompRoomCents);
  const allowedEmployerContributionCents = Math.min(requestedEmployerCents, employerContributionCapCents);
  const deductionCents = sumSafeCents([allowedEmployeeDeferralCents, allowedEmployerContributionCents]);
  const excessContributionCents = Math.max(0, sumSafeCents([requestedEmployeeCents, requestedEmployerCents, -deductionCents]));
  return {
    planType: "solo_401k",
    owner,
    netAdjustedSeEarningsCents,
    section415cLimitCents: yearLimits.section415cLimitCents,
    electiveDeferral402gLimitCents: yearLimits.electiveDeferral402gCents,
    catchUpLimitCents,
    w2ElectiveDeferralsCents,
    allowedEmployeeDeferralCents,
    catchUpDeferralCents,
    employerContributionCapCents,
    allowedEmployerContributionCents,
    deductionCents,
    excessContributionCents,
  };
}

export function calculateSeHealthInsuranceDeduction(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
  seRetirement: SeRetirementResult | undefined,
  { line, applyRationalRate }: LineMath,
): SeHealthInsuranceResult | undefined {
  const health = input.seHealthInsurance;
  if (!health) return undefined;
  const owner = health.owner ?? input.scheduleCOwner;
  const regularPremiumsCents = line(health.premiumsPaidCents);
  const ltcEnteredCents = line(health.ltcPremiumsPaidCents ?? 0);
  const ltcAge = health.ltcInsuredAge ?? (owner === "primary" ? input.primaryAge : input.spouseAge);
  const ltcCap = capLtcPremiumsCents(ltcEnteredCents, ltcAge, params.taxYear, true, 0);
  const premiumsPaidCents = sumSafeCents([regularPremiumsCents, ltcCap.allowedCents]);
  const ltcFields =
    ltcEnteredCents > 0
      ? { ltcPremiumsEnteredCents: ltcEnteredCents, ltcEligibleCapCents: ltcCap.annualCapCents, ltcAllowedCents: ltcCap.allowedCents }
      : {};
  const { profitCents, halfSeTaxCents } = ownerSeProfitAndHalfTax(owner, params, se);
  const ownerSeFields = { ownerSeProfitCents: profitCents, ownerHalfSeTaxCents: halfSeTaxCents };
  const ownerSeRetirementCents = seRetirement && seRetirement.owner === owner ? seRetirement.deductionCents : 0;
  const earnedIncomeLimitCents = Math.max(0, sumSafeCents([profitCents, -halfSeTaxCents, -ownerSeRetirementCents]));

  if (health.employerSubsidizedPlanEligible) {
    return {
      owner,
      ...ownerSeFields,
      premiumsPaidCents,
      ...ltcFields,
      eligiblePremiumsCents: 0,
      earnedIncomeLimitCents,
      deductionCents: 0,
      excessPremiumsForScheduleACents: premiumsPaidCents,
      disallowedReason: "employer_subsidized_plan",
    };
  }
  if (health.eligibleMonths === 0) {
    return {
      owner,
      ...ownerSeFields,
      premiumsPaidCents,
      ...ltcFields,
      eligiblePremiumsCents: 0,
      earnedIncomeLimitCents,
      deductionCents: 0,
      excessPremiumsForScheduleACents: premiumsPaidCents,
      disallowedReason: "no_eligible_months",
    };
  }
  const prorate = (cents: number) =>
    health.eligibleMonths !== undefined && health.eligibleMonths < 12
      ? applyRationalRate(cents, BigInt(health.eligibleMonths), 12n)
      : cents;
  const eligibleRegularCents = prorate(regularPremiumsCents);
  const eligiblePremiumsCents = prorate(premiumsPaidCents);
  if (earnedIncomeLimitCents === 0) {
    return {
      owner,
      ...ownerSeFields,
      premiumsPaidCents,
      ...ltcFields,
      eligiblePremiumsCents,
      earnedIncomeLimitCents: 0,
      deductionCents: 0,
      excessPremiumsForScheduleACents: premiumsPaidCents,
      disallowedReason: "no_net_se_earnings",
    };
  }
  const deductionCents = Math.min(eligiblePremiumsCents, earnedIncomeLimitCents);
  const nonLtcDeductionCents = Math.min(deductionCents, eligibleRegularCents);
  const ltcDeductionCents = sumSafeCents([deductionCents, -nonLtcDeductionCents]);
  const excessPremiumsForScheduleACents = sumSafeCents([premiumsPaidCents, -deductionCents]);
  return {
    owner,
    ...ownerSeFields,
    premiumsPaidCents,
    ...ltcFields,
    ...(ltcEnteredCents > 0 ? { ltcDeductionCents, nonLtcDeductionCents } : {}),
    eligiblePremiumsCents,
    earnedIncomeLimitCents,
    deductionCents,
    excessPremiumsForScheduleACents,
  };
}

export function seBusinessWarnings(
  input: TaxReturnInput,
  sources: { primarySeProfitCents: number; spouseSeProfitCents: number; primaryFarmProfitCents: number; spouseFarmProfitCents: number },
): EngineWarning[] {
  const owners = new Set([input.seHealthInsurance, input.seRetirement].map((plan) => plan && (plan.owner ?? input.scheduleCOwner)));
  for (const owner of owners) {
    if (!owner) continue;
    const otherProfits =
      owner === "primary"
        ? [sources.primarySeProfitCents, sources.primaryFarmProfitCents]
        : [sources.spouseSeProfitCents, sources.spouseFarmProfitCents];
    const partnerships = input.k1s?.filter((k) => (k.owner ?? "primary") === owner && k.selfEmploymentEarningsCents) ?? [];
    if (partnerships.length + otherProfits.filter(Boolean).length > 1) {
      return [
        {
          code: "SE_MULTIPLE_BUSINESSES_REVIEW",
          message:
            "The estimate combines earnings from multiple businesses for one owner. Verify each health or retirement plan's deduction using the earnings of the business that established it.",
        },
      ];
    }
  }
  return [];
}
