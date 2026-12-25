import { type EquivalenceEntry, mathEntry, yearCoincidence } from "./equivalent-mutants-ast.ts";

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
  ["src/tax/statutory-exclusions.ts|evaluateStatutoryExclusions|input.reportedInTaxableIncome && totalExcludedReceiptsCents > 0 ? -totalExcludedReceiptsCents : 0;|>->>=#1"]:
    mathEntry("when totalExcludedReceiptsCents === 0, -0 equals 0 under ===, sumSafeCents, and JSON serialization"),
  ["src/tax/state-tax-refund.ts|defaultSaltCapCents|if (input.taxYear === undefined || input.taxYear > 2025) return undefined;|2025->2026#1"]:
    mathEntry("unreachable for 2026: private helper whose only caller effectiveSaltCapCents handles taxYear >= 2026 and returns before calling defaultSaltCapCents"),
  ["src/tax/state-tax-refund.ts|taxableStateTaxRefundCentsForTotal|if (totalBox2Cents <= 0) return 0;|<=-><#1"]:
    mathEntry("when totalBox2Cents === 0, afterSaltCapCents = Math.max(0, 0 - saltExcess) = 0 and Math.min(0, excess, 0) === 0"),
  ["src/tax/state-tax-refund.ts|taxableStateTaxRefundCentsForTotal|worksheet.saltPaidCents !== undefined && saltCapCents !== undefined|&&->||#1"]:
    mathEntry("hasConfirmedPriorYearStateRefundWorksheet returning true with itemizedDeductions !== false guarantees both saltPaidCents and effectiveSaltCapCents are defined"),
  ["src/tax/state-tax-refund.ts|taxableStateTaxRefundCentsForTotal|: 0;|0->1#1"]:
    mathEntry("unreachable fallback: hasConfirmedPriorYearStateRefundWorksheet with itemizedDeductions !== false guarantees both saltPaidCents and saltCapCents are defined"),
  ["src/tax/state-tax-refund.ts|taxableStateTaxRefundCentsForTotal|const excess = worksheet.itemizedExcessOverStandardCents ?? afterSaltCapCents;|worksheet.itemizedExcessOverStandardCents ?? afterSaltCapCents->worksheet.itemizedExcessOverStandardCents#1"]:
    mathEntry("unreachable fallback: hasConfirmedPriorYearStateRefundWorksheet with itemizedDeductions !== false guarantees itemizedExcessOverStandardCents is defined"),
  ['src/tax/health-exclusions.ts|calculateScheduleAMedicalAdditions|const depKey = item.insuredId !== undefined ? `id:${item.insuredId}` : `age:${age ?? "unknown"}`;|age ?? "unknown"->age#1']:
    mathEntry('internal Map key "age:undefined" vs "age:unknown" cannot collide with any numeric "age:<n>" or "id:<str>" key and is never exposed in outputs'),
  ['src/tax/health-exclusions.ts|calculateScheduleAMedicalAdditions|item.owner === "primary" ? usedPrimaryCents : item.owner === "spouse" ? usedSpouseCents : (usedDependentByInsured.get(depKey) ?? 0);|usedDependentByInsured.get(depKey) ?? 0->usedDependentByInsured.get(depKey)#1']:
    mathEntry("capLtcPremiumsCents declares default parameter priorUsedCapCents = 0, so passing undefined from a Map miss binds priorUsedCapCents to 0"),
  ["src/tax/charitable-gifts.ts|computeGiftAnnuityBargainSaleGain|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
    mathEntry("when transferFmv <= 0, cappedAnnuityPv <= 0 so Math.max(0, cappedAnnuityPv - saleBasis) === 0 for both saleBasis = 0 and saleBasis = 1"),
  ["src/tax/charitable-gifts.ts|resolveGiftAnnuityScheduleDGain|if (raw.totalGainCents <= 0) return raw;|<=-><#1"]:
    mathEntry("when raw.totalGainCents === 0, raw is { shortTermGainCents: 0, longTermGainCents: 0, totalGainCents: 0 }, identical to either branch of the final return"),
  ["src/tax/charitable-gifts.ts|calculateSpecializedCharitableGifts|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#1"]:
    mathEntry("for non-negative integer transferFmv === 1: if annuityPv === 0 then cappedAnnuityPv === 0 and roundRational(0n, 1n) === 0; if annuityPv >= 1 then giftValue === 0 so Math.min(0, giftBasis) === 0 regardless of saleBasis"),
  ["src/tax/charitable-gifts.ts|calculateSpecializedCharitableGifts|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
    mathEntry("when transferFmv === 0, giftValue = Math.max(0, 0 - annuityPv) === 0 so Math.min(0, giftBasis) === 0 for both saleBasis = 0 and saleBasis = 1"),
  ["src/tax/charitable-gifts.ts|specializedCharitableWarnings|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#1"]:
    mathEntry("for non-negative integer transferFmv === 1: if annuityPv === 0 then cappedAnnuityPv === 0 and roundRational(0n, 1n) === 0; if annuityPv >= 1 then giftValue === 0 so Math.min(0, giftBasis) === 0 regardless of saleBasis"),
  ["src/tax/charitable-gifts.ts|specializedCharitableWarnings|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
    mathEntry("when transferFmv === 0, giftValue = Math.max(0, 0 - annuityPv) === 0 so Math.min(0, giftBasis) === 0 for both saleBasis = 0 and saleBasis = 1"),
  ["src/tax/qcd.ts|evaluateSpouseQcd|age70HalfOrOlder && Boolean(entry?.splitInterestElection) && !entry?.priorSplitInterestElectionUsed && splitInterestCapCents > 0;|>->>=#1"]:
    mathEntry("when splitInterestCapCents === 0, Math.min(splitInterestClaimedCents, 0) === 0 even if splitInterestEligible evaluates to true"),
  ["src/tax/qcd.ts|evaluateSpouseQcd|age70HalfOrOlder && Boolean(entry?.splitInterestElection) && !entry?.priorSplitInterestElectionUsed && splitInterestCapCents > 0;|0->1#1"]:
    yearCoincidence("across all shipped tax years 2022-2026, qcdSplitInterestCapCents is either 0 (2022) or >= 5_000_000 (2023-2026), never 1 cent"),
  ["src/tax/qcd.ts|evaluateSpouseQcd|if (!age70HalfOrOlder || claimedQcdCents <= 0) {|<=-><#1"]:
    mathEntry("when age70HalfOrOlder is true and claimedQcdCents === 0, falling through yields 0 for all deductions and taxableIraAfterQcdCents === taxableIraBeforeQcdCents, identical to the early return"),
  ["src/tax/qcd.ts|calculateQcd|(qcdInput.spouse.distributionCents > 0 || (qcdInput.spouse.splitInterestDistributionCents ?? 0) > 0)|qcdInput.spouse.splitInterestDistributionCents ?? 0->qcdInput.spouse.splitInterestDistributionCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false, identical to (undefined ?? 0) > 0 === false"),
  ["src/tax/dependent-credits.ts|calculateDependentCredits|if (exclusions.line2bCents > 0 || form2555Magi.hasSection911Benefit) {|0->1#1"]:
    mathEntry("whenever exclusions.line2bCents === 1, resolveForm2555MagiContext reads the same form2555ExclusionCents and sets hasSection911Benefit = true, so the || condition is already true"),
  ["src/tax/dependent-credits.ts|calculateDependentCredits|if (uncollectedFicaCents > 0 || UNCOLLECTED_FICA_BOX12_CODES.some((code) => hasPositiveW2Box12Code(includedW2s, input, code))) {|0->1#1"]:
    mathEntry("whenever uncollectedFicaCents === 1, at least one W-2 in includedW2s has a positive Box 12 A/B/M/N entry, so the .some(...) predicate is already true"),
};
