import { calculateEarnedIncomeCredit, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

export function mdEicBaseCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const federalCents = federal.earnedIncomeCreditCents ?? 0;
  const eic = input.earnedIncomeCredit;
  if (federalCents > 0 || eic === undefined) return federalCents;
  const joint = isJointSpouseReturn(input);
  const ages = [input.primaryAge, ...(joint ? [input.spouseAge] : [])];
  const childless = eic.qualifyingChildrenCount === 0;
  if (childless && !ages.some((age) => age === undefined || age < 65)) return 0;
  const livedInMdAllYear = !input.partYearStates?.some(({ state, residency }) => state === "MD" && residency !== "full_year");
  const onlyFailsMinimumAge = childless && livedInMdAllYear && ages.every((age) => age !== undefined && (age < 25 || age >= 65));
  return calculateEarnedIncomeCredit(
    {
      ...eic,
      meetsAgeAndResidencyRules: eic.meetsAgeAndResidencyRules || onlyFailsMinimumAge,
      allRequiredSsnsValidForEmployment: true,
      electNontaxableCombatPay: false,
      canBeClaimedAsDependent: eic.canBeClaimedAsDependent || input.primaryClaimable === true || (joint && input.spouseClaimable === true),
    },
    taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true),
    {
      agiCents: federal.agiCents,
      earnedIncomeCents: federal.eicEffectiveEarnedIncomeCents ?? 0,
      investmentIncomeCents: federal.investmentIncomeCents ?? 0,
      combatPayCents: 0,
    },
    math,
  ).result.creditCents;
}
