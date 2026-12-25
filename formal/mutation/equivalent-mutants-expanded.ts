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
  ["src/tax/core/charitable-gifts.ts|computeGiftAnnuityBargainSaleGain|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
    mathEntry("when transferFmv <= 0, cappedAnnuityPv <= 0 so Math.max(0, cappedAnnuityPv - saleBasis) === 0 for both saleBasis = 0 and saleBasis = 1"),
  ["src/tax/core/charitable-gifts.ts|resolveGiftAnnuityScheduleDGain|if (raw.totalGainCents <= 0) return raw;|<=-><#1"]:
    mathEntry("when raw.totalGainCents === 0, raw is { shortTermGainCents: 0, longTermGainCents: 0, totalGainCents: 0 }, identical to either branch of the final return"),
  ["src/tax/core/charitable-gifts.ts|calculateSpecializedCharitableGifts|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#1"]:
    mathEntry("for non-negative integer transferFmv === 1: if annuityPv === 0 then cappedAnnuityPv === 0 and roundRational(0n, 1n) === 0; if annuityPv >= 1 then giftValue === 0 so Math.min(0, giftBasis) === 0 regardless of saleBasis"),
  ["src/tax/core/charitable-gifts.ts|calculateSpecializedCharitableGifts|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
    mathEntry("when transferFmv === 0, giftValue = Math.max(0, 0 - annuityPv) === 0 so Math.min(0, giftBasis) === 0 for both saleBasis = 0 and saleBasis = 1"),
  ["src/tax/core/charitable-gifts.ts|specializedCharitableWarnings|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#1"]:
    mathEntry("for non-negative integer transferFmv === 1: if annuityPv === 0 then cappedAnnuityPv === 0 and roundRational(0n, 1n) === 0; if annuityPv >= 1 then giftValue === 0 so Math.min(0, giftBasis) === 0 regardless of saleBasis"),
  ["src/tax/core/charitable-gifts.ts|specializedCharitableWarnings|const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;|0->1#2"]:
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
  ["src/tax/form-1099q.ts|calculateForm1099Qs|priorRothRolloverCents: 0,|0->1#1"]: yearCoincidence(
    "across all shipped tax years 2022-2026, annual IRA contribution limit (<= 750_000 cents) is strictly below FORM_1099Q_ROTH_LIFETIME_CAP_CENTS - 1 (3_499_999 cents), so when priorRothRolloverCents is 0 the annual cap always binds before the 1-cent lifetime difference",
  ),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|availableAnnualRothCents: 0,|0->1#1"]: mathEntry(
    "placeholder overwritten unconditionally by state.availableAnnualRothCents = Math.max(...) before any reader inspects it",
  ),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|remainingAnnualRothCents: 0,|0->1#1"]: mathEntry(
    "placeholder overwritten unconditionally by state.remainingAnnualRothCents = state.availableAnnualRothCents before any reader inspects it",
  ),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|remainingLifetimeRothCents: 0,|0->1#1"]: mathEntry(
    "placeholder overwritten unconditionally by state.remainingLifetimeRothCents = Math.max(...) before any reader inspects it",
  ),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|if (excessRollover > 0 && requestedRollover > 0) {|>->>=#2"]: mathEntry(
    "eligibleRollover is non-negative and at most requestedRollover, so excessRollover = requestedRollover - eligibleRollover > 0 already implies requestedRollover > 0",
  ),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|gross <= 0 ? 0 : earnings <= 0 ? 0 : roundRational(BigInt(earnings) * BigInt(sumSafeCents([gross, -excluded])), BigInt(gross));|<=-><#2"]:
    mathEntry("when earnings === 0 and gross > 0, roundRational(0n * BigInt(gross - excluded), BigInt(gross)) === 0 identically"),
  ["src/tax/form-1099q.ts|calculateForm1099Qs|const penaltyBase = Math.max(0, sumSafeCents([taxableEarnings, -line(form.penaltyExceptionAmountCents)]));|0->1#1"]:
    mathEntry("penaltyBase is only multiplied by 1/10 (10%), and applyRationalRate(1, 1n, 10n) === 0 === applyRationalRate(0, 1n, 10n) in both cents and wholeDollar modes"),
  ["src/tax/form-4137-8919.ts|form4137EmployersFor|sumSafeCents([form.cashTipsReceivedCents, form.tipsReportedToEmployerCents, form.tipsUnder20MonthlyCents, form.allocatedTipsCents]) >|>->>=#1"]:
    mathEntry("when all four non-negative singleton tip fields are 0, including an all-zero singleton adds 0 to every Form 4137 numeric sum and Form4137Result exposes no employer list"),
  ["src/tax/form-4137-8919.ts|calculateForms4137And8919|const line10of8919 = input.form8919 ? Math.min(wages8919Line6, line9of8919) : 0;|0->1#1"]:
    mathEntry("the false branch runs only when input.form8919 is falsy, and line10of8919 / line11of8919 / line12of8919 are only read inside if (input.form8919)"),
  ["src/tax/form-8815.ts|calculateForm8815|totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0|<=-><#1"]:
    mathEntry("interestRedeemedCents = Math.min(raw, totalProceedsCents), so when totalProceedsCents === 0 the second disjunct interestRedeemedCents <= 0 is already true"),
  ["src/tax/form-8815.ts|calculateForm8815|totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0|||->&&#1"]:
    mathEntry("when totalProceedsCents === 0 then interestRedeemedCents <= 0 is also true; when totalProceedsCents > 0 and interestRedeemedCents === 0 both branches of the inner ternary evaluate to 0"),
  ["src/tax/form-8815.ts|calculateForm8815|totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0|<=-><#2"]:
    mathEntry("when interestRedeemedCents === 0 and totalProceedsCents > 0, both branches of the inner ternary return 0 identically"),
  ["src/tax/form-8815.ts|calculateForm8815|totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0|||->&&#2"]:
    mathEntry("when netQualifiedExpensesCents === 0 and totalProceedsCents > 0, roundRational(interest * 0, proceeds) === 0; when totalProceedsCents === 0 and netQualifiedExpensesCents > 0, interestRedeemedCents <= 0 returns 0"),
  ["src/tax/form-8815.ts|calculateForm8815|totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0|<=-><#3"]:
    mathEntry("when netQualifiedExpensesCents === 0 and totalProceedsCents > 0, 0 >= totalProceedsCents is false and roundRational(interest * 0, proceeds) === 0"),
  ["src/tax/form-8815.ts|calculateForm8815|: netQualifiedExpensesCents >= totalProceedsCents|>=->>#1"]:
    mathEntry("when netQualifiedExpensesCents === totalProceedsCents > 0, roundRational(BigInt(interest) * BigInt(proceeds), BigInt(proceeds)) === interest identically"),
  ["src/tax/form-8958.ts|calculateForm8958|reported.totalWithheldCents !== 0 |||||->&&#1"]:
    mathEntry("hasReportedActivity is only consulted when missingReportedCategories.length === 0 && lines.length === 0, which already implies totalWithheldCents, stateTaxRefundCents, and otherReportedIncomeCents are all 0"),
  ["src/tax/form-8958.ts|calculateForm8958|reported.stateTaxRefundCents !== 0 |||||->&&#1"]:
    mathEntry("hasReportedActivity is only consulted when missingReportedCategories.length === 0 && lines.length === 0, which already implies totalWithheldCents, stateTaxRefundCents, and otherReportedIncomeCents are all 0"),
  ["src/tax/form-8958.ts|evaluateForm8958FromEngine|const confirmedTaxableRefundCents = hasConfirmedPriorYearStateRefundWorksheet(input) ? line(taxableStateTaxRefundCents(input)) : 0;|0->1#1"]:
    mathEntry("confirmedTaxableRefundCents is only read inside true branches of hasConfirmedPriorYearStateRefundWorksheet(input), so the false-branch fallback is unread"),
  ["src/tax/form-8958.ts|evaluateForm8958FromEngine|scheduleFNetProfitCents: sources.scheduleFNetProfitCents ?? 0,|sources.scheduleFNetProfitCents ?? 0->sources.scheduleFNetProfitCents#1"]:
    mathEntry("FORM_8958_LINE_SPECS line 5 already applies s.scheduleFNetProfitCents ?? 0, so forwarding undefined produces the identical 0"),
  ["src/tax/irc-1341.ts|resolveDeductionsWithIrc1341|const taxableIncomeCents = Math.max(0, sumSafeCents([taxableBeforeQbiCents, -d.qbiDeductionCents]));|0->1#1"]:
    mathEntry("taxableIncomeCents is only passed to calculateScheduleDTaxWorksheet, where 10% of 1 cent rounds to 0 identically to 0 cents in both cents and wholeDollar modes"),
  ["src/tax/irc-1341.ts|resolveDeductionsWithIrc1341|repaidCents > IRC_1341_THRESHOLD_CENTS ? runDeductions({ ...baseLine16Extras, irc1341DeductionCents: repaidCents }) : baseDed;|>->>=#1"]:
    mathEntry("when repaidCents === IRC_1341_THRESHOLD_CENTS (300_000), evaluateIrc1341 returns early with method 'none' without using dedPath, so ded remains baseDed"),
  ["src/tax/schedule-h.ts|calculateScheduleH|const thresholdCents = SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[params.taxYear] ?? SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] ?? 0;|SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[params.taxYear] ?? SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] ?? 0->SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[params.taxYear] ?? SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026]#1"]:
    mathEntry("SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] is statically defined as 300_000, so the trailing ?? 0 fallback is unreachable"),
  ["src/tax/schedule-h.ts|calculateScheduleH|const thresholdCents = SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[params.taxYear] ?? SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] ?? 0;|0->1#1"]:
    mathEntry("SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] is statically defined as 300_000, so the trailing ?? 0 fallback is unreachable"),
  ["src/tax/schedule-h.ts|calculateScheduleH|const subjectEmployeeList = subjectEmployees ?? [];|subjectEmployees ?? []->subjectEmployees#1"]:
    mathEntry("subjectEmployeeList is only read inside ternary true branches guarded by employees, where subjectEmployees is always a defined array"),
  ["src/tax/schedule-h.ts|calculateScheduleH|: 0;|0->1#1"]:
    mathEntry("in aggregate mode knownQuarterlyCents is only tested via knownQuarterlyCents < SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS (100_000), where both 0 and 1 are true"),
  ["src/tax/schedule-h.ts|calculateScheduleH|const stateCreditBps = Math.min(input.stateUnemploymentCreditRateBps ?? 540, 540);|540->541#1"]:
    mathEntry("Math.min(541, 540) === 540 === Math.min(540, 540) identically"),
  ["src/tax/schedule-h.ts|calculateScheduleH|const futaNetRateBps = Math.max(0, 600 - stateCreditBps);|0->1#1"]:
    mathEntry("stateCreditBps is capped at 540 on the preceding line, so 600 - stateCreditBps >= 60 >= 1 unconditionally"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasWorthless = (worthlessInput?.length ?? 0) > 0;|worthlessInput?.length ?? 0->worthlessInput?.length#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasWorthless = (worthlessInput?.length ?? 0) > 0;|0->1#1"]:
    mathEntry("hasWorthless only gates an early return undefined; an undefined or empty worthlessInput still maps to empty worthlessSecurities, so the later length === 0 && length === 0 check returns the same undefined"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasWorthless = (worthlessInput?.length ?? 0) > 0;|>->>=#1"]:
    mathEntry("hasWorthless only gates an early return undefined; an undefined or empty worthlessInput still maps to empty worthlessSecurities, so the later length === 0 && length === 0 check returns the same undefined"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasBadDebt = (badDebtInput?.length ?? 0) > 0;|badDebtInput?.length ?? 0->badDebtInput?.length#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasBadDebt = (badDebtInput?.length ?? 0) > 0;|0->1#1"]:
    mathEntry("hasBadDebt only gates an early return undefined; an undefined or empty badDebtInput still maps to empty nonbusinessBadDebts, so the later length === 0 && length === 0 check returns the same undefined"),
  ["src/tax/capital-loss-special.ts|calculateCapitalLossSpecial|const hasBadDebt = (badDebtInput?.length ?? 0) > 0;|>->>=#1"]:
    mathEntry("hasBadDebt only gates an early return undefined; an undefined or empty badDebtInput still maps to empty nonbusinessBadDebts, so the later length === 0 && length === 0 check returns the same undefined"),
  ["src/tax/form-6252.ts|calculateForm6252|let priorRecognizedGainCents = 0;|0->1#1"]:
    mathEntry("the initializer survives only when no override applies and contract price or gross profit is 0, where recognizedInstallmentGainCents is 0 and every Math.min(gain, remaining) character split is 0 regardless of the prior gain"),
  ["src/tax/form-6252.ts|calculateForm6252|} else if (contractPriceCents > 0 && grossProfitCents > 0) {|>->>=#1"]:
    mathEntry("grossProfitCents > 0 implies contractPriceCents >= grossProfitCents > 0 (proved in form_6252_sync.py), so a zero contract price never reaches a true second operand"),
  ["src/tax/form-6252.ts|calculateForm6252|} else if (contractPriceCents > 0 && grossProfitCents > 0) {|&&->||#1"]:
    mathEntry("grossProfitCents > 0 implies contractPriceCents > 0, and with contractPriceCents > 0 and grossProfitCents === 0 the branch computes ratio, prior, recognized, and remaining gain as 0, identical to the initializers"),
  ["src/tax/form-6252.ts|calculateForm6252|} else if (contractPriceCents > 0 && grossProfitCents > 0) {|>->>=#2"]:
    mathEntry("with contractPriceCents > 0 and grossProfitCents === 0 the branch computes ratio, prior, recognized, and remaining gain as 0, identical to the initializers"),
  ["src/tax/form-6252.ts|calculateForm6252|grossProfitRatio = Math.min(1, Math.max(0, grossProfitCents / contractPriceCents));|1->2#1"]:
    mathEntry("grossProfitCents <= contractPriceCents inside this branch (proved in form_6252_sync.py), so the quotient never exceeds 1 and neither upper clamp binds"),
  ["src/tax/form-8824.ts|calculateForm8824|: (section121Context?.applicableCapCents ?? 0)|section121Context?.applicableCapCents ?? 0->section121Context?.applicableCapCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent; the cap is read again only after that comparison is true"),
  ["src/tax/form-8824.ts|calculateForm8824|: 0;|0->1#1"]:
    mathEntry("this fallback applies only when input.combinedSection121Exclusion is false, and the cap is read only behind input.combinedSection121Exclusion &&"),
  ["src/tax/form-8824.ts|calculateForm8824|input.combinedSection121Exclusion && applicableSection121CapCents > 0 && realizedGainOrLossCents > 0|&&->||#1"]:
    mathEntry("the cap is 0 unless combinedSection121Exclusion is true, so only combined exchanges gain coordination; coordination with a zero cap or no realized gain excludes 0 and yields the same recognized gain and new basis as the uncoordinated path (form_8824_sync.py models coordination unconditionally and matches the engine)"),
  ["src/tax/form-8824.ts|calculateForm8824|input.combinedSection121Exclusion && applicableSection121CapCents > 0 && realizedGainOrLossCents > 0|>->>=#1"]:
    mathEntry("coordination with a zero cap or no realized gain excludes 0 and yields the same recognized gain and new basis as the uncoordinated path (form_8824_sync.py models coordination unconditionally and matches the engine)"),
  ["src/tax/form-8824.ts|calculateForm8824|input.combinedSection121Exclusion && applicableSection121CapCents > 0 && realizedGainOrLossCents > 0|&&->||#2"]:
    mathEntry("the added cases have a realized gain but a zero cap, since the cap is 0 unless combinedSection121Exclusion is true; coordination with a zero cap or no realized gain excludes 0 and yields the same recognized gain and new basis as the uncoordinated path (form_8824_sync.py models coordination unconditionally and matches the engine)"),
  ["src/tax/form-8824.ts|calculateForm8824|input.combinedSection121Exclusion && applicableSection121CapCents > 0 && realizedGainOrLossCents > 0|>->>=#2"]:
    mathEntry("coordination with a zero cap or no realized gain excludes 0 and yields the same recognized gain and new basis as the uncoordinated path (form_8824_sync.py models coordination unconditionally and matches the engine)"),
  ["src/tax/involuntary-conversion.ts|calculateInvoluntaryConversion|replacementPropertyCostCents > 0 ? Math.max(0, sumSafeCents([replacementPropertyCostCents, -deferredGainCents])) : 0;|>->>=#1"]:
    mathEntry("when replacementPropertyCostCents === 0, deferredGainCents >= 0 makes Math.max(0, 0 - deferredGainCents) === 0, identical to the false branch"),
  ["src/tax/involuntary-conversion.ts|form4684GainOffsetsFor|const gainCents = conversion ? Math.max(0, sumSafeCents([conversion.grossProceedsCents, -conversion.adjustedBasisCents])) : 0;|0->1#2"]:
    mathEntry("when conversion is undefined, personal and business are both false, so gainCents is never read"),
  ["src/tax/section-1045.ts|isWithin60DayWindow|if (!sold || !replacement) return true;|||->&&#1"]:
    mathEntry("dayNumber returns undefined for a missing date, so the next guard returns the same true when only one date is absent"),
  ["src/tax/section-1045.ts|applySection1045ToLots|const hasRollover = lots.some((lot) => (lot.section1045RolloverCostCents ?? 0) > 0);|lot.section1045RolloverCostCents ?? 0->lot.section1045RolloverCostCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/section-1045.ts|applySection1045ToLots|const hasRollover = lots.some((lot) => (lot.section1045RolloverCostCents ?? 0) > 0);|0->1#1"]:
    mathEntry("hasRollover only gates an early return; without a positive replacement cost every lot takes the replacementCostCents <= 0 branch, so the results.length === 0 return yields the same lots, undefined summary, and empty warnings"),
  ["src/tax/section-1045.ts|applySection1045ToLots|const hasRollover = lots.some((lot) => (lot.section1045RolloverCostCents ?? 0) > 0);|>->>=#1"]:
    mathEntry("hasRollover only gates an early return; without a positive replacement cost every lot takes the replacementCostCents <= 0 branch, so the results.length === 0 return yields the same lots, undefined summary, and empty warnings"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|const weights = [passive?.allowedCreditCents ?? 0, general?.allowedCreditCents ?? 0];|general?.allowedCreditCents ?? 0->general?.allowedCreditCents#1"]:
    mathEntry("private helper whose only caller runs after hasGeneral is established and always passes a computed general result, so the nullish fallback is unreachable"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|const weights = [passive?.allowedCreditCents ?? 0, general?.allowedCreditCents ?? 0];|0->1#2"]:
    mathEntry("private helper whose only caller runs after hasGeneral is established and always passes a computed general result, so the nullish fallback is unreachable"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|if (regularTaxCapAppliedCents > 0) {|>->>=#1"]:
    mathEntry("at 0 the added branch allocates 0 across the categories; allocateProportionallyExact returns 0 for every weight when the total is not positive, so each credit and carryover is rebuilt unchanged"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|const [passiveReduction = 0, generalReduction = 0] = allocateProportionallyExact(|0->1#1"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|const [passiveReduction = 0, generalReduction = 0] = allocateProportionallyExact(|0->1#2"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|generalAllowedCreditCents: generalResult?.allowedCreditCents ?? 0,|generalResult?.allowedCreditCents ?? 0->generalResult?.allowedCreditCents#1"]:
    mathEntry("private helper whose only caller runs after hasGeneral is established and always passes a computed general result, so the nullish fallback is unreachable"),
  ["src/tax/form-1116-baskets.ts|combineBaskets|generalAllowedCreditCents: generalResult?.allowedCreditCents ?? 0,|0->1#1"]:
    mathEntry("private helper whose only caller runs after hasGeneral is established and always passes a computed general result, so the nullish fallback is unreachable"),
  ["src/tax/form-1116-baskets.ts|resolveForeignTaxCredit|hasPassiveHistory || rawForeignPassive !== undefined || ctx.foreignTaxPaidCents > 0 || (ctx.priorCarryforwardCents ?? 0) > 0|ctx.priorCarryforwardCents ?? 0->ctx.priorCarryforwardCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/form-1116-baskets.ts|resolveForeignTaxCredit|...(generalLedger && { vintagePriorCents: generalPriorCents }),|&&->||#1"]:
    mathEntry("the prior carryover is already a nonnegative rounded line amount and line rounding is idempotent, so calculateForm1116PassiveCredit derives the same prior from vintagePriorCents and from priorCarryforwardCents; the other ledger properties are never read"),
  ["src/tax/form-1116-extended.ts|computeCategoryBasket|allowCarryover = true,|true->false#1"]:
    mathEntry("unreachable default: private helper whose three call sites all pass allowCarryover explicitly"),
  ["src/tax/form-1116-extended.ts|computeCategoryBasket|...(hasVintageLedger && allowCarryover && { vintagePriorCents: priorCents }),|&&->||#1"]:
    mathEntry("the prior carryover is already a nonnegative rounded line amount and line rounding is idempotent, so calculateForm1116PassiveCredit derives the same prior from vintagePriorCents and from priorCarryforwardCents; section 951A passes false for both flags and is unchanged"),
  ["src/tax/form-1116-extended.ts|computeCategoryBasket|...(hasVintageLedger && allowCarryover && { vintagePriorCents: priorCents }),|&&->||#2"]:
    mathEntry("the prior carryover is already a nonnegative rounded line amount and line rounding is idempotent, so calculateForm1116PassiveCredit derives the same prior from vintagePriorCents and from priorCarryforwardCents; section 951A gains only a prior of 0, which it already has"),
  ["src/tax/form-1116-extended.ts|combineAllBaskets|if (regularTaxCapAppliedCents > 0) {|>->>=#1"]:
    mathEntry("at 0 the added branch allocates 0 across the categories; allocateProportionallyExact returns 0 for every weight when the total is not positive, so each credit and carryover is rebuilt unchanged; section 951A carryforward is already 0"),
  ["src/tax/form-1116-extended.ts|combineAllBaskets|const [pRed = 0, gRed = 0, bRed = 0, sRed = 0] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);|0->1#1"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-extended.ts|combineAllBaskets|const [pRed = 0, gRed = 0, bRed = 0, sRed = 0] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);|0->1#2"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-extended.ts|combineAllBaskets|const [pRed = 0, gRed = 0, bRed = 0, sRed = 0] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);|0->1#3"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-extended.ts|combineAllBaskets|const [pRed = 0, gRed = 0, bRed = 0, sRed = 0] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);|0->1#4"]:
    mathEntry("unreachable destructuring default: allocateProportionallyExact returns exactly one defined number per weight, and the weights array has as many entries as the pattern"),
  ["src/tax/form-1116-extended.ts|resolveExtendedForm1116Baskets|hasPassiveHistory || rawForeignPassive !== undefined || ctx.foreignTaxPaidCents > 0 || (ctx.priorCarryforwardCents ?? 0) > 0|ctx.priorCarryforwardCents ?? 0->ctx.priorCarryforwardCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/form-1116-extended.ts|resolveExtendedForm1116Baskets|!!generalLedger,|!!generalLedger->!generalLedger#1"]:
    mathEntry("the prior carryover is already a nonnegative rounded line amount and line rounding is idempotent, so calculateForm1116PassiveCredit derives the same prior from vintagePriorCents and from priorCarryforwardCents"),
  ["src/tax/form-1116-extended.ts|resolveExtendedForm1116Baskets|!!branchLedger,|!!branchLedger->!branchLedger#1"]:
    mathEntry("the prior carryover is already a nonnegative rounded line amount and line rounding is idempotent, so calculateForm1116PassiveCredit derives the same prior from vintagePriorCents and from priorCarryforwardCents"),
  ["src/tax/form-1116-extended.ts|resolveExtendedForm1116Baskets|0,|0->1#1"]:
    mathEntry("section 951A passes allowCarryover = false, so computeCategoryBasket replaces the prior with 0 and never reads this argument"),
  ["src/tax/form-1116-extended.ts|resolveExtendedForm1116Baskets|false,|false->true#1"]:
    mathEntry("section 951A passes allowCarryover = false, which already suppresses vintagePriorCents regardless of the ledger flag"),
  ["src/tax/form-1116-warnings.ts|form1116PartOneWarnings|((input.foreignGeneralIncomeCents ?? 0) > 0 && input.foreignGeneralExpensesCents === undefined) |||input.foreignGeneralIncomeCents ?? 0->input.foreignGeneralIncomeCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/form-1116-warnings.ts|form1116PartOneWarnings|((input.foreignBranchIncomeCents ?? 0) > 0 && input.foreignBranchExpensesCents === undefined);|input.foreignBranchIncomeCents ?? 0->input.foreignBranchIncomeCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent"),
  ["src/tax/form-5695.ts|applyPercent|return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;|>->>=#1"]:
    mathEntry("cents is a nonnegative line amount; at cents === 0 the added call rounds 0 / 100 to 0, identical to the false branch"),
  ["src/tax/form-5695.ts|applyPercent|return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;|0->1#1"]:
    yearCoincidence("differs only at 1 cent, where the credit is rate / 100 of a cent and rounds half-up to 0 for every percentage below 50; all shipped Form 5695 percentages are 0-49 (guarded for every tax year)"),
  ["src/tax/form-5695.ts|applyPercent|return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;|&&->||#1"]:
    mathEntry("both operands are nonnegative, and when either is 0 the added call rounds 0 / 100 to 0, identical to the false branch"),
  ["src/tax/form-5695.ts|applyPercent|return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;|>->>=#2"]:
    mathEntry("at ratePercent === 0 the added call rounds 0 / 100 to 0, identical to the false branch"),
  ["src/tax/form-5695.ts|applyPercent|return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;|0->1#2"]:
    yearCoincidence("differs only at a 1 percent rate, and no shipped Form 5695 Part I or Part II percentage is 1 (guarded for every tax year)"),
  ["src/tax/form-5695.ts|computeExteriorDoors|const mostExpensiveDoorCostCents = doorList[0] ?? 0;|doorList[0] ?? 0->doorList[0]#1"]:
    mathEntry("doorList is never empty here: it holds a positive itemized cost, the aggregate cost, or an even split across at least two doors, so the fallback is unreachable"),
  ["src/tax/form-5695.ts|computeExteriorDoors|const mostExpensiveDoorCostCents = doorList[0] ?? 0;|0->1#2"]:
    mathEntry("doorList is never empty here: it holds a positive itemized cost, the aggregate cost, or an even split across at least two doors, so the fallback is unreachable"),
  ["src/tax/form-5695.ts|calculateForm5695PartII|params.taxYear >= 2026 ? \"FORM_5695_PART_II_REPEALED_2026\" : \"FORM_5695_PART_II_INACTIVE_YEAR\",|2026->2025#1"]:
    yearCoincidence("evaluated only when Part II is neither pre-IRA nor active, and no shipped tax year before 2026 has an inactive Part II (guarded for every tax year)"),
  ["src/tax/form-5695.ts|calculateForm5695PartII|params.taxYear >= 2026|2026->2025#1"]:
    yearCoincidence("evaluated only when Part II is neither pre-IRA nor active, and no shipped tax year before 2026 has an inactive Part II (guarded for every tax year)"),
  ["src/tax/form-5695.ts|calculateForm5695PartI|const priorYearCarryforwardCents = p.partICarryforwardAllowed ? line(input.priorYearCarryforwardCents) : 0;|0->1#1"]:
    yearCoincidence("unreachable fallback: IRC 25D(c) carryforwards are allowed in every shipped tax year, including after the 2025 expenditure sunset (guarded for every tax year)"),
  ["src/tax/section-83i.ts|section83iElectionTimely|if (electionDay === undefined || acquiredDay === undefined) return false;|||->&&#1"]: mathEntry(
    "when exactly one day is undefined, delta is NaN and both window comparisons are false, returning the same false as the guard",
  ),
  ["src/tax/section-83i.ts|section83iW2Warnings|: electionDay < acquiredDay|<-><=#1"]: mathEntry(
    "this branch is only reached for an untimely election with both days defined, so delta is never 0 and < matches <=",
  ),
  ["src/tax/occupation-rules.ts|calculatePublicSafety402l|if (premiumsCents <= 0) continue;|<=-><#1"]: mathEntry(
    "when premiumsCents === 0, excludedCents = Math.min(remaining[owner], 0, baseTaxableCents) <= 0 and the immediate if (excludedCents <= 0) continue skips the form identically",
  ),
  ["src/tax/occupation-rules.ts|evaluateClergyTax|} else if (housingAllowanceCents > 0) {|>->>=#1"]: mathEntry(
    "when housingAllowanceCents === 0 and !form4361Approved the function already returned undefined on line 75, so every non-4361 path reaching else if has housingAllowanceCents > 0",
  ),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|const hasPassive = (input.passiveActivities?.length ?? 0) > 0;|input.passiveActivities?.length ?? 0->input.passiveActivities?.length#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|const hasPassive = (input.passiveActivities?.length ?? 0) > 0;|0->1#1"]:
    mathEntry("hasPassive is only read in hasPassive && passiveActivities?.[0]; when input.passiveActivities is undefined, passiveActivities?.[0] is undefined so the conjunction remains false"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|const hasPassive = (input.passiveActivities?.length ?? 0) > 0;|>->>=#1"]:
    mathEntry("hasPassive is only read in hasPassive && passiveActivities?.[0]; when passiveActivities is empty, passiveActivities?.[0] is undefined so the conjunction remains false"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|passiveActivities = (passiveActivities ?? []).map((a, i) =>|passiveActivities ?? []->passiveActivities#1"]:
    mathEntry("inside the else branch of if (!activity) where activity = passiveActivities?.[index], passiveActivities is guaranteed to be a defined array"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|const nonRoyalty = props.map((p, i) => (isScheduleERoyaltyProperty(p) ? -1 : i)).filter((i) => i >= 0);|1->2#1"]:
    mathEntry("both -1 and -2 are negative sentinel indices filtered out identically by .filter((i) => i >= 0)"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|} else if (props.length > 0) {|0->1#1"]:
    mathEntry("preceding branches handle nonRoyalty.length === 1 and (props.length > 0 && nonRoyalty.length === 0), so reaching this branch with props.length > 0 implies nonRoyalty.length >= 2 and props.length >= 2"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|} else if (hasPassive && passiveActivities?.[0]) {|&&->||#1"]:
    mathEntry("passiveActivities is only mapped in place preserving array length and non-null object elements, so hasPassive === Boolean(passiveActivities?.[0]) unconditionally"),
  ["src/tax/form-8582-depreciation.ts|applyScheduleEDepreciation|passiveActivities = (passiveActivities ?? []).map((a, i) =>|passiveActivities ?? []->passiveActivities#2"]:
    mathEntry("guarded by hasPassive && passiveActivities?.[0], so passiveActivities is guaranteed to be a defined array"),
  ["src/tax/se-benefits.ts|calculateSeRetirementDeduction|const remaining415cCents = Math.max(0, sumSafeCents([yearLimits.section415cLimitCents, -regularEmployeeDeferralCents]));|0->1#1"]:
    mathEntry("regularEmployeeDeferralCents <= electiveDeferral402gCents < section415cLimitCents by statutory IRC 402(g)/415(c) structure, so section415cLimitCents - regularEmployeeDeferralCents is always strictly positive"),
  ["src/tax/se-benefits.ts|calculateSeHealthInsuranceDeduction|health.eligibleMonths !== undefined && health.eligibleMonths < 12|&&->||#1"]:
    mathEntry("when eligibleMonths is undefined, undefined < 12 is false so both conditions are false; when eligibleMonths === 12, applyRationalRate(cents, 12n, 12n) equals line-rounded cents identically"),
  ["src/tax/se-benefits.ts|calculateSeHealthInsuranceDeduction|health.eligibleMonths !== undefined && health.eligibleMonths < 12|<-><=#1"]:
    mathEntry("when eligibleMonths === 12, applyRationalRate(cents, 12n, 12n) equals line-rounded cents in both cents and wholeDollar modes"),
  ["src/tax/se-benefits.ts|calculateSeHealthInsuranceDeduction|health.eligibleMonths !== undefined && health.eligibleMonths < 12|12->13#1"]:
    mathEntry("eligibleMonths is bounded to calendar months 0..12, and at 12 applyRationalRate(cents, 12n, 12n) equals line-rounded cents identically"),
  ["src/tax/schedule-c-safe-harbors.ts|allocatePercentCents|if (amountCents <= 0 || percent <= 0) return 0;|<=-><#1"]:
    mathEntry("when amountCents === 0, applyRationalRate(0, scaled, 1_000_000n) === 0 and the percent >= 100 branch also returns 0"),
  ["src/tax/schedule-c-safe-harbors.ts|allocatePercentCents|if (amountCents <= 0 || percent <= 0) return 0;|||->&&#1"]:
    mathEntry("when either amountCents === 0 or percent === 0, falling through yields 0 * scaled or amount * 0 which rounds to 0 identically"),
  ["src/tax/schedule-c-safe-harbors.ts|allocatePercentCents|if (amountCents <= 0 || percent <= 0) return 0;|<=-><#2"]:
    mathEntry("when percent === 0, rateToRational(0) has num 0n so applyRationalRate(amountCents, 0n, 1_000_000n) === 0 identically"),
  ["src/tax/schedule-c-safe-harbors.ts|allocatePercentCents|if (percent >= 100) return amountCents;|>=->>#1"]:
    mathEntry("when percent === 100, scaled === 1_000_000n and applyRationalRate(amountCents, 1_000_000n, 1_000_000n) equals line-rounded amountCents"),
  ["src/tax/schedule-c-safe-harbors.ts|allocatePercentCents|if (percent >= 100) return amountCents;|100->101#1"]:
    mathEntry("business-use percentage is bounded to [0, 100], and at 100 applyRationalRate(amountCents, 1_000_000n, 1_000_000n) equals line-rounded amountCents"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCDeMinimis|if (unitCents <= 0 || item.quantity <= 0) continue;|<=-><#2"]:
    mathEntry("when item.quantity === 0, totalCents === 0 and incrementing item counts or totals by 0 leaves every accumulator unchanged"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCDeMinimis|if (excludedOverThresholdCents > 0) {|0->1#1"]:
    mathEntry("items are only added to excludedOverThresholdCents when unitCents > thresholdCents (>= 250_000) and quantity >= 1, so any positive excludedOverThresholdCents is >= 250_001 > 1"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCAugustaRule|const grossRentCents = daysRented > 0 && dailyFairMarketRentCents > 0 ? Number(BigInt(daysRented) * BigInt(dailyFairMarketRentCents)) : 0;|>->>=#1"]:
    mathEntry("when daysRented === 0, Number(0n * BigInt(dailyFairMarketRentCents)) === 0 identically"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCAugustaRule|const grossRentCents = daysRented > 0 && dailyFairMarketRentCents > 0 ? Number(BigInt(daysRented) * BigInt(dailyFairMarketRentCents)) : 0;|&&->||#1"]:
    mathEntry("for non-negative daysRented and dailyFairMarketRentCents, when either factor is 0 their product is 0 identically"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCAugustaRule|const grossRentCents = daysRented > 0 && dailyFairMarketRentCents > 0 ? Number(BigInt(daysRented) * BigInt(dailyFairMarketRentCents)) : 0;|>->>=#2"]:
    mathEntry("when dailyFairMarketRentCents === 0, Number(BigInt(daysRented) * 0n) === 0 identically"),
  ["src/tax/schedule-c-safe-harbors.ts|calculateScheduleCAugustaRule|const linkedDays = linkedProp?.fairRentalDays ?? daysRented;|linkedProp?.fairRentalDays ?? daysRented->linkedProp?.fairRentalDays#1"]:
    mathEntry("linkedDays is only read in daysRented > 14 || linkedDays > 14; when linkedProp?.fairRentalDays is undefined, daysRented > 14 || undefined > 14 is identical to daysRented > 14 || daysRented > 14"),
  ["src/tax/schedule-c-breaks.ts|effectiveScheduleCCarAndTruckCents|const firstCents = firstMiles > 0 ? math.roundRational(BigInt(firstMiles) * BigInt(mileage.centsPerMileTenths), 10n) : 0;|>->>=#1"]:
    mathEntry("when firstMiles === 0, math.roundRational(0n, 10n) === 0 identically"),
  ["src/tax/schedule-c-breaks.ts|effectiveScheduleCCarAndTruckCents|secondMiles > 0 && mileage.secondHalfCentsPerMileTenths !== undefined|>->>=#1"]:
    mathEntry("when secondMiles === 0 and secondHalfCentsPerMileTenths is defined, math.roundRational(0n, 10n) === 0 identically"),
  ["src/tax/schedule-c-breaks.ts|effectiveScheduleCCarAndTruckCents|secondMiles > 0 && mileage.secondHalfCentsPerMileTenths !== undefined|&&->||#1"]:
    mathEntry("secondHalfBusinessMiles returns 0 whenever secondHalfCentsPerMileTenths is undefined, so secondMiles > 0 implies secondHalfCentsPerMileTenths !== undefined, and secondMiles === 0 yields 0"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|monthsInCurrentYear = Math.max(0, 13 - placed.month);|0->1#1"]:
    mathEntry("parseStartupDate clamps placed.month to [1, 12], so 13 - placed.month is always in [1, 12] >= 1"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (amortizableBasisCents > 0 && monthsInCurrentYear > 0) {|>->>=#1"]:
    mathEntry("when amortizableBasisCents === 0, rawAmort = roundRational(0n, 180n) = 0 and Math.min(0, 0) === 0"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (amortizableBasisCents > 0 && monthsInCurrentYear > 0) {|0->1#1"]:
    mathEntry("when amortizableBasisCents === 1, monthsInCurrentYear <= 12 and amortizationMonths === 180 so roundRational(months, 180) === 0 in both cents and wholeDollar modes"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (amortizableBasisCents > 0 && monthsInCurrentYear > 0) {|&&->||#1"]:
    mathEntry("monthsInCurrentYear is always in [1, 12] here, and when amortizableBasisCents === 0 both rawAmort and Math.min(0, 0) equal 0"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (amortizableBasisCents > 0 && monthsInCurrentYear > 0) {|>->>=#2"]:
    mathEntry("monthsInCurrentYear is always in [1, 12] > 0 on the taxYear === placed.year branch"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|} else if (taxYear > placed.year) {|>->>=#1"]:
    mathEntry("the preceding if (taxYear === placed.year) branch handles equality, so taxYear !== placed.year whenever this else if is evaluated"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (monthsInCurrentYear > 0 && remainingBasisCents > 0) {|>->>=#1"]:
    mathEntry("when monthsInCurrentYear === 0, rawAmort = roundRational(0n, 180n) = 0 and Math.min(remainingBasisCents, 0) === 0"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (monthsInCurrentYear > 0 && remainingBasisCents > 0) {|&&->||#1"]:
    mathEntry("when either monthsInCurrentYear === 0 or remainingBasisCents === 0, Math.min(remainingBasisCents, rawAmort) === 0 identically"),
  ["src/tax/schedule-c-breaks.ts|calculateSection195StartupCosts|if (monthsInCurrentYear > 0 && remainingBasisCents > 0) {|>->>=#2"]:
    mathEntry("when remainingBasisCents === 0, Math.min(0, rawAmort) === 0 identically"),
  ["src/tax/schedule-c-breaks.ts|resolveScheduleCBusinessForYear|...(creativeExpenses263AhCents > 0|>->>=#1"]:
    mathEntry("pushing a zero-cent entry into extraOtherExpenses adds 0 to computeScheduleCBusinessAmounts totals and is removed by .filter((item) => item.amountCents > 0) in partVExpenses"),
  ["src/tax/schedule-c-breaks.ts|resolveScheduleCBusinessForYear|...(startup && startup.immediateDeductionCents > 0|>->>=#1"]:
    mathEntry("pushing a zero-cent entry into extraOtherExpenses adds 0 to computeScheduleCBusinessAmounts totals and is removed by .filter((item) => item.amountCents > 0) in partVExpenses"),
  ["src/tax/schedule-c-breaks.ts|resolveScheduleCBusinessForYear|...(startup && startup.currentYearAmortizationCents > 0|>->>=#1"]:
    mathEntry("pushing a zero-cent entry into extraOtherExpenses adds 0 to computeScheduleCBusinessAmounts totals and is removed by .filter((item) => item.amountCents > 0) in partVExpenses"),
  ["src/tax/schedule-c-breaks.ts|resolveScheduleCBusinessForYear|rentOtherPropertyCents === business.rentOtherPropertyCents &&|===->!==#1"]:
    mathEntry("safeHarbors.rentOtherPropertyDeltaCents is always 0 (Augusta rule is never deductible on Schedule C), so math.line(business.rentOtherPropertyCents) equals math.line(rentOtherPropertyCents) inside computeScheduleCBusinessAmounts in both branches"),
  ["src/tax/schedule-c-breaks.ts|resolveScheduleCBusinessForYear|...extraOtherExpenses.filter((item) => item.amountCents > 0),|>->>=#1"]:
    mathEntry("every element appended to extraOtherExpenses is already guarded by amountCents > 0, so extraOtherExpenses never contains a zero-cent item"),
};
