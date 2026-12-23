import { z } from "zod";
import { EIC_FILING_STATUS_RULES, EIC_YEAR_PARAMS } from "./eic-params.js";
import type { EngineWarning, EngineWarningCode } from "./engine-warning.js";
import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./return-tax-params.js";

export const EarnedIncomeCreditInputSchema = z.object({
  qualifyingChildrenCount: z.number().int().min(0).max(10),
  meetsAgeAndResidencyRules: z.boolean().default(true),
  allRequiredSsnsValidForEmployment: z.boolean().default(true),
  mfsSeparatedSpouseException: z.boolean().default(false),
  electNontaxableCombatPay: z.boolean().default(false),
  canBeClaimedAsDependent: z.boolean().default(false),
  isQualifyingChildOfAnother: z.boolean().default(false),
});

export type EarnedIncomeCreditInput = z.infer<typeof EarnedIncomeCreditInputSchema>;

type EarnedIncomeCreditDisqualification =
  | "missing_valid_ssn"
  | "age_or_residency"
  | "mfs_ineligible"
  | "investment_income_limit"
  | "claimable_dependent"
  | "qualifying_child_of_another"
  | "no_earned_income";

export interface EarnedIncomeCreditContext {
  earnedIncomeCents: number;
  combatPayCents: number;
  agiCents: number;
  investmentIncomeCents: number;
}

export interface EarnedIncomeCreditResult {
  creditCents: number;
  tier: 0 | 1 | 2 | 3;
  effectiveEarnedIncomeCents: number;
  maxCreditCents: number;
  phaseInCents: number;
  phaseoutBaseCents: number;
  phaseoutStartCents: number;
  completedPhaseoutCents: number;
  phaseoutReductionCents: number;
  disqualifiedReason?: EarnedIncomeCreditDisqualification;
}

interface EarnedIncomeCreditOutcome {
  result: EarnedIncomeCreditResult;
  warnings: EngineWarning[];
}

const DISQUALIFICATION_CODES: Record<EarnedIncomeCreditDisqualification, EngineWarningCode> = {
  missing_valid_ssn: "EIC_MISSING_VALID_SSN",
  age_or_residency: "EIC_AGE_OR_RESIDENCY",
  mfs_ineligible: "EIC_MFS_INELIGIBLE",
  investment_income_limit: "EIC_INVESTMENT_INCOME_LIMIT",
  claimable_dependent: "EIC_CLAIMABLE_DEPENDENT",
  qualifying_child_of_another: "EIC_QUALIFYING_CHILD_OF_ANOTHER",
  no_earned_income: "EIC_NO_EARNED_INCOME",
};

const DISQUALIFICATION_MESSAGES: Record<EarnedIncomeCreditDisqualification, string> = {
  missing_valid_ssn:
    "Every filer and qualifying child needs a Social Security number valid for employment. The earned income credit is not claimed.",
  age_or_residency:
    "The age (25 to 64 without a qualifying child) or U.S. principal-abode residency test is not met. The earned income credit is not claimed.",
  mfs_ineligible:
    "Married filing separately is eligible only with the separated-spouse exception and a qualifying child. The earned income credit is not claimed.",
  investment_income_limit: "Disqualified investment income exceeds the annual limit. The earned income credit is not claimed.",
  claimable_dependent:
    "A taxpayer with no qualifying child who can be claimed as a dependent of another cannot claim the earned income credit. The earned income credit is not claimed.",
  qualifying_child_of_another:
    "A taxpayer who is a qualifying child of another taxpayer cannot claim the earned income credit. The earned income credit is not claimed.",
  no_earned_income: "There is no earned income, so the earned income credit is zero.",
};

function disqualificationFor(
  input: EarnedIncomeCreditInput,
  mfsRestricted: boolean,
  investmentLimitCents: number,
  context: EarnedIncomeCreditContext,
  effectiveEarnedIncomeCents: number,
): EarnedIncomeCreditDisqualification | undefined {
  if (!input.allRequiredSsnsValidForEmployment) return "missing_valid_ssn";
  if (!input.meetsAgeAndResidencyRules) return "age_or_residency";
  if (mfsRestricted && !(input.mfsSeparatedSpouseException && input.qualifyingChildrenCount > 0)) {
    return "mfs_ineligible";
  }
  if (input.canBeClaimedAsDependent && input.qualifyingChildrenCount === 0) return "claimable_dependent";
  if (input.isQualifyingChildOfAnother) return "qualifying_child_of_another";
  if (context.investmentIncomeCents > investmentLimitCents) return "investment_income_limit";
  if (effectiveEarnedIncomeCents <= 0) return "no_earned_income";
  return undefined;
}

function bandLowerCents(cents: number): number {
  return Math.floor(Math.floor(cents / 100) / 50) * 5_000;
}

function calculateTableEic(
  earnedIncomeCents: number,
  agiCents: number,
  _tier: 0 | 1 | 2 | 3,
  thresholds: {
    maxCreditCents: number;
    earnedIncomeAmountCents: number;
    phaseoutStartCents: number;
    completedPhaseoutCents: number;
    creditBps: bigint;
    phaseoutBps: bigint;
    usePublishedMaximum: boolean;
  },
  math: LineMath,
): { creditCents: number; phaseInCents: number; phaseoutReductionCents: number } {
  const { earnedIncomeAmountCents, phaseoutStartCents, completedPhaseoutCents, creditBps, phaseoutBps } = thresholds;
  const roundedEarned = math.line(earnedIncomeCents);
  const roundedAgi = Math.max(0, math.line(agiCents));
  if (roundedEarned <= 0 || roundedEarned >= completedPhaseoutCents || roundedAgi >= completedPhaseoutCents) {
    return { creditCents: 0, phaseInCents: 0, phaseoutReductionCents: 0 };
  }
  const maxScaled = thresholds.usePublishedMaximum
    ? BigInt(thresholds.maxCreditCents) * 10_000n
    : BigInt(earnedIncomeAmountCents) * creditBps;
  const eiLower = bandLowerCents(roundedEarned);
  const phaseInScaled =
    roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled
      ? maxScaled
      : BigInt(eiLower + 2_500) * creditBps;
  const phaseoutScaled = (cents: number): bigint => {
    const lower = bandLowerCents(cents);
    if (phaseoutStartCents > lower) return 0n;
    const effectiveMidpoint = Math.min(lower + 2_500, (lower + completedPhaseoutCents) / 2);
    return BigInt(effectiveMidpoint - phaseoutStartCents) * phaseoutBps;
  };
  const fromEarned = phaseInScaled - phaseoutScaled(roundedEarned);
  const fromAgi = maxScaled - phaseoutScaled(roundedAgi);
  const netScaled = fromEarned < fromAgi ? fromEarned : fromAgi;
  return {
    creditCents: netScaled <= 0n ? 0 : math.roundRational(netScaled, 10_000n),
    phaseInCents: math.roundRational(phaseInScaled, 10_000n),
    phaseoutReductionCents: math.roundRational(phaseoutScaled(Math.max(roundedEarned, roundedAgi)), 10_000n),
  };
}

export function calculateEarnedIncomeCredit(
  input: EarnedIncomeCreditInput,
  params: ReturnTaxParams,
  context: EarnedIncomeCreditContext,
  math: LineMath,
): EarnedIncomeCreditOutcome {
  const yearParams = EIC_YEAR_PARAMS[params.taxYear];
  const statusRule = EIC_FILING_STATUS_RULES[params.filingStatus];
  const tier: 0 | 1 | 2 | 3 =
    input.qualifyingChildrenCount <= 0 ? 0 : input.qualifyingChildrenCount === 1 ? 1 : input.qualifyingChildrenCount === 2 ? 2 : 3;
  const effectiveEarnedIncomeCents = input.electNontaxableCombatPay
    ? sumSafeCents([context.earnedIncomeCents, context.combatPayCents])
    : context.earnedIncomeCents;
  const maxCreditCents = yearParams.maxCreditCents[tier];
  const phaseoutStartCents = (params.includesSpouseWages ? yearParams.phaseoutStartJointCents : yearParams.phaseoutStartOtherCents)[tier];
  const completedPhaseoutCents = (
    params.includesSpouseWages ? yearParams.completedPhaseoutJointCents : yearParams.completedPhaseoutOtherCents
  )[tier];
  const phaseoutBaseCents = Math.max(effectiveEarnedIncomeCents, context.agiCents);
  const base = { tier, effectiveEarnedIncomeCents, maxCreditCents, phaseoutBaseCents, phaseoutStartCents, completedPhaseoutCents };

  const disqualifiedReason = disqualificationFor(
    input,
    statusRule.mfsRestricted,
    yearParams.investmentIncomeLimitCents,
    context,
    effectiveEarnedIncomeCents,
  );
  if (disqualifiedReason) {
    return {
      result: { ...base, creditCents: 0, phaseInCents: 0, phaseoutReductionCents: 0, disqualifiedReason },
      warnings: [{ code: DISQUALIFICATION_CODES[disqualifiedReason], message: DISQUALIFICATION_MESSAGES[disqualifiedReason] }],
    };
  }

  if (math.wholeDollar) {
    const tableOutcome = calculateTableEic(
      effectiveEarnedIncomeCents,
      context.agiCents,
      tier,
      {
        maxCreditCents,
        earnedIncomeAmountCents: yearParams.earnedIncomeAmountCents[tier],
        phaseoutStartCents,
        completedPhaseoutCents,
        creditBps: BigInt(yearParams.creditRateBps[tier]),
        phaseoutBps: BigInt(yearParams.phaseoutRateBps[tier]),
        usePublishedMaximum: params.taxYear >= 2024,
      },
      math,
    );
    return { result: { ...base, ...tableOutcome }, warnings: [] };
  }

  const phaseInCents =
    effectiveEarnedIncomeCents >= yearParams.earnedIncomeAmountCents[tier]
      ? maxCreditCents
      : Math.min(maxCreditCents, math.applyRate(effectiveEarnedIncomeCents, yearParams.creditRateBps[tier] / 10_000));
  const phaseoutReductionCents =
    phaseoutBaseCents > phaseoutStartCents
      ? math.applyRate(sumSafeCents([phaseoutBaseCents, -phaseoutStartCents]), yearParams.phaseoutRateBps[tier] / 10_000)
      : 0;
  const phaseoutLimitCents =
    phaseoutBaseCents >= completedPhaseoutCents ? 0 : Math.max(0, sumSafeCents([maxCreditCents, -phaseoutReductionCents]));
  const creditCents = Math.min(phaseInCents, phaseoutLimitCents);
  return { result: { ...base, creditCents, phaseInCents, phaseoutReductionCents }, warnings: [] };
}
