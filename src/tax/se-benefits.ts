import type { ScheduleCBusinessProfit } from "./business-investor-breaks.js";
import { capLtcPremiumsCents, catchUpLimitForAge, ownerW2ElectiveDeferralsCents } from "./core/index.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import {
  buildOwnerSeEarnings,
  type OwnerSeBusiness,
  type OwnerSeEarnings,
  ownerSeProfitAndHalfTax,
  resolveSponsoringSePlan,
  type SeEarningsSnapshot,
  seBusinessWarnings,
  seRetirementEarnings,
} from "./se-benefits-businesses.js";

export { seBusinessWarnings };

export function buildSeEarningsSnapshot(
  profits: {
    primarySeProfitCents: number;
    spouseSeProfitCents: number;
    primaryFarmProfitCents?: number;
    spouseFarmProfitCents?: number;
    primaryK1SeEarningsCents?: number;
    spouseK1SeEarningsCents?: number;
    primaryK1PositiveSeEarningsCents?: number;
    spouseK1PositiveSeEarningsCents?: number;
    scheduleCBusinessProfits?: readonly ScheduleCBusinessProfit[];
  },
  se: { primaryDeductibleHalfSeTaxCents: number; spouseDeductibleHalfSeTaxCents: number },
  includesSpouseWages: boolean,
  scheduleCBusinessProfits = profits.scheduleCBusinessProfits,
): SeEarningsSnapshot {
  const primary = buildOwnerSeEarnings(
    "primary",
    profits.primarySeProfitCents,
    profits.primaryFarmProfitCents ?? 0,
    profits.primaryK1SeEarningsCents ?? 0,
    profits.primaryK1PositiveSeEarningsCents,
    se.primaryDeductibleHalfSeTaxCents,
    scheduleCBusinessProfits,
  );
  const spouse: OwnerSeEarnings = includesSpouseWages
    ? buildOwnerSeEarnings(
        "spouse",
        profits.spouseSeProfitCents,
        profits.spouseFarmProfitCents ?? 0,
        profits.spouseK1SeEarningsCents ?? 0,
        profits.spouseK1PositiveSeEarningsCents,
        se.spouseDeductibleHalfSeTaxCents,
        scheduleCBusinessProfits,
      )
    : { profitCents: 0, deductibleHalfSeTaxCents: 0, businesses: [], otherScheduleCProfitCents: 0, positiveProfitCents: 0 };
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
  businessDeductions?: { owner: "primary" | "spouse"; id?: string; deductionCents: number }[];
  sponsoringBusinessId?: string;
  sponsoringBusinessName?: string;
  businessHalfSeTaxShareCents?: number;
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

export function calculateSeRetirementDeduction(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
  math: LineMath,
): SeRetirementResult | undefined {
  const results = (["primary", "spouse"] as const).flatMap((owner) =>
    (se[owner].businesses ?? []).flatMap((business) =>
      business.sepContributionCents
        ? [
            calculatePlan(
              input,
              params,
              se,
              math,
              { planType: "sep_ira", employerContributionCents: business.sepContributionCents, employeeDeferralCents: 0 },
              owner,
              business,
            ),
          ]
        : [],
    ),
  );
  const first = results[0];
  if (!first) {
    const plan = input.seRetirement;
    if (!plan) return undefined;
    const { owner, matched } = resolveSponsoringSePlan(plan, plan.owner ?? input.scheduleCOwner, params.includesSpouseWages, se);
    return calculatePlan(input, params, se, math, plan, owner, matched);
  }
  if (results.length === 1) return first;
  const limit = first.section415cLimitCents;
  const remaining = { primary: limit, spouse: limit };
  const capacity = { primary: 0, spouse: 0 };
  const businessDeductions = results.map(({ owner, sponsoringBusinessId: id, deductionCents: requested, employerContributionCapCents }) => {
    capacity[owner] = Math.min(limit, sumSafeCents([capacity[owner], employerContributionCapCents]));
    const deductionCents = Math.min(requested, remaining[owner]);
    remaining[owner] = sumSafeCents([remaining[owner], -deductionCents]);
    return { owner, ...(id ? { id } : {}), deductionCents };
  });
  const deductionCents = sumSafeCents(businessDeductions.map((r) => r.deductionCents));
  const contributedCents = sumSafeCents(results.flatMap((r) => [r.deductionCents, r.excessContributionCents]));
  const { sponsoringBusinessId, sponsoringBusinessName, businessHalfSeTaxShareCents, ...summary } = first;
  return {
    ...summary,
    businessDeductions,
    netAdjustedSeEarningsCents: sumSafeCents(results.map((r) => r.netAdjustedSeEarningsCents)),
    employerContributionCapCents: sumSafeCents([capacity.primary, capacity.spouse]),
    allowedEmployerContributionCents: deductionCents,
    deductionCents,
    excessContributionCents: sumSafeCents([contributedCents, -deductionCents]),
  };
}

export function ownerSep(result: SeRetirementResult | undefined, owner: "primary" | "spouse"): number {
  if (result?.businessDeductions)
    return sumSafeCents(result.businessDeductions.filter((r) => r.owner === owner).map((r) => r.deductionCents));
  return result?.owner === owner ? result.deductionCents : 0;
}

function calculatePlan(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
  { line, applyRationalRate }: LineMath,
  plan: NonNullable<TaxReturnInput["seRetirement"]>,
  owner: "primary" | "spouse",
  matched: OwnerSeBusiness | undefined,
): SeRetirementResult {
  const yearLimits = individualBreaksParamsFor(params.taxYear).seRetirement;
  const { profitCents, halfSeTaxCents } = seRetirementEarnings(owner, matched, params, se, applyRationalRate);
  const netAdjustedSeEarningsCents = Math.max(0, sumSafeCents([profitCents, -halfSeTaxCents]));
  const requestedEmployerCents = line(plan.employerContributionCents);
  const requestedEmployeeCents = line(plan.employeeDeferralCents);
  const employerRateCapCents = applyRationalRate(netAdjustedSeEarningsCents, 1n, 5n);
  const businessFields = matched
    ? {
        ...(matched.id !== undefined ? { sponsoringBusinessId: matched.id } : {}),
        ...(matched.businessName !== undefined ? { sponsoringBusinessName: matched.businessName } : {}),
        businessHalfSeTaxShareCents: halfSeTaxCents,
      }
    : {};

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
      ...businessFields,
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
    ...businessFields,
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
  const ownerSeRetirementCents = ownerSep(seRetirement, owner);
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
