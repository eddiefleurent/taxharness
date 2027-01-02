import { computeForm2441RatePercent, d, EIC_YEAR_PARAMS, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn, qualifyingChildUnder17Count } from "../brackets.js";
import {
  isMnDependentFiler,
  isMnRentersTaxYear,
  MN_CDCC_PHASEOUT_START_DOLLARS,
  MN_CWFC_PARAMS,
  MN_MFS_LIMIT,
  type MnRentersFederalContext,
  mnOlderChildCounts,
  mnRentersCreditBracket,
  mnRentersHouseholdIncomeCents,
} from "../mn-tables.js";
import { preObbbaDependentCareAdditionCents, preObbbaForm2441EligibleExpensesCents } from "../pre-obbba-dependent-care.js";
import type { StateFederalContext } from "../types.js";

type ApplyRate = (cents: number, num: bigint, den: bigint) => number;

const MINIMUM_CHILDLESS_AGE = 19;
const MAXIMUM_CHILDLESS_AGE = 64;

interface WorkingFamilyTier {
  creditRateBps: number;
  earnedLimitCents: number;
  phaseoutRateBps: number;
  phaseoutStartCents: number;
  jointPhaseoutStartCents: number;
}

const tier = (
  creditRateBps: number,
  earnedLimit: number,
  phaseoutRateBps: number,
  phaseoutStart: number,
  jointStart: number,
): WorkingFamilyTier => ({
  creditRateBps,
  earnedLimitCents: d(earnedLimit),
  phaseoutRateBps,
  phaseoutStartCents: d(phaseoutStart),
  jointPhaseoutStartCents: d(jointStart),
});

const WORKING_FAMILY_TIERS_2022 = [
  tier(390, 7_570, 200, 9_240, 15_430),
  tier(935, 12_650, 600, 24_110, 30_290),
  tier(1_100, 20_750, 1_050, 28_590, 34_770),
  tier(1_250, 21_170, 1_050, 28_900, 35_090),
] as const;
const TABLE_ROW_CENTS = d(100);

function workingFamilyTableCents(incomeCents: number, params: WorkingFamilyTier, startCents: number): number {
  if (incomeCents <= 0) return 0;
  const midpointCents = sumSafeCents([Math.floor(incomeCents / TABLE_ROW_CENTS) * TABLE_ROW_CENTS, TABLE_ROW_CENTS / 2]);
  const creditNumerator = BigInt(Math.min(midpointCents, params.earnedLimitCents)) * BigInt(params.creditRateBps);
  const reductionNumerator = BigInt(Math.max(0, sumSafeCents([midpointCents, -startCents]))) * BigInt(params.phaseoutRateBps);
  return creditNumerator <= reductionNumerator ? 0 : roundRationalToWholeDollarsCents(creditNumerator - reductionNumerator, 10_000n);
}

function mnWorkingFamilyCredit2022Cents(children: number, joint: boolean, earnedCents: number, agiCents: number): number {
  const params = WORKING_FAMILY_TIERS_2022[children >= 3 ? 3 : children === 2 ? 2 : children === 1 ? 1 : 0];
  const startCents = joint ? params.jointPhaseoutStartCents : params.phaseoutStartCents;
  const earnedCreditCents = workingFamilyTableCents(earnedCents, params, startCents);
  return agiCents < startCents ? earnedCreditCents : Math.min(earnedCreditCents, workingFamilyTableCents(agiCents, params, startCents));
}

function childlessAgeAllowed(age: number | undefined): boolean {
  return age === undefined || (age >= MINIMUM_CHILDLESS_AGE && age <= MAXIMUM_CHILDLESS_AGE);
}

function mnEarnedCreditEligible(input: TaxReturnInput, federal: StateFederalContext, hasChild: boolean): boolean {
  const eic = input.earnedIncomeCredit;
  if (isMnDependentFiler(input) || eic?.canBeClaimedAsDependent === true || eic?.isQualifyingChildOfAnother === true) return false;
  if ((federal.investmentIncomeCents ?? 0) > EIC_YEAR_PARAMS[input.taxYear].investmentIncomeLimitCents) return false;
  if (MN_MFS_LIMIT[input.filingStatus]) return hasChild && eic?.mfsSeparatedSpouseException === true;
  if (hasChild) return true;
  return childlessAgeAllowed(input.primaryAge) || (isJointSpouseReturn(input) && childlessAgeAllowed(input.spouseAge));
}

interface MnChildAndWorkingFamilyCredit {
  creditCents: number;
  hasUnaccountedNonUnder17Dependent: boolean;
  olderChildReview: boolean;
  olderCount: number;
}

export function mnChildAndWorkingFamilyCredit(
  input: TaxReturnInput,
  federal: StateFederalContext,
  earnedCents: number,
  applyRate: ApplyRate,
): MnChildAndWorkingFamilyCredit {
  if (input.taxYear === 2022) {
    const children = input.earnedIncomeCredit?.qualifyingChildrenCount ?? qualifyingChildUnder17Count(input);
    const creditCents = mnEarnedCreditEligible(input, federal, children > 0)
      ? mnWorkingFamilyCredit2022Cents(children, isJointSpouseReturn(input), earnedCents, federal.agiCents)
      : 0;
    return { creditCents, hasUnaccountedNonUnder17Dependent: false, olderChildReview: false, olderCount: 0 };
  }
  const params = MN_CWFC_PARAMS[input.taxYear];
  const deps = input.federalDependentCredits?.dependents ?? [];
  const ctcChildren = deps.filter((dep) => (dep.age !== undefined ? dep.age <= 17 : dep.qualifyingChildUnder17 === true)).length;
  const { olderCount, olderChildReview, hasUnaccountedOlderDependent } = mnOlderChildCounts(deps, input.taxYear, input.primaryAge);
  const hasAgeUnknownNonUnder17Dependent = deps.some(
    (dep) => dep.age === undefined && dep.eicDetails?.birthYear === undefined && dep.qualifyingChildUnder17 !== true,
  );
  const hasUnaccountedNonUnder17Dependent = hasUnaccountedOlderDependent || hasAgeUnknownNonUnder17Dependent;
  if (!mnEarnedCreditEligible(input, federal, ctcChildren + olderCount > 0)) {
    const mfs = MN_MFS_LIMIT[input.filingStatus];
    return {
      creditCents: 0,
      hasUnaccountedNonUnder17Dependent: !mfs && hasUnaccountedNonUnder17Dependent,
      olderChildReview: !mfs && olderChildReview,
      olderCount: mfs ? 0 : olderCount,
    };
  }
  const olderCents = olderCount > 0 ? d(params.older[Math.min(olderCount, 3) - 1] ?? 0) : 0;
  const ctcCents = d(input.taxYear >= 2026 ? 1_800 : 1_750) * ctcChildren;
  const wfcBaseCents = earnedCents > 0 ? applyRate(Math.min(earnedCents, d(params.maxEarned)), 4n, 100n) : 0;
  const maxCreditCents = sumSafeCents([ctcCents, wfcBaseCents, olderCents]);
  const thresholdCents = d(isJointSpouseReturn(input) ? params.mfjThresh : params.otherThresh);
  const excessCents = Math.max(0, sumSafeCents([Math.max(federal.agiCents, earnedCents), -thresholdCents]));
  const reductionCents = applyRate(excessCents, ctcChildren === 0 && olderCount > 0 ? 9n : 12n, 100n);
  return {
    creditCents: Math.max(0, sumSafeCents([maxCreditCents, -reductionCents])),
    hasUnaccountedNonUnder17Dependent,
    olderChildReview,
    olderCount,
  };
}

export function mnDependentCareCreditCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const { agiCents } = federal;
  const qualifyingPersons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  const mfsBarred = MN_MFS_LIMIT[input.filingStatus] && input.dependentCareMfsException !== true;
  if (mfsBarred || qualifyingPersons <= 0) return 0;
  const preObbbaAgiCents = sumSafeCents([agiCents, preObbbaDependentCareAdditionCents(input, federal, math)]);
  const creditCents =
    input.taxYear >= 2026
      ? math.applyRationalRate(
          preObbbaForm2441EligibleExpensesCents(input, federal, math),
          BigInt(computeForm2441RatePercent(preObbbaAgiCents, taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus])),
          100n,
        )
      : (federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0);
  if (creditCents <= 0) return 0;
  const excessCents = sumSafeCents([preObbbaAgiCents, -d(MN_CDCC_PHASEOUT_START_DOLLARS[input.taxYear])]);
  if (excessCents <= 0) return creditCents;
  const reducedMaximumCents = sumSafeCents([Math.min(2, qualifyingPersons) * d(600), -math.applyRationalRate(excessCents, 5n, 100n)]);
  return Math.max(0, Math.min(creditCents, reducedMaximumCents));
}

export function mnRentersCreditCents(
  input: TaxReturnInput,
  agiCents: number,
  math: Pick<LineMath, "line" | "applyRationalRate" | "roundRational">,
  additionsOrFederal: number | MnRentersFederalContext = 0,
): number {
  if (!isMnRentersTaxYear(input.taxYear) || isMnDependentFiler(input)) return 0;
  const rentPaidCents = math.line(input.mnRentPaidCents ?? 0);
  if (rentPaidCents <= 0) return 0;
  const householdIncomeCents = mnRentersHouseholdIncomeCents(input, agiCents, math.line, additionsOrFederal);
  const bracket = mnRentersCreditBracket(input.taxYear, householdIncomeCents);
  if (!bracket) return 0;
  const rentConstitutingTaxCents = math.applyRationalRate(rentPaidCents, 17n, 100n);
  const excessThousandths = BigInt(rentConstitutingTaxCents) * 1_000n - BigInt(householdIncomeCents) * BigInt(bracket.thresholdPermille);
  if (excessThousandths <= 0n) return 0;
  const tentativeCreditCents = math.roundRational(excessThousandths * BigInt(100 - bracket.copayPercent), 100_000n);
  return Math.min(tentativeCreditCents, bracket.maxCreditCents);
}
