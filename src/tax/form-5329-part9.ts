import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { Form5329YearParams } from "./core/params.js";
import type { Form5329RmdInput } from "./core/schemas.js";
import type { Form5329PartNineOwnerResult } from "./form-5329-types.js";

export function emptyPartNine(): Form5329PartNineOwnerResult {
  return {
    requiredMinimumDistributionCents: 0,
    actualDistributionCents: 0,
    rawShortfallCents: 0,
    reasonableCauseWaiverCents: 0,
    taxableShortfallCents: 0,
    timelyCorrectedWithinTwoYears: false,
    appliedRatePercent: 25,
    line52aCents: 0,
    line52bCents: 0,
    line53aCents: 0,
    line53bCents: 0,
    line54aCents: 0,
    line54bCents: 0,
    line55AdditionalTaxCents: 0,
    hasActivity: false,
  };
}

export function evaluateOwnerPartNine(
  owner: "primary" | "spouse",
  rmdInput: Form5329RmdInput | undefined,
  yearParams: Form5329YearParams,
  math: LineMath,
  ownerAge: number | undefined,
  warnings: EngineWarning[],
): Form5329PartNineOwnerResult {
  if (!rmdInput) return emptyPartNine();
  const { line, applyRationalRate } = math;
  const rmd = line(rmdInput.requiredMinimumDistributionCents);
  const actual = line(rmdInput.actualDistributionCents);
  const rawShortfall = Math.max(0, sumSafeCents([rmd, -actual]));
  const waiver = Math.min(rawShortfall, line(rmdInput.reasonableCauseWaiverCents));
  const taxableShortfall = sumSafeCents([rawShortfall, -waiver]);
  const wantsReduced = rmdInput.timelyCorrectedWithinTwoYears === true;
  const useReduced = wantsReduced && yearParams.rmdReducedRateAvailable;
  const ownerLabel = owner === "spouse" ? "Spouse Form 5329 Part IX" : "Form 5329 Part IX";

  if (ownerAge !== undefined && ownerAge < yearParams.rmdAge && rawShortfall > 0) {
    warnings.push({
      code: "FORM_5329_RMD_AGE_REVIEW",
      message: `${ownerLabel}: missed RMD reported at age ${ownerAge}; the RMD age is ${yearParams.rmdAge} for this tax year unless inherited IRA or other special rules apply.`,
    });
  }
  if (wantsReduced && !yearParams.rmdReducedRateAvailable && rawShortfall > 0) {
    warnings.push({
      code: "FORM_5329_RMD_REDUCED_RATE_PRE_2023",
      message: `${ownerLabel}: the 10% reduced excise rate for timely RMD correction applies starting in 2023; 50% statutory rate applied for 2022.`,
    });
  }
  if (waiver > 0) {
    warnings.push({
      code: "FORM_5329_RMD_REASONABLE_CAUSE_WAIVER",
      message: `${ownerLabel}: reasonable cause waiver of ${formatUsd(waiver)} applied. Write "RC" next to Part IX and attach an explanation statement.`,
    });
  }

  const rateNum = useReduced ? yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum;
  const rateDen = useReduced ? yearParams.rmdReducedRateDen : yearParams.rmdStandardRateDen;
  const tax = applyRationalRate(taxableShortfall, rateNum, rateDen);
  const appliedRatePercent: 10 | 25 | 50 = useReduced ? 10 : yearParams.rmdStandardRateDen === 2n ? 50 : 25;
  const line52aCents = useReduced ? rmd : 0;
  const line52bCents = useReduced ? 0 : rmd;
  const line53aCents = useReduced ? actual : 0;
  const line53bCents = useReduced ? 0 : actual;
  const line54aCents = useReduced ? tax : 0;
  const line54bCents = useReduced ? 0 : tax;
  const line55AdditionalTaxCents = sumSafeCents([line54aCents, line54bCents]);
  const hasActivity = rawShortfall > 0 || line55AdditionalTaxCents > 0;

  return {
    requiredMinimumDistributionCents: rmd,
    actualDistributionCents: actual,
    rawShortfallCents: rawShortfall,
    reasonableCauseWaiverCents: waiver,
    taxableShortfallCents: taxableShortfall,
    timelyCorrectedWithinTwoYears: wantsReduced,
    appliedRatePercent,
    line52aCents: hasActivity ? line52aCents : 0,
    line52bCents: hasActivity ? line52bCents : 0,
    line53aCents: hasActivity ? line53aCents : 0,
    line53bCents: hasActivity ? line53bCents : 0,
    line54aCents: hasActivity ? line54aCents : 0,
    line54bCents: hasActivity ? line54bCents : 0,
    line55AdditionalTaxCents,
    hasActivity,
  };
}
