import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { HomeSaleInput, HomeSalePartialReason } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

type HomeSaleExclusionType = "full" | "partial" | "none";

export interface HomeSaleExclusionResult {
  salePriceCents: number;
  sellingExpensesCents: number;
  amountRealizedCents: number;
  adjustedBasisCents: number;
  realizedGainOrLossCents: number;
  nondeductibleLossCents: number;
  isShortTerm: boolean;
  unrecapturedSection1250GainCents: number;
  nonqualifiedUseGainCents: number;
  excludableEligibleGainCents: number;
  baseCapCents: number;
  applicableCapCents: number;
  exclusionType: HomeSaleExclusionType;
  partialExclusionReason: HomeSalePartialReason;
  survivingSpouseCapApplied: boolean;
  careFacilityRuleApplied: boolean;
  militarySuspensionApplied: boolean;
  lookbackWindowMonths: number;
  effectiveUseMonths: number;
  excludedGainCents: number;
  taxableCapitalGainAboveExclusionCents: number;
  taxableSection1250GainCents: number;
  taxableShortTermGainCents: number;
  taxableLongTermGainCents: number;
  taxableCapitalGainCents: number;
}

interface HomeSaleExclusionEvaluation {
  result: HomeSaleExclusionResult;
  warnings: EngineWarning[];
}

const DAYS_PER_TWO_YEARS = 730;
const MONTHS_PER_TWO_YEARS = 24;

interface PersonExclusion {
  type: HomeSaleExclusionType;
  capCents: number;
}

function individualExclusionCap(
  baseCapCents: number,
  ownershipMonths: number,
  useMonths: number,
  priorWithinTwoYears: boolean,
  monthsSincePrior: number | undefined,
  qualifyingDays: number | undefined,
  hasPartialReason: boolean,
  applyRationalRate: LineMath["applyRationalRate"],
): PersonExclusion {
  if (ownershipMonths >= 24 && useMonths >= 24 && !priorWithinTwoYears) {
    return { type: "full", capCents: baseCapCents };
  }
  if (!hasPartialReason) {
    return { type: "none", capCents: 0 };
  }
  const priorTerm = (priorWithinTwoYears ? (monthsSincePrior ?? 0) : MONTHS_PER_TWO_YEARS) * DAYS_PER_TWO_YEARS;
  const qualifyingTerms =
    qualifyingDays === undefined
      ? [ownershipMonths * DAYS_PER_TWO_YEARS, useMonths * DAYS_PER_TWO_YEARS]
      : [qualifyingDays * MONTHS_PER_TWO_YEARS];
  const numerator = Math.min(priorTerm, ...qualifyingTerms, MONTHS_PER_TWO_YEARS * DAYS_PER_TWO_YEARS);
  return {
    type: numerator > 0 ? "partial" : "none",
    capCents: applyRationalRate(baseCapCents, BigInt(numerator), BigInt(DAYS_PER_TWO_YEARS * MONTHS_PER_TWO_YEARS)),
  };
}

export function calculateHomeSaleExclusion(
  input: HomeSaleInput | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): HomeSaleExclusionEvaluation | undefined {
  if (!input) return undefined;
  const { line, applyRationalRate } = math;
  const salePriceCents = line(input.salePriceCents);
  const sellingExpensesCents = line(input.sellingExpensesCents);
  const amountRealizedCents = sumSafeCents([salePriceCents, -sellingExpensesCents]);
  const adjustedBasisCents = line(input.adjustedBasisCents);
  const realizedGainOrLossCents = sumSafeCents([amountRealizedCents, -adjustedBasisCents]);
  const unrecapturedSection1250GainCents = line(input.unrecapturedSection1250GainCents);

  const maxOwnershipMonths = Math.max(input.ownershipMonths, input.spouseOwnershipMonths ?? 0);
  const isShortTerm =
    input.isShortTerm ??
    (input.holdingPeriodMonths !== undefined
      ? input.holdingPeriodMonths <= 12
      : maxOwnershipMonths <= 12 &&
        (input.qualifyingDays === undefined || input.qualifyingDays <= 365) &&
        (input.totalOwnershipDays === undefined || input.totalOwnershipDays <= 365));

  const survivingSpouseCapApplied =
    !params.includesSpouseWages &&
    params.federal.homeSaleExclusionSurvivingSpouseEligible &&
    input.soldWithinTwoYearsOfSpouseDeath &&
    input.survivingSpouseMetJointRequirementsBeforeDeath;

  const singleCapCents = params.federal.homeSaleExclusionSingleCapCents;
  const jointCapCents = params.federal.homeSaleExclusionJointCapCents;
  const hasPartialReason = input.partialExclusionReason !== "none";

  const spouseOwnershipMonths =
    input.spouseOwnershipMonths ?? (params.includesSpouseWages && input.bothSpousesMeetUseTest === true ? input.ownershipMonths : 0);
  const spouseUseMonths =
    input.spouseUseMonths ?? (params.includesSpouseWages && input.bothSpousesMeetUseTest === true ? input.useMonths : 0);

  const primaryCareQualified =
    input.incapableOfSelfCareInLicensedFacility === true && input.useMonths >= 12 && input.careFacilityMonths > 0;
  const spouseCareQualified =
    input.spouseIncapableOfSelfCareInLicensedFacility === true && spouseUseMonths >= 12 && input.spouseCareFacilityMonths > 0;
  const effectiveUseMonths = primaryCareQualified ? input.useMonths + input.careFacilityMonths : input.useMonths;
  const effectiveSpouseUseMonths = spouseCareQualified ? spouseUseMonths + input.spouseCareFacilityMonths : spouseUseMonths;
  const careFacilityRuleApplied = primaryCareQualified || (params.includesSpouseWages && spouseCareQualified);
  const suspensionMonths = Math.min(120, input.militaryExtendedDutySuspensionMonths ?? 0);
  const militarySuspensionApplied = suspensionMonths > 0;
  const lookbackWindowMonths = 60 + suspensionMonths;

  let baseCapCents = params.federal.homeSaleExclusionMaxCents;
  let exclusionType: HomeSaleExclusionType = "none";
  let applicableCapCents = 0;

  if (params.includesSpouseWages) {
    const eitherOwnsTwoYears = input.ownershipMonths >= 24 || spouseOwnershipMonths >= 24;
    const bothUseTwoYears = effectiveUseMonths >= 24 && effectiveSpouseUseMonths >= 24;
    const neitherUsedPrior = !input.priorExclusionWithinTwoYears && !input.spousePriorExclusionWithinTwoYears;
    baseCapCents = jointCapCents;
    if (eitherOwnsTwoYears && bothUseTwoYears && neitherUsedPrior) {
      exclusionType = "full";
      applicableCapCents = jointCapCents;
    } else {
      const primaryEffOwnership = Math.max(input.ownershipMonths, spouseOwnershipMonths);
      const spouseEffOwnership = primaryEffOwnership;
      const primary = individualExclusionCap(
        singleCapCents,
        primaryEffOwnership,
        effectiveUseMonths,
        input.priorExclusionWithinTwoYears,
        input.monthsSincePriorExclusion,
        input.qualifyingDays,
        hasPartialReason,
        applyRationalRate,
      );
      const spouse = individualExclusionCap(
        singleCapCents,
        spouseEffOwnership,
        effectiveSpouseUseMonths,
        input.spousePriorExclusionWithinTwoYears,
        input.spouseMonthsSincePriorExclusion,
        input.spouseQualifyingDays,
        hasPartialReason,
        applyRationalRate,
      );
      applicableCapCents = Math.min(jointCapCents, sumSafeCents([primary.capCents, spouse.capCents]));
      exclusionType = applicableCapCents === 0 ? "none" : primary.type === "partial" || spouse.type === "partial" ? "partial" : "full";
    }
  } else {
    baseCapCents = survivingSpouseCapApplied ? jointCapCents : params.federal.homeSaleExclusionMaxCents;
    const singleEval = individualExclusionCap(
      baseCapCents,
      input.ownershipMonths,
      effectiveUseMonths,
      input.priorExclusionWithinTwoYears,
      input.monthsSincePriorExclusion,
      input.qualifyingDays,
      hasPartialReason,
      applyRationalRate,
    );
    exclusionType = singleEval.type;
    applicableCapCents = singleEval.capCents;
  }

  const warnings: EngineWarning[] = [];
  if (realizedGainOrLossCents <= 0) {
    const nondeductibleLossCents = Math.max(0, -realizedGainOrLossCents);
    if (nondeductibleLossCents > 0) {
      warnings.push({
        code: "HOME_SALE_PERSONAL_LOSS_NONDEDUCTIBLE",
        message: `Personal residence loss of ${formatUsd(nondeductibleLossCents)} is not deductible under IRC section 262 and was excluded from Schedule D.`,
      });
    }
    return {
      result: {
        salePriceCents,
        sellingExpensesCents,
        amountRealizedCents,
        adjustedBasisCents,
        realizedGainOrLossCents,
        nondeductibleLossCents,
        isShortTerm,
        unrecapturedSection1250GainCents,
        nonqualifiedUseGainCents: 0,
        excludableEligibleGainCents: 0,
        baseCapCents,
        applicableCapCents: 0,
        exclusionType: "none",
        partialExclusionReason: input.partialExclusionReason,
        survivingSpouseCapApplied,
        careFacilityRuleApplied,
        militarySuspensionApplied,
        lookbackWindowMonths,
        effectiveUseMonths,
        excludedGainCents: 0,
        taxableCapitalGainAboveExclusionCents: 0,
        taxableSection1250GainCents: 0,
        taxableShortTermGainCents: 0,
        taxableLongTermGainCents: 0,
        taxableCapitalGainCents: 0,
      },
      warnings,
    };
  }

  const taxableSection1250GainCents = Math.min(realizedGainOrLossCents, unrecapturedSection1250GainCents);
  const gainBeforeNonqualifiedCents = sumSafeCents([realizedGainOrLossCents, -taxableSection1250GainCents]);
  const nonqualifiedUseGainCents =
    input.nonqualifiedUseDays > 0
      ? input.totalOwnershipDays && input.totalOwnershipDays > 0
        ? applyRationalRate(
            gainBeforeNonqualifiedCents,
            BigInt(Math.min(input.nonqualifiedUseDays, input.totalOwnershipDays)),
            BigInt(input.totalOwnershipDays),
          )
        : gainBeforeNonqualifiedCents
      : 0;
  const excludableEligibleGainCents = sumSafeCents([gainBeforeNonqualifiedCents, -nonqualifiedUseGainCents]);
  const excludedGainCents = Math.min(excludableEligibleGainCents, applicableCapCents);
  const taxableCapitalGainAboveExclusionCents = sumSafeCents([gainBeforeNonqualifiedCents, -excludedGainCents]);
  const taxableCapitalGainCents = sumSafeCents([taxableCapitalGainAboveExclusionCents, taxableSection1250GainCents]);
  const taxableShortTermGainCents = isShortTerm ? taxableCapitalGainCents : 0;
  const taxableLongTermGainCents = isShortTerm ? 0 : taxableCapitalGainCents;

  if (taxableSection1250GainCents > 0) {
    warnings.push({
      code: "HOME_SALE_SECTION_1250_GAIN_TAXABLE",
      message: `Unrecaptured section 1250 depreciation gain of ${formatUsd(taxableSection1250GainCents)} cannot be excluded under IRC section 121(d)(6) and is taxed under the Schedule D Tax Worksheet (up to 25% maximum rate).`,
    });
  }

  return {
    result: {
      salePriceCents,
      sellingExpensesCents,
      amountRealizedCents,
      adjustedBasisCents,
      realizedGainOrLossCents,
      nondeductibleLossCents: 0,
      isShortTerm,
      unrecapturedSection1250GainCents,
      nonqualifiedUseGainCents,
      excludableEligibleGainCents,
      baseCapCents,
      applicableCapCents,
      exclusionType,
      partialExclusionReason: input.partialExclusionReason,
      survivingSpouseCapApplied,
      careFacilityRuleApplied,
      militarySuspensionApplied,
      lookbackWindowMonths,
      effectiveUseMonths,
      excludedGainCents,
      taxableCapitalGainAboveExclusionCents,
      taxableSection1250GainCents,
      taxableShortTermGainCents,
      taxableLongTermGainCents,
      taxableCapitalGainCents,
    },
    warnings,
  };
}
