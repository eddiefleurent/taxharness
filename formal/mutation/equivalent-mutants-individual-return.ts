import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

export const EQUIVALENT_MUTANTS_INDIVIDUAL_RETURN: Readonly<Record<string, EquivalenceEntry>> = {
  ["src/tax/deduction-selection.ts|selectDeductions|const incomeBeforeItemizingCents = sumSafeCents([agiCents, -commonObbbCents]);|-commonObbbCents->commonObbbCents#1"]:
    mathEntry("Schedule 1-A amounts are fully phased out by $400,000 of AGI ($550,000 joint, $150,000 separate), and AGI plus their maximum stays below the 37% bracket start, so the section 68 limit is 0 whenever they are nonzero"),
  ["src/tax/deduction-selection.ts|selectDeductions|(line16Extras?.impairmentRelatedWorkExpensesCents ?? 0) > 0 |||line16Extras?.impairmentRelatedWorkExpensesCents ?? 0->line16Extras?.impairmentRelatedWorkExpensesCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|(line16Extras?.irc1341DeductionCents ?? 0) > 0 |||line16Extras?.irc1341DeductionCents ?? 0->line16Extras?.irc1341DeductionCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|(line16Extras?.excessEducatorExpensesCents ?? 0) > 0;|line16Extras?.excessEducatorExpensesCents ?? 0->line16Extras?.excessEducatorExpensesCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|baseScheduleAInput && seHealthInsuranceDeductionCents > 0|>->>=#1"]:
    mathEntry("at 0, max(0, medical - 0) === medical because medical expenses are nonnegative"),
  ["src/tax/deduction-selection.ts|selectDeductions|enteredItemizedCents > 0 &&|>->>=#1"]:
    mathEntry("at 0, min(0, reduction) === 0, which is the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|mccInterestReductionCents > 0 &&|>->>=#1"]:
    mathEntry("at 0, min(entered, line(0)) === 0, which is the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|(input.investmentInterestExpenseCents ?? 0) > 0 |||input.investmentInterestExpenseCents ?? 0->input.investmentInterestExpenseCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|(input.priorYearInvestmentInterestCarryforwardCents ?? 0) > 0|input.priorYearInvestmentInterestCarryforwardCents ?? 0->input.priorYearInvestmentInterestCarryforwardCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|unmergedK1CharitableCashCents > 0|>->>=#1"]:
    mathEntry("at 0, a Schedule A holding only a zero cash gift deducts 0, which is the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|>->>=#1"]:
    mathEntry("at a 0 reduction, min(line 3a, round(0)) === 0, which is the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|&&->||#1"]:
    mathEntry("line 3a never exceeds total itemized deductions, so a true disjunct never divides by 0, and a 0 reduction or 0 line 3a still yields 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|>->>=#2"]:
    mathEntry("a positive section 68 reduction is at most 2/37 of itemized deductions, so itemized deductions are already positive"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|0->1#2"]:
    mathEntry("round(2/37 of 1 cent) === 0, so a positive section 68 reduction implies itemized deductions above 1 cent"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|&&->||#2"]:
    mathEntry("line 3a never exceeds total itemized deductions, so a true disjunct never divides by 0, and a 0 reduction or 0 line 3a still yields 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|>->>=#3"]:
    mathEntry("at 0, min(0, share) === 0, which is the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0|0->1#3"]:
    mathEntry("a 1-cent line 3a gets a share of about 2/37 cent, which rounds to 0, the else value"),
  ["src/tax/deduction-selection.ts|selectDeductions|? calculateScheduleA(ScheduleAInputSchema.parse({}), agiCents, params, math, agiCents, 0, investmentInterestCents, 0)|0->1#1"]:
    mathEntry("an empty Schedule A has no mortgage interest, so min(0, credit reduction) === 0"),
  ["src/tax/deduction-selection.ts|selectDeductions|? calculateScheduleA(ScheduleAInputSchema.parse({}), agiCents, params, math, agiCents, 0, investmentInterestCents, 0)|0->1#2"]:
    mathEntry("an empty Schedule A has no gambling losses, so min(0, winnings) === 0"),
  ["src/tax/form-2210.ts|mlkDayIso|return `${year}-01-${String(thirdMonday).padStart(2, \"0\")}`;|2->1#1"]:
    mathEntry("the third Monday falls on day 15 through 21, which always has 2 digits"),
  ["src/tax/form-2210.ts|shiftToBusinessDay|cursor += 86_400_000;|86_400_000->86399999#1"]:
    mathEntry("a step 1 ms short of a day never skips a date, so the scan still returns the first open business day"),
  ["src/tax/form-2210.ts|shiftToBusinessDay|cursor += 86_400_000;|86_400_000->86400001#1"]:
    mathEntry("at most 3 steps add 3 ms, which leaves the calendar date unchanged"),
  ["src/tax/form-2210.ts|form2210RatePeriodsForYear|{ startDate: `${taxYear + 1}-01-01`, annualRateBasisPoints: nextRates ? nextRates[0] : rates[3] },|3->4#1"]:
    mathEntry("rates[4] is undefined, and the accrual loop keeps the previous period's rate, which is rates[3]"),
  ["src/tax/form-2210.ts|estimatePenalty|addEvent(endDate, 0);|0->1#1"]:
    mathEntry("the end date is the last accrual date and covers 0 days, so its balance never earns interest"),
  ["src/tax/form-2210.ts|calculateInstallments|.filter(({ date }) => date <= timing.installmentDueDates[i] && (i === 0 || date > (timing.installmentDueDates[i - 1] ?? \"\")))|timing.installmentDueDates[i - 1] ?? \"\"->timing.installmentDueDates[i - 1]#1"]:
    mathEntry("for quarters 2 through 4 the prior due date always exists, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|const roundingResidual = roundedQuarters ? sumSafeCents([values.totalWithheldCents, -sumSafeCents(roundedQuarters)]) : 0;|0->1#1"]:
    mathEntry("the residual is added only when quarterly withholding is used, so the else value is never read"),
  ["src/tax/form-2210.ts|evaluateForm2210SafeHarbor|const [q1 = 0, q2 = 0, q3 = 0, q4 = 0] = scheduleAI.annualizedTaxCents;|0->1#1"]:
    mathEntry("round(9/40 of 1 cent) === 0, so a 1-cent default gives the same first installment"),
  ["src/tax/form-2210.ts|evaluateForm2210SafeHarbor|const [q1 = 0, q2 = 0, q3 = 0, q4 = 0] = scheduleAI.annualizedTaxCents;|0->1#2"]:
    mathEntry("round(18/40 of 1 cent) === 0, so a 1-cent default gives the same second installment"),
  ["src/tax/form-8606.ts|calculateForm8606|if (totalIraValueCents > 0 && totalBasisCents > 0) {|>->>=#2"]:
    mathEntry("at 0 basis the nontaxable ratio is 0, so both nontaxable amounts stay 0"),
  ["src/tax/form-8606.ts|evaluateOwnerDistributions|netGross > 0 &&|>->>=#1"]:
    mathEntry("at 0 net gross, a nonnegative Box 2a can never be less than net gross"),
  ["src/tax/form-8606.ts|evaluateOwnerDistributions|if (nonRollover > 0 && isSubjectToEarlyDistributionPenalty(form, recipientAge)) {|>->>=#1"]:
    mathEntry("at 0 the row adds 0 to a sum"),
  ["src/tax/form-8606.ts|calculateRetirementDistributions|includesSpouseWages ? spouseQcdExcludedCents : 0,|0->1#1"]:
    mathEntry("a non-joint return has no spouse forms, so the spouse exclusion is capped at 0"),
  ["src/tax/form-8615.ts|evaluateForm8615|const directlyConnectedCents = ded.useItemized ? (input.form8615.itemizedDeductionsDirectlyConnectedCents ?? 0) : 0;|0->1#2"]:
    mathEntry("the amount is read only on the itemized path, so the else value is never read"),
  ["src/tax/form-8615.ts|evaluateForm8615|: (ded.deductionCents ?? params.federal.standardDeductionCents);|ded.deductionCents ?? params.federal.standardDeductionCents->ded.deductionCents#1"]:
    mathEntry("calculateForm8615 falls back to the same childParams standard deduction when the value is undefined"),
  ["src/tax/form-8615.ts|evaluateForm8615|Math.max(0, -(sources.scheduleFNetProfitCents ?? 0)),|0->1#2"]:
    mathEntry("Math.max(0, -1) and Math.max(0, -0) are both 0, so a missing Schedule F still adds back no loss"),
  ["src/tax/form-8615.ts|evaluateForm8615|earlyWithdrawalPenaltyCents: adj.earlyWithdrawalPenaltyCents ?? 0,|adj.earlyWithdrawalPenaltyCents ?? 0->adj.earlyWithdrawalPenaltyCents#1"]:
    mathEntry("calculateForm8615 applies the same ?? 0 fallback"),
  ["src/tax/form-8615.ts|evaluateForm8615|rate28GainCents: ded.rate28GainCents ?? 0,|ded.rate28GainCents ?? 0->ded.rate28GainCents#1"]:
    mathEntry("calculateForm8615 applies the same ?? 0 fallback"),
  ["src/tax/form-8615.ts|evaluateForm8615|unrecapturedSection1250GainCents: ded.unrecapturedSection1250GainCents ?? 0,|ded.unrecapturedSection1250GainCents ?? 0->ded.unrecapturedSection1250GainCents#1"]:
    mathEntry("calculateForm8615 applies the same ?? 0 fallback"),
  ["src/tax/form-8615.ts|evaluateForm8615|ded.rate28GainCents ?? 0,|ded.rate28GainCents ?? 0->ded.rate28GainCents#1"]:
    mathEntry("calculateScheduleDTaxWorksheet defaults an undefined 28% rate gain to 0"),
  ["src/tax/form-8615.ts|taxWithPreferential|const preferential = clampCents(args.preferentialCents, 0, Math.max(0, args.taxableCents));|0->1#2"]:
    mathEntry("callers cap preferential income at taxable income, so it is already 0 when taxable income is 0"),
  ["src/tax/form-8615.ts|taxWithPreferential|if (args.rate28GainCents > 0 || args.unrecapturedSection1250GainCents > 0) {|>->>=#1"]:
    mathEntry("calculateScheduleDTaxWorksheet delegates to calculateQdcgTax when neither special gain is positive"),
  ["src/tax/form-8615.ts|taxWithPreferential|if (args.rate28GainCents > 0 || args.unrecapturedSection1250GainCents > 0) {|>->>=#2"]:
    mathEntry("calculateScheduleDTaxWorksheet delegates to calculateQdcgTax when neither special gain is positive"),
  ["src/tax/form-8615.ts|taxWithPreferential|Math.max(0, args.taxableCents),|0->1#1"]:
    mathEntry("preferential income is 0 when taxable income is 0, and tax on 1 cent rounds to 0"),
  ["src/tax/form-8615.ts|taxWithPreferential|return calculateQdcgTax(Math.max(0, args.taxableCents), preferential, args.params, args.roundingMode).incomeTaxCents;|0->1#1"]:
    mathEntry("preferential income is 0 when taxable income is 0, and tax on 1 cent rounds to 0"),
  ["src/tax/form-8615.ts|calculateForm8615|(args.useItemized ? 0 : (args.childParams.federal.standardDeductionCents ?? secondThresholdCents)),|args.childParams.federal.standardDeductionCents ?? secondThresholdCents->args.childParams.federal.standardDeductionCents#1"]:
    mathEntry("standardDeductionCents is required on every ReturnTaxParams, so the fallback is never read"),
  ["src/tax/form-8615.ts|calculateForm8615|const parentTaxableIncomeCents = input.parentTaxableIncomeCents === undefined ? 0 : math.line(input.parentTaxableIncomeCents);|0->1#1"]:
    mathEntry("the value is read only when parent taxable income was entered, so the undefined branch is never read"),
  ["src/tax/form-8615.ts|calculateForm8615|if (totalCents <= 0 || childNetCapitalGainRawCents <= 0) return 0;|<=-><#1"]:
    mathEntry("at 0 the prorated share is 0 and the clamp range is [0, 0]"),
  ["src/tax/form-8615.ts|calculateForm8615|if (totalCents <= 0 || childNetCapitalGainRawCents <= 0) return 0;|||->&&#1"]:
    mathEntry("prorateCents returns 0 when either amount is nonpositive, and the clamp keeps 0"),
  ["src/tax/form-8615.ts|calculateForm8615|if (totalCents <= 0 || childNetCapitalGainRawCents <= 0) return 0;|<=-><#2"]:
    mathEntry("at 0 capital gain the special-rate gain is already clamped to 0, so the first test returns 0"),
  ["src/tax/form-8615.ts|calculateForm8615|if (applies && !parentInfoMissing && parentFilingStatus !== undefined) {|&&->||#1"]:
    mathEntry("when the form does not fully apply, lines 6 and 8 are 0, so both taxes are 0, the initial values"),
  ["src/tax/form-8615.ts|calculateForm8615|if (applies && !parentInfoMissing && parentFilingStatus !== undefined) {|&&->||#2"]:
    mathEntry("when the form does not fully apply, lines 6 and 8 are 0, so both taxes are 0, the initial values"),
  ["src/tax/form-8615.ts|calculateForm8615|const line12bChildShareDenominatorCents = line12aNetUnearnedPlusOtherChildrenCents > 0 ? line12aNetUnearnedPlusOtherChildrenCents : 1;|0->1#1"]:
    mathEntry("at 1 the numerator branch and the else branch are both 1"),
  ["src/tax/form-8615.ts|calculateForm8615|applies && !parentInfoMissing && line12aNetUnearnedPlusOtherChildrenCents > 0|&&->||#1"]:
    mathEntry("when the form does not fully apply, line 11 is 0, so the allocated tax is 0"),
  ["src/tax/form-8615.ts|calculateForm8615|applies && !parentInfoMissing && line12aNetUnearnedPlusOtherChildrenCents > 0|&&->||#2"]:
    mathEntry("when the form does not fully apply, line 11 is 0, so the allocated tax is 0"),
  ["src/tax/form-8615.ts|calculateForm8615|applies && !parentInfoMissing && line12aNetUnearnedPlusOtherChildrenCents > 0|>->>=#1"]:
    mathEntry("at 0 the child's share numerator is 0 and the denominator is 1, so the allocated tax is 0"),
  ["src/tax/form-8615.ts|calculateForm8615|applies && !parentInfoMissing ? Math.max(line16Line13PlusLine15Cents, line17RegularTaxOnLine4Cents) : line17RegularTaxOnLine4Cents;|&&->||#1"]:
    mathEntry("when the form does not fully apply, line 16 is 0 and max(0, regular tax) === regular tax"),
  ["src/tax/core/safe-harbor-calculators.ts|smallLandlordAnnualCapCents|const twoPercentCents = Number((BigInt(unadjustedBuildingBasisCents) * 2n * 2n + 100n) / 200n);|100n->101n#1"]:
    mathEntry("4 * basis + 101 is odd, so it is never a multiple of 200 and the floor is the same as for 4 * basis + 100"),
  ["src/tax/core/safe-harbor-calculators.ts|smallLandlordSafeHarborAllowedCents|if (basis <= 0 || qualifying <= 0) return 0;|<=-><#1"]:
    mathEntry("a basis of 0 or 1 cent has an annual cap of 0, and maintenance is at least the positive qualifying amount, so the total exceeds the cap and the result is still 0"),
  ["src/tax/core/safe-harbor-calculators.ts|smallLandlordSafeHarborAllowedCents|if (basis <= 0 || qualifying <= 0) return 0;|0->1#1"]:
    mathEntry("a basis of 0 or 1 cent has an annual cap of 0, and maintenance is at least the positive qualifying amount, so the total exceeds the cap and the result is still 0"),
  ["src/tax/core/safe-harbor-calculators.ts|smallLandlordSafeHarborAllowedCents|if (basis <= 0 || qualifying <= 0) return 0;|||->&&#1"]:
    mathEntry("a basis of 0 or 1 cent has an annual cap of 0, and maintenance is at least the positive qualifying amount, so the total exceeds the cap and the result is still 0; a qualifying amount of 0 is returned as 0"),
  ["src/tax/core/safe-harbor-calculators.ts|smallLandlordSafeHarborAllowedCents|if (basis <= 0 || qualifying <= 0) return 0;|<=-><#2"]:
    mathEntry("a qualifying amount of 0 is returned as 0 by both later branches"),
  ["src/tax/core/safe-harbor-calculators.ts|prorateRentalDaysCents|if (amountCents <= 0 || rentalDays <= 0 || totalDaysUsed <= 0) return 0;|<=-><#1"]:
    mathEntry("an amount of 0 prorates to 0 on both later branches"),
  ["src/tax/core/safe-harbor-calculators.ts|prorateRentalDaysCents|if (amountCents <= 0 || rentalDays <= 0 || totalDaysUsed <= 0) return 0;|<=-><#2"]:
    mathEntry("0 rental days out of a positive number of days prorates to 0, and a total of 0 or fewer days still returns 0"),
  ["src/tax/core/safe-harbor-calculators.ts|prorateRentalDaysCents|if (rentalDays >= totalDaysUsed) return amountCents;|>=->>#1"]:
    mathEntry("when the days are equal, the half-up quotient (2an + n) / 2n floors to the amount"),
  ["src/tax/core/safe-harbor-calculators.ts|capTierAmounts|if (sumSafeCents([...raw]) <= allowedCents) return [...raw];|<=-><#1"]:
    mathEntry("when the total equals the allowance, every proportional share equals its own weight"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|if (compact.length >= 1 && compact.length <= 2 && /^[A-Z0-9]+$/.test(compact)) {|1->0#1"]:
    mathEntry("the pattern needs at least one character, so an empty string still fails the check"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|if (!labeled?.[1]) return [];|1->0#1"]:
    mathEntry("the first group is required and never empty, so the whole match and the group are both present or both absent"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];|1->0#1"]:
    mathEntry("the label pattern captures one or two characters from A-Z and 0-9 around separators that the replace removes, so every part of this check is always true"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];|&&->||#1"]:
    mathEntry("the label pattern captures one or two characters from A-Z and 0-9 around separators that the replace removes, so every part of this check is always true"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];|2->3#1"]:
    mathEntry("the label pattern captures one or two characters from A-Z and 0-9 around separators that the replace removes, so every part of this check is always true"),
  ["src/tax/core/form-1099r-helpers.ts|parseBox7DistributionCodes|return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];|&&->||#2"]:
    mathEntry("the label pattern captures one or two characters from A-Z and 0-9 around separators that the replace removes, so every part of this check is always true"),
  ["src/tax/core/form-1099r-helpers.ts|taxableAmountFor1099R|iraSepSimple: form.iraSepSimple ?? false,|form.iraSepSimple ?? false->form.iraSepSimple#1"]:
    mathEntry("the flag is only tested for truth, and undefined is falsy like false"),
  ["src/tax/core/form-1099r-helpers.ts|taxableAmountFor1099R|isRothConversion: form.isRothConversion ?? false,|form.isRothConversion ?? false->form.isRothConversion#1"]:
    mathEntry("the flag is only tested for truth, and undefined is falsy like false"),
  ["src/tax/core/form-8962-helpers.ts|applicableFigureBpsFor|if (fplPercent > 400) {|400->401#1"]:
    mathEntry("for 400 < fplPercent <= 401, floor(fplPercent) is either 400 (which hits the last tier endBps) or 401 (which falls through to the same >=400 return)"),
  ["src/tax/core/form-8962-helpers.ts|applicableFigureBpsFor|const lastTier = yearParams.tiers.at(-1);|1->2#1"]:
    mathEntry("lastTier is only read when has400Cliff is true, and every shipped has400Cliff table has identical endBps on its final two tiers"),
  ["src/tax/core/form-8962-helpers.ts|applicableFigureBpsFor|return yearParams.has400Cliff && lastTier ? lastTier.endBps : yearParams.atOrAbove400Bps;|&&->||#1"]:
    mathEntry("every shipped table has non-empty tiers, and when has400Cliff is false lastTier.endBps equals atOrAbove400Bps"),
  ["src/tax/core/form-8962-helpers.ts|applicableFigureBpsFor|const clamped = Math.max(0, Math.floor(fplPercent));|0->1#1"]:
    mathEntry("the first tier in every shipped table is flat over [0, 133], so clamped 0 and clamped 1 return the identical startBps"),
  ["src/tax/form-1040-balance.ts|form1040BalanceLines|const estimatedCents = f.form2210?.estimatedPenaltyCents ?? 0;|f.form2210?.estimatedPenaltyCents ?? 0->f.form2210?.estimatedPenaltyCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0"),
  ["src/tax/form-1040-balance.ts|form1040BalanceLines|const penaltyCents = estimatedCents > 0 && !letIrsCalculatePenalty ? whole(estimatedCents) : 0;|>->>=#1"]:
    mathEntry("at 0, whole(0) === 0, which equals the else value"),
  ["src/tax/holding-period.ts|DAYS_IN_MONTH|const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];|0->1#1"]:
    mathEntry("DAYS_IN_MONTH is only indexed after month < 1 || month > 12 rejects out-of-range months, so index 0 is never read"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|<-><=#1"]:
    mathEntry("bitwise OR of the eight digit offsets is 0 only for 0000-00-00, which fails year < 100 || month < 1 || day < 1"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|0->1#1"]:
    mathEntry("bitwise OR of the eight digit offsets is 0 only for 0000-00-00, which fails year < 100 || month < 1 || day < 1"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|>->>=#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->8#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->10#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|>->>=#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->8#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|parseIso10Parts|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->10#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|parseIso10Parts|if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {|1->0#1"]:
    mathEntry("for month === 0, maxDayInMonth returns 0 and day >= 1 still triggers day > maxDayInMonth"),
  ["src/tax/holding-period.ts|parseDateSlow|const usYear = us[3] ?? \"\";|us[3] ?? \"\"->us[3]#1"]:
    mathEntry("group 3 of US_DATE is required, so us[3] is always a string whenever US_DATE matches"),
  ["src/tax/holding-period.ts|parseDateSlow|if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {|1->0#1"]:
    mathEntry("for month === 0, maxDayInMonth returns 0 and day >= 1 still triggers day > maxDayInMonth"),
  ["src/tax/holding-period.ts|parseDate|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|4->3#1"]:
    mathEntry("index 3 is also parsed as digit y3, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|parseDate|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|4->5#1"]:
    mathEntry("index 5 is also parsed as digit m0, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|parseDate|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|7->6#1"]:
    mathEntry("index 6 is also parsed as digit m1, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|parseDate|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|7->8#1"]:
    mathEntry("index 8 is also parsed as digit d0, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|dayNumber|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|4->3#1"]:
    mathEntry("index 3 is also parsed as digit y3, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|dayNumber|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|4->5#1"]:
    mathEntry("index 5 is also parsed as digit m0, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|dayNumber|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|7->6#1"]:
    mathEntry("index 6 is also parsed as digit m1, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|dayNumber|if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {|7->8#1"]:
    mathEntry("index 8 is also parsed as digit d0, so a hyphen there is rejected and valid ISO dates fall through to parseDateSlow"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|<-><=#1"]:
    mathEntry("bitwise OR of the eight digit offsets is 0 only for 0000-00-00, which fails year < 100 || month < 1 || day < 1"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|0->1#1"]:
    mathEntry("bitwise OR of the eight digit offsets is 0 only for 0000-00-00, which fails year < 100 || month < 1 || day < 1"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|>->>=#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->8#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->10#5"]:
    mathEntry("any m0 >= 2 already makes month >= 20, which is rejected by month > 12"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|>->>=#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->8#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|dayNumber|if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {|9->10#7"]:
    mathEntry("any d0 >= 4 already makes day >= 40, which is rejected by day > maxDayInMonth"),
  ["src/tax/holding-period.ts|dayNumber|if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {|1->0#1"]:
    mathEntry("for month === 0, maxDayInMonth returns 0 and day >= 1 still triggers day > maxDayInMonth"),
  ["src/tax/holding-period.ts|inferHoldingPeriod|const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;|10_000->9999#1"]:
    mathEntry("for valid dates 1 <= month <= 12 and 1 <= day <= 31, month * 100 + day <= 1231 < 9999, so lexicographic order is preserved"),
  ["src/tax/holding-period.ts|inferHoldingPeriod|const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;|10_000->10001#1"]:
    mathEntry("for valid dates 1 <= month <= 12 and 1 <= day <= 31, month * 100 + day <= 1231 < 10001, so lexicographic order is preserved"),
  ["src/tax/holding-period.ts|inferHoldingPeriod|const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;|100->99#1"]:
    mathEntry("for valid dates 1 <= day <= 31 < 99, month * 99 + day preserves exact lexicographic order of (month, day)"),
  ["src/tax/holding-period.ts|inferHoldingPeriod|const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;|100->101#1"]:
    mathEntry("for valid dates 1 <= day <= 31 < 101, month * 101 + day preserves exact lexicographic order of (month, day)"),
};
