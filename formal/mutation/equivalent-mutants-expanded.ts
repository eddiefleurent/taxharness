import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

export const EQUIVALENT_MUTANTS_EXPANDED: Readonly<Record<string, EquivalenceEntry>> = {
  ["src/tax/core/form-8863.ts|AOTC_SECOND_TIER_CENTS|const AOTC_SECOND_TIER_CENTS = 200_000;|200_000->200001#1"]: mathEntry(
    "AOTC_SECOND_TIER_CENTS is only passed into applyRate(min(cap, excess), 0.25); roundHalfUp(200_001 * 0.25) === roundHalfUp(200_000 * 0.25) === 50_000 in both cents and wholeDollar modes",
  ),
  ["src/tax/core/form-8863.ts|AOTC_SECOND_TIER_CENTS|const AOTC_SECOND_TIER_CENTS = 200_000;|200_000->199999#1"]: mathEntry(
    "AOTC_SECOND_TIER_CENTS is only passed into applyRate(min(cap, excess), 0.25); roundHalfUp(199_999 * 0.25) === roundHalfUp(200_000 * 0.25) === 50_000 in both cents and wholeDollar modes",
  ),
  ["src/tax/brackets.ts|bracketTaxRational|function bracketTaxRational(taxableCents: number, brackets: TaxBracket[], startingOffsetCents = 0): Rational {|0->1#1"]:
    mathEntry(
      "unreachable default: private helper whose only callers (computeBracketTax and computeScheduleBracketTax) always pass startingOffsetCents explicitly",
    ),
  ["src/tax/brackets.ts|bracketTaxWholeDollarPerSlice|function bracketTaxWholeDollarPerSlice(taxableCents: number, brackets: TaxBracket[], startingOffsetCents = 0): number {|0->1#1"]:
    mathEntry(
      "unreachable default: private helper whose only caller (computePreferentialBracketTax) always passes startingOffsetCents explicitly",
    ),
  ["src/tax/brackets.ts|resolveRegularForm1116RateGroups|const taxableMinusLtcgCents = sumSafeCents([taxable, -zeroFifteenTwentyCents]);|-zeroFifteenTwentyCents->zeroFifteenTwentyCents#1"]:
    mathEntry(
      "when ceiling24Cents <= taxable - zeroFifteenTwentyCents, Math.min(ceiling24Cents, taxable +/- zeroFifteenTwentyCents) equals ceiling24Cents; when ceiling24Cents > taxable - zeroFifteenTwentyCents, ordinaryRateBaseCents >= taxable - zeroFifteenTwentyCents so absorbed >= ncg - zeroFifteenTwentyCents >= s1250 and both worldwide25Cents and worldwide28Cents clamp to 0",
    ),
  ["src/tax/core/self-employment.ts|calculateOwnerSelfEmploymentTax|priorSsWagesCents = 0,|0->1#1"]: mathEntry(
    "unreachable default: private helper whose only two call sites in calculateSelfEmploymentTax unconditionally pass priorSsWagesByOwner?.primary ?? 0 and priorSsWagesByOwner?.spouse ?? 0",
  ),
  ["src/tax/form-5329-part1.ts|evaluateOwnerPartOne|const remaining = Math.max(0, sumSafeCents([annualCap, -emergencyUsedThisYear]));|-emergencyUsedThisYear->emergencyUsedThisYear#1"]:
    mathEntry(
      "emergencyDistributionCount += 1 executes before if (emergencyDistributionCount > 1), so the else branch runs at most once when emergencyUsedThisYear is guaranteed to be 0 (-0 === 0)",
    ),
  ["src/tax/ira-deduction.ts|ownerCompensationCents|excludedForeignEarnedIncomeCents = 0,|0->1#1"]: mathEntry(
    "unreachable default: private helper whose only two call sites in calculateIraDeduction unconditionally pass line(comp.primaryExcludedForeignEarnedIncomeCents ?? 0) and line(comp.spouseExcludedForeignEarnedIncomeCents ?? 0)",
  ),
  ["src/tax/schedule-8812-worksheet-b.ts|coordinateSchedule8812WorksheetB|const taxAfterMortgageInterestCents = sumSafeCents([taxAfterDependentCreditsCents, -mortgageInterestCreditCents]);|-mortgageInterestCreditCents->mortgageInterestCreditCents#1"]:
    mathEntry(
      "inside if (!hasSchedule8812WorksheetBCredits), hasForm8396 is false so finalizeForm8396Credit returns undefined and mortgageInterestCreditCents is always 0 (-0 === 0)",
    ),
  ["src/tax/schedule-8812-worksheet-b.ts|coordinateSchedule8812WorksheetB|const taxAfterAdoptionCreditCents = sumSafeCents([taxAfterMortgageInterestCents, -adoptionNonrefundableCreditCents]);|-adoptionNonrefundableCreditCents->adoptionNonrefundableCreditCents#1"]:
    mathEntry(
      "inside if (!hasSchedule8812WorksheetBCredits), hasForm8839 is false so adoptionCredit has no children or carryforwards and adoptionNonrefundableCreditCents is always 0 (-0 === 0)",
    ),
};
