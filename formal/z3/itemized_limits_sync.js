import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateScheduleA, limitNiitAllocableDeductions } from "../../src/tax/schedule-a.ts";

const RETURN_LINES = [
  "charitableCashDeductibleCents", "charitableNonCashDeductibleCents", "charitableCashCarryoverOutCents", "charitableNonCashCarryoverOutCents",
  "mortgageInterestCents", "secondHomeBoatOrRvQualified", "secondHomeBoatOrRvDisallowedInterestCents", "mortgageInsurancePremiumsEnteredCents",
  "mortgageInsurancePremiumsCents", "mortgageInsurancePremiumsDisallowedCents", "gamblingLossesCents", "gamblingLossesDisallowedCents",
  "investmentInterestCents", "itemizedBeforeSection68Cents", "section68ReductionCents", "itemizedDeductionsCents",
];

export function run(c) {
  const params = taxParamsFor(c.year, c.status);
  const math = makeLineMath(c.mode);
  if (c.kind === "surtax") return limitNiitAllocableDeductions(c.interest, c.stateTax, c.itemized, params, math);
  const scheduleA = calculateScheduleA(c.input, c.agi, params, math);
  return Object.fromEntries(RETURN_LINES.map((line) => [line, scheduleA[line]]));
}
