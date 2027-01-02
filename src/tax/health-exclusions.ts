import { capLtcPremiumsCents } from "./core/health-giving-calculators.js";
import { healthGivingParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { ScheduleAInput } from "./core/schemas.js";
import type { AcceleratedDeathBenefitsInput, IllnessStatus } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

export interface AcceleratedDeathBenefitsResult {
  grossBenefitsReceivedCents: number;
  grossLtcPaymentsCents: number;
  qualifiedLtcPaymentsCents: number;
  acceleratedDeathBenefitsCents: number;
  illnessStatus: IllnessStatus;
  dailyPerDiemCapCents: number;
  perDiemLimitCents: number;
  qualifiedCostsCents: number;
  reimbursementsCents: number;
  perDiemLimitationCents: number;
  excludedCents: number;
  taxableExcessCents: number;
}

interface ScheduleAMedicalAdditionsResult {
  ltcEnteredCents: number;
  ltcAllowedCents: number;
  ltcDisallowedCents: number;
  homeImprovementsEnteredCents: number;
  homeImprovementsAllowedCents: number;
  homeImprovementsValueOffsetCents: number;
  totalAdditionalMedicalCents: number;
}

export interface ScheduleALtcContext {
  primaryAge?: number;
  spouseAge?: number;
  seHealthLtcUsedPrimaryCents?: number;
  seHealthLtcUsedSpouseCents?: number;
}

export function calculateAcceleratedDeathBenefits(
  input: AcceleratedDeathBenefitsInput | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): { result: AcceleratedDeathBenefitsResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line } = math;
  const grossBenefitsReceivedCents = line(input.grossBenefitsReceivedCents);
  const hasBreakdown =
    input.grossLtcPaymentsCents !== undefined ||
    input.qualifiedLtcPaymentsCents !== undefined ||
    input.acceleratedDeathBenefitsCents !== undefined;
  const grossLtcPaymentsCents = hasBreakdown ? line(input.grossLtcPaymentsCents ?? 0) : 0;
  const qualifiedLtcPaymentsCents = hasBreakdown ? line(input.qualifiedLtcPaymentsCents ?? 0) : 0;
  const acceleratedDeathBenefitsCents = hasBreakdown ? line(input.acceleratedDeathBenefitsCents ?? 0) : grossBenefitsReceivedCents;
  const dailyPerDiemCapCents = healthGivingParamsFor(params.taxYear).acceleratedDeathBenefitDailyPerDiemCapCents;
  const qualifiedCostsCents = line(input.qualifiedLongTermCareCostsCents);
  const reimbursementsCents = line(input.reimbursementsCents);
  const perDiemLimitCents = input.certifiedDays * dailyPerDiemCapCents;
  if (grossBenefitsReceivedCents <= 0) {
    return {
      result: {
        grossBenefitsReceivedCents: 0,
        grossLtcPaymentsCents: 0,
        qualifiedLtcPaymentsCents: 0,
        acceleratedDeathBenefitsCents: 0,
        illnessStatus: input.illnessStatus,
        dailyPerDiemCapCents,
        perDiemLimitCents,
        qualifiedCostsCents,
        reimbursementsCents,
        perDiemLimitationCents: 0,
        excludedCents: 0,
        taxableExcessCents: 0,
      },
      warnings: [],
    };
  }
  const warnings: EngineWarning[] = [
    {
      code: "FORM_1099_LTC_RECONCILIATION",
      message: `Reconcile Form 1099-LTC accelerated death benefits (${formatUsd(grossBenefitsReceivedCents)}) and attach Form 8853 Section C if chronically ill benefits were received.`,
    },
  ];
  let excludedCents = 0;
  let perDiemLimitationCents = 0;
  if (!input.viaticalSettlementProviderLicensed) {
    warnings.push({
      code: "ACCELERATED_DEATH_BENEFITS_UNLICENSED_PROVIDER",
      message:
        "No IRC section 101(g) exclusion was applied because the payer is not confirmed as the insurer or a licensed viatical settlement provider. Benefits from an unlicensed viatical settlement provider do not qualify.",
    });
  } else if (input.illnessStatus === "terminally_ill") {
    excludedCents = grossBenefitsReceivedCents;
  } else if (input.illnessStatus === "chronically_ill") {
    const baseCapCents = input.isPerDiem ? Math.max(perDiemLimitCents, qualifiedCostsCents) : qualifiedCostsCents;
    const netLimitCents = Math.max(0, sumSafeCents([baseCapCents, -reimbursementsCents]));
    perDiemLimitationCents = netLimitCents;
    excludedCents = Math.min(grossBenefitsReceivedCents, netLimitCents);
  }
  const taxableExcessCents = sumSafeCents([grossBenefitsReceivedCents, -excludedCents]);
  return {
    result: {
      grossBenefitsReceivedCents,
      grossLtcPaymentsCents,
      qualifiedLtcPaymentsCents,
      acceleratedDeathBenefitsCents,
      illnessStatus: input.illnessStatus,
      dailyPerDiemCapCents,
      perDiemLimitCents,
      qualifiedCostsCents,
      reimbursementsCents,
      perDiemLimitationCents,
      excludedCents,
      taxableExcessCents,
    },
    warnings,
  };
}

export function calculateScheduleAMedicalAdditions(
  input: ScheduleAInput,
  params: ReturnTaxParams,
  math: LineMath,
  ctx?: ScheduleALtcContext,
): ScheduleAMedicalAdditionsResult {
  const { line } = math;
  let usedPrimaryCents = Math.max(0, line(ctx?.seHealthLtcUsedPrimaryCents ?? 0));
  let usedSpouseCents = Math.max(0, line(ctx?.seHealthLtcUsedSpouseCents ?? 0));
  const usedDependentByInsured = new Map<string, number>();
  let ltcEnteredCents = 0;
  let ltcAllowedCents = 0;
  let ltcDisallowedCents = 0;

  for (const item of input.longTermCarePremiums ?? []) {
    const paid = line(item.premiumsPaidCents);
    ltcEnteredCents = sumSafeCents([ltcEnteredCents, paid]);
    const age = item.insuredAge ?? (item.owner === "primary" ? ctx?.primaryAge : item.owner === "spouse" ? ctx?.spouseAge : undefined);
    const depKey = item.insuredId !== undefined ? `id:${item.insuredId}` : `age:${age ?? "unknown"}`;
    const priorUsed =
      item.owner === "primary" ? usedPrimaryCents : item.owner === "spouse" ? usedSpouseCents : (usedDependentByInsured.get(depKey) ?? 0);
    const capped = capLtcPremiumsCents(paid, age, params.taxYear, item.qualifiedContract, priorUsed);
    ltcAllowedCents = sumSafeCents([ltcAllowedCents, capped.allowedCents]);
    ltcDisallowedCents = sumSafeCents([ltcDisallowedCents, capped.disallowedCents]);
    if (item.owner === "primary") usedPrimaryCents = sumSafeCents([usedPrimaryCents, capped.allowedCents]);
    else if (item.owner === "spouse") usedSpouseCents = sumSafeCents([usedSpouseCents, capped.allowedCents]);
    else usedDependentByInsured.set(depKey, sumSafeCents([usedDependentByInsured.get(depKey) ?? 0, capped.allowedCents]));
  }

  let homeImprovementsEnteredCents = 0;
  let homeImprovementsAllowedCents = 0;
  let homeImprovementsValueOffsetCents = 0;

  for (const item of input.medicalHomeImprovements ?? []) {
    const cost = line(item.costCents);
    const valueIncrease = item.disabilityAccessibility ? 0 : line(item.homeValueIncreaseCents);
    const allowed = Math.max(0, sumSafeCents([cost, -valueIncrease]));
    const offset = sumSafeCents([cost, -allowed]);
    homeImprovementsEnteredCents = sumSafeCents([homeImprovementsEnteredCents, cost]);
    homeImprovementsAllowedCents = sumSafeCents([homeImprovementsAllowedCents, allowed]);
    homeImprovementsValueOffsetCents = sumSafeCents([homeImprovementsValueOffsetCents, offset]);
  }

  return {
    ltcEnteredCents,
    ltcAllowedCents,
    ltcDisallowedCents,
    homeImprovementsEnteredCents,
    homeImprovementsAllowedCents,
    homeImprovementsValueOffsetCents,
    totalAdditionalMedicalCents: sumSafeCents([ltcAllowedCents, homeImprovementsAllowedCents]),
  };
}
