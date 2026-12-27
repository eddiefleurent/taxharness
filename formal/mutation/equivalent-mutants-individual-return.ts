import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

export const EQUIVALENT_MUTANTS_INDIVIDUAL_RETURN: Readonly<Record<string, EquivalenceEntry>> = {
  ["src/tax/deduction-selection.ts|buildStateScheduleAContext|? line(scheduleAInput.secondHomeBoatOrRv?.interestCents ?? 0)|scheduleAInput.secondHomeBoatOrRv?.interestCents ?? 0->scheduleAInput.secondHomeBoatOrRv?.interestCents#1"]:
    mathEntry("a qualified boat or RV exists by definition, and its schema defaults interestCents, so the fallback is never read"),
  ["src/tax/deduction-selection.ts|buildStateScheduleAContext|? line(scheduleAInput.secondHomeBoatOrRv?.interestCents ?? 0)|0->1#1"]:
    mathEntry("a qualified boat or RV exists by definition, and its schema defaults interestCents, so the fallback is never read"),
  ["src/tax/deduction-selection.ts|buildStateScheduleAContext|? line(scheduleAInput.secondHomeBoatOrRv?.averageBalanceCents ?? 0)|scheduleAInput.secondHomeBoatOrRv?.averageBalanceCents ?? 0->scheduleAInput.secondHomeBoatOrRv?.averageBalanceCents#1"]:
    mathEntry("a qualified boat or RV exists by definition, and its schema defaults averageBalanceCents, so the fallback is never read"),
  ["src/tax/deduction-selection.ts|buildStateScheduleAContext|? line(scheduleAInput.secondHomeBoatOrRv?.averageBalanceCents ?? 0)|0->1#1"]:
    mathEntry("a qualified boat or RV exists by definition, and its schema defaults averageBalanceCents, so the fallback is never read"),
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
  ["src/tax/deduction-selection.ts|selectDeductions|const disaster = hasStructuredForm4684 ? (form4684?.netQualifiedDisasterLossCents ?? 0) : legacyDisasterCents;|form4684?.netQualifiedDisasterLossCents ?? 0->form4684?.netQualifiedDisasterLossCents#1"]:
    mathEntry("a structured Form 4684 is always defined and carries netQualifiedDisasterLossCents, so the fallback is never read"),
  ["src/tax/deduction-selection.ts|selectDeductions|const disaster = hasStructuredForm4684 ? (form4684?.netQualifiedDisasterLossCents ?? 0) : legacyDisasterCents;|0->1#1"]:
    mathEntry("a structured Form 4684 is always defined and carries netQualifiedDisasterLossCents, so the fallback is never read"),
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
  ["src/tax/form-2210.ts|scheduleAIAnnualizedTax|const taxable = Math.max(0, sumSafeCents([income, -params.federal.standardDeductionCents]));|0->1#1"]:
    mathEntry("tax on 1 cent of taxable income rounds to 0"),
  ["src/tax/form-2210.ts|estimatePenalty|const requiredCents = required[i]?.requiredCents ?? 0;|required[i]?.requiredCents ?? 0->required[i]?.requiredCents#1"]:
    mathEntry("the installment list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|estimatePenalty|const requiredCents = required[i]?.requiredCents ?? 0;|0->1#1"]:
    mathEntry("the installment list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|estimatePenalty|const withheldCents = withholding[i] ?? 0;|withholding[i] ?? 0->withholding[i]#1"]:
    mathEntry("the withholding list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|estimatePenalty|const withheldCents = withholding[i] ?? 0;|0->1#1"]:
    mathEntry("the withholding list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|estimatePenalty|addEvent(endDate, 0);|0->1#1"]:
    mathEntry("the end date is the last accrual date and covers 0 days, so its balance never earns interest"),
  ["src/tax/form-2210.ts|estimatePenalty|outstandingCents = sumSafeCents([outstandingCents, events.get(date) ?? 0]);|events.get(date) ?? 0->events.get(date)#1"]:
    mathEntry("accrual dates are the keys of the events map, so the fallback is never read"),
  ["src/tax/form-2210.ts|estimatePenalty|outstandingCents = sumSafeCents([outstandingCents, events.get(date) ?? 0]);|0->1#1"]:
    mathEntry("accrual dates are the keys of the events map, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|.filter(({ date }) => date <= timing.installmentDueDates[i] && (i === 0 || date > (timing.installmentDueDates[i - 1] ?? \"\")))|timing.installmentDueDates[i - 1] ?? \"\"->timing.installmentDueDates[i - 1]#1"]:
    mathEntry("for quarters 2 through 4 the prior due date always exists, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|const roundingResidual = roundedQuarters ? sumSafeCents([values.totalWithheldCents, -sumSafeCents(roundedQuarters)]) : 0;|0->1#1"]:
    mathEntry("the residual is added only when quarterly withholding is used, so the else value is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|roundedQuarters[i] ?? 0,|roundedQuarters[i] ?? 0->roundedQuarters[i]#1"]:
    mathEntry("quarterly withholding is a 4-entry tuple, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|roundedQuarters[i] ?? 0,|0->1#1"]:
    mathEntry("quarterly withholding is a 4-entry tuple, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|const paidCents = sumSafeCents([withheld[i] ?? 0, line(estimated?.[i] ?? 0)]);|withheld[i] ?? 0->withheld[i]#1"]:
    mathEntry("the withholding list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|calculateInstallments|const paidCents = sumSafeCents([withheld[i] ?? 0, line(estimated?.[i] ?? 0)]);|0->1#1"]:
    mathEntry("the withholding list always has 4 entries, so the fallback is never read"),
  ["src/tax/form-2210.ts|evaluateForm2210SafeHarbor|const [q1 = 0, q2 = 0, q3 = 0, q4 = 0] = scheduleAI.annualizedTaxCents;|0->1#1"]:
    mathEntry("round(9/40 of 1 cent) === 0, so a 1-cent default gives the same first installment"),
  ["src/tax/form-2210.ts|evaluateForm2210SafeHarbor|const [q1 = 0, q2 = 0, q3 = 0, q4 = 0] = scheduleAI.annualizedTaxCents;|0->1#2"]:
    mathEntry("round(18/40 of 1 cent) === 0, so a 1-cent default gives the same second installment"),
  ["src/tax/form-8606.ts|calculateForm8606|if (totalIraValueCents > 0 && totalBasisCents > 0) {|>->>=#2"]:
    mathEntry("at 0 basis the nontaxable ratio is 0, so both nontaxable amounts stay 0"),
  ["src/tax/form-8606.ts|evaluateOwnerDistributions|qcdExcludedCents = 0,|0->1#1"]:
    mathEntry("both callers always pass qcdExcludedCents, so the default is dead code"),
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
};
