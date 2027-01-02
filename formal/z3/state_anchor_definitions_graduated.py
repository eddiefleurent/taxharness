STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/apportionment-input-conflict.ts": [
        "=> `${(Number((ratio.num * 10_000n + ratio.den / 2n) / ratio.den) / 100).toFixed(1)}%`",
        'if (entry.residency === "full_year" || entry.apportionmentRatio === undefined) return [];',
        'const usesFederalAgi = entry.state === "VA" && entry.residency === "part_year" && entry.stateSourceFederalAgiCents !== undefined;',
        "if (!usesFederalAgi && entry.stateSourceIncomeCents === undefined) return [];",
        'const field = usesFederalAgi ? "stateSourceFederalAgiCents" : "stateSourceIncomeCents";',
        "const fromIncome = resolveRatio({ ...entry, apportionmentRatio: undefined }, federal, base);",
        "if (!fromIncome) return [];",
        "const gap = subR(fromIncome, ratio);",
        "if ((gap.num < 0n ? -gap.num : gap.num) * 200n <= gap.den) return [];",
        'code: "STATE_APPORTIONMENT_INPUTS_DISAGREE"',
        "message: `${entry.state}: the apportionmentRatio entered works out to ${percent(ratio)}, but the ${field} entered is ${percent(fromIncome)} of total income. Tax is prorated with the ratio. Remove the one that is wrong.`",
    ],
}

STATE_APPORTIONMENT_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/apportionment.ts": [
        "if (entry.residency === \"full_year\" && creditCents === 0) return { formName: state.formName, lines: state.lines };",
        "const useExemptLines = row.reciprocity.exempt && (row.reciprocity.localExempt || !row.statutory.preservesReciprocityLines);",
        "const extraCpLines = cpLines.filter((cp) => !bodyLines.some((line) => line.line === cp.line));",
        "sumSafeCents([totalPaymentsCents, state.paymentsAdjustmentCents ?? 0])",
        "const input = stateFilingInput(source);",
        "const invalidDateStates = new Set(Object.keys(validatePartYearMoveDates(entries, input.taxYear).byState));",
        "if (invalidDateStates.has(entry.state)) continue;",
        "if (!ratio)",
        'if (state.status !== "calculated" && state.status !== "no_income_tax")',
        "draftWarnings.push(...apportionmentInputConflict(entry, ratio, federal, base));",
        "const nextRatio = resolveRatio(recip.entry, federal, nextBase) ?? existingRow.ratio;",
        "for (const row of drafts) if (row.barsOtherStateCredit) credits.delete(row.entry.state);",
        "const postPass2Confirmed = collectConfirmedOstcPtetStates(drafts, creditsByState, input, math);",
        "confirmedOstcByState.delete(stateCode);",
        "remaining.size < priorSources.size || [...priorSources].some((s) => !remaining.has(s))",
        "const rawTotalTaxCents = sumSafeCents([apportionedTaxBeforeCreditsCents, -otherStateTaxCreditCents, -postOstc.deltaCents]);",
        "const freedRefundableCents = rawTotalTaxCents < 0 ? -rawTotalTaxCents : 0;",
        "row.statutory?.paymentsAdjustmentCents ?? state.paymentsAdjustmentCents ?? 0",
        "const statutoryPaymentsAdjustmentCents = postOstc.statutory?.paymentsAdjustmentCents;",
        "const wiredAddback = postOstc.statutory?.ptetAddbackCents ?? appliedPtetAddbackFromState(state);",
        "Math.max(0, sumSafeCents([row.ptetCreditEligibleTaxCents, -otherStateTaxCreditCents]))",
        "refundOrOwedCents: sumSafeCents([settledReturn.refundCents, -settledReturn.amountOwedCents])",
        'stateReturns.find((r) => r.code === input.state) ?? stateReturns[0] ?? uncalculatedStateResult({ ...input, state: "none" }, federal)',
    ],
}

STATE_APPORTIONMENT_SUMMARY_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/apportionment-summary.ts": [
        "const reciprocalFullExempt = recip.exempt && recip.localExempt;",
        "const statutory = isFull ? undefined : base?.apportionment?.calculate(entry, ratio, recip);",
        'const withholdingCents = state.status === "no_income_tax" ? w2WithholdingForState(scoped, entry.state, math) : state.withholdingCents;',
        'const estimatedPaymentsCents = state.status === "calculated" || state.formName !== null ? state.estimatedPaymentsCents : 0;',
        "base?.ostcIncomeBaseCents ?? base?.stateIncomeCents ?? base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;",
        "totalPaymentsCents: sumSafeCents([withholdingCents, localWithholdingCents, estimatedPaymentsCents, refundableCreditsCents])",
        'if (row.entry.residency === "nonresident") continue;',
        'const treatment = ptetOutOfStateAddbackTreatmentFor(stateCode, input.taxYear);',
        'if (treatment !== "when_ostc_creditable" && treatment !== "when_ostc_claimed") continue;',
        'if (item.creditCents > 0 && (treatment === "when_ostc_claimed" || (item.entityLevelPtetPaidCents ?? 0) > 0)) {',
        "if (claimedSources.size === 0) continue;",
        "if (computeOutOfStatePtetAddback(input, stateCode, math, claimedSources).outOfStateAddbackCents > 0)",
        "Math.max(0, sumSafeCents([state.localTaxCents, -deltaCents]))",
        "lines: adjusted.statutoryLines ?? statutory.lines",
        "Math.max(0, sumSafeCents([statutory.localTaxCents, -deltaCents]))",
        "if (creditCents <= 0) return undefined;",
        "sumSafeCents(stateReturns.map((row) => sumSafeCents([row.refundableCreditsCents ?? 0, row.paymentsAdjustmentCents ?? 0])))",
        "netBalanceCents: sumSafeCents([totalPaymentsCents, -totalTaxCents])",
        'const dropResidentIaSurtax = entry.state === "IA" && entry.residency !== "full_year";',
        'const dropZeroPostOstcIaSurtax = entry.state === "IA" && postOstcEligibleTaxCents <= 0;',
        'if (state.status === "no_income_tax" && withholdingCents > 0)',
        "const rev = otherStateTaxCredits.some((item) => item.reverseCredit);",
        "const baseLines = row.statutory?.lines ?? row.state.lines.filter((item) => !NC_PAYMENT_LINE_NUMBERS.has(item.line));",
        "const refund = balanceCents >= 0;",
        'line: refund ? "28" : "27"',
        "amountCents: Math.abs(balanceCents)",
    ],
}

STATE_RECIPROCITY_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/reciprocity.ts": [
        'const STATE_ONLY_RECIPROCITY_STATES: ReadonlySet<FilingStateCode> = new Set(["IN"]);',
        "(singleRes && (entry.doubleTaxedIncomeCents !== undefined || entry.actualOtherStateTaxPaidCents !== undefined))",
        "if (residents.length === 0 || hasExplicitOstcInputs(entry, entries)) return false;",
        "return residents.every((res) => !isReverseCreditPair(res.state, entry.state) && hasWageReciprocity(res.state, entry.state));",
        ".filter((w2) => w2.state.trim().toUpperCase() === code)",
        ".map((w2) => (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents))",
        "const scale = rawRatio.den < 1_000n ? 1_000n : rawRatio.den;",
        "if (sourceCents <= workWages) return sourceCents;",
        "if (sumSafeCents([unroundedSource, -rawWorkWages]) <= 50) return workWages;",
        "const exclusionCents = Math.max(0, math.line(sourcedWages));",
        "const exclusionCents = Math.min(sourceCents, workWages);",
        "const remaining = Math.max(0, sumSafeCents([sourceCents, -exclusionCents]));",
        "const totalWagesCents = sumSafeCents([federal.wagesCents, -math.line(rawBox1Cents), rawBox1Cents]);",
        "if (entry.stateSourceIncomeCents !== wages) return undefined;",
    ],
}

STATE_NORTHEAST_HELPERS_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/northeast-helpers.ts": [
        "if (!isJointSpouseReturn(input)) return null;",
        '...input.w2s.filter((w2) => w2.owner === "spouse").map((w2) => w2.box1WagesCents),',
        "const clampedSpouseCents = Math.max(0, Math.min(Math.max(0, totalCents), spouseCents));",
        "return math.line(sumSafeCents([federal.usTreasuryInterestCents, federal.usTreasuryDividendCents]));",
        "return Math.max(0, sumSafeCents([federal.agiCents, -treasuryInterestCents(federal, math)]));",
        "return Math.min(maxCents, ceilDiv(amountCents - startCents, widthCents) * stepCents);",
        "dropPerStepCents: stepCents",
        "if (agiCents <= upToDollars * 100) {",
        "return Math.min(taxCents, math.applyRationalRate(taxCents, BigInt(percent), 100n));",
        "return math.applyRationalRate(amountCents, BigInt(remainingFifths), 5n);",
    ],
}

STATE_SCHEDULE_HELPERS_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/schedule-e-structured.ts": [
        "line(k1.nonpassiveIncomeCents),",
        "-line(k1.nonpassiveLossCents),",
        "-line(k1.section179Cents),",
        "line(k1.passiveIncomeCents),",
        "-line(k1.passiveLossCents),",
        'k1s.filter((k1) => k1.entityType === "P").map(k1NetCents)',
        'k1s.filter((k1) => k1.entityType === "S").map(k1NetCents)',
        "computeScheduleEPropertyNetCents(property, line)",
    ],
    "src/tax/states/mfs-deduction.ts": [
        'return input.filingStatus === "mfs" && input.spouseItemizes === true;',
        "return { standardDeductionCents: 0, deductionCents: itemizedDeductionCents, usedItemized: true };",
        "const usedItemized = itemizedDeductionCents > standardDeductionCents;",
        "deductionCents: usedItemized ? itemizedDeductionCents : standardDeductionCents, usedItemized",
    ],
    "src/tax/states/dispositions.ts": [
        "form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))",
        "Math.max(",
        "input.form4797Section1231GainCents,",
        "input.k1ShortTermCapitalGainCents,",
        "input.k1LongTermCapitalGainCents,",
        "...input.form1099Divs.map((form) => form.box2aCapitalGainDistCents),",
    ],
}

STATE_ESTIMATED_PAYMENTS_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/estimated-payments.ts": [
        'const COMBINED_ESTIMATED_PAYMENT_STATES: ReadonlySet<FilingStateCode> = new Set(["CA", "NY"]);',
        'const SUPPORTED_PRIOR_AND_EXTENSION_STATES: ReadonlySet<string> = new Set(["CA", "NY", "VA"]);',
        'const SUPPORTED_USE_TAX_MAP_STATES: ReadonlySet<string> = new Set(["VA"]);',
        "return sumSafeCents([input.statePriorYearAppliedCents?.[code] ?? 0, input.stateExtensionPaymentsCents?.[code] ?? 0]);",
        'if (explicit === undefined && code === "NC") {',
        "if (COMBINED_ESTIMATED_PAYMENT_STATES.has(code)) {",
        "return line(enteredStateEstimatedPayments(input, code).cents);",
        ".filter(([code, cents]) => cents > 0 && !active.has(code))",
        "return new Set<string>(input.partYearStates ? input.partYearStates.map((entry) => entry.state) : [input.state]);",
        "return SUPPORTED_PRIOR_AND_EXTENSION_STATES.has(code) && activeStateCodes(input).has(code);",
        "if (isActive && supported.has(code)) continue;",
        'const hasEvidence = input.w2s.some((w2) => (includesSpouse || w2.owner !== "spouse") && w2.state.trim().toUpperCase() === input.state);',
    ],
}

STATE_WITHHOLDING_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/state-withholding.ts": [
        'return input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;',
        'const target = code.trim().toUpperCase();',
        'owner: miscOwner(f, input),',
        "hasLotStateWithholding(lot)",
        'if (!jointReturn && d.owner === "spouse") continue;',
        "if (owner !== undefined && d.owner !== owner) continue;",
        'if ((d.state ?? "").trim().toUpperCase() === target) {',
        "if (extra.state.trim().toUpperCase() !== target) continue;",
        '.filter((entry) => entry.kind === "w2")',
        "w2.localWithholdingRows.filter((row) => row.state.trim().toUpperCase() === code).map((row) => row.withheldCents)",
        '.filter((entry) => entry.kind !== "w2")',
    ],
}

STATE_PRE_OBBBA_DEPENDENT_CARE_ANCHORS: dict[str, list[str]] = {
    "src/tax/states/pre-obbba-dependent-care.ts": [
        "if (input.taxYear < 2026) return Number.POSITIVE_INFINITY;",
        'return input.filingStatus === "mfs" && !input.dependentCareMfsException ? d(2_500) : d(5_000);',
        "const limitCents = preObbbaDependentCareExclusionLimitCents(input);",
        "if (!Number.isFinite(limitCents) || rawExcludedCents === undefined) return 0;",
        "return Math.max(0, sumSafeCents([math.line(rawExcludedCents), -limitCents]));",
        "if (input.dependentCareQualifyingPersons !== undefined) return input.dependentCareQualifyingPersons;",
        "const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;",
        "const age = dep.age ?? (dep.eicDetails?.birthYear !== undefined ? input.taxYear - dep.eicDetails.birthYear : undefined);",
        "if (disabled || (age !== undefined && age < 13)) count += 1;",
        'if (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true && input.spouseIncapableOfSelfCare === true) {',
        "if (preObbbaDependentCareAdditionCents(input, federal, math) <= 0) {",
        "return Math.max(0, federal.form2441EligibleExpensesCents ?? 0);",
        'if (input.filingStatus === "mfs" && !input.dependentCareMfsException) return 0;',
        "if (form2441QualifyingPersons(input) < 2) return 0;",
        "const earnedIncomeLimitCents = federal.form2441EarnedIncomeLimitCents ?? Number.MAX_SAFE_INTEGER;",
        "excludedDependentCareBenefitsCents(input, federal, qualifyingExpensesCents, earnedIncomeLimitCents, math),",
        "preObbbaDependentCareExclusionLimitCents(input),",
        "const reducedDollarLimitCents = sumSafeCents([d(6_000), -excludedCents]);",
        "return Math.max(0, Math.min(sumSafeCents([qualifyingExpensesCents, -excludedCents]), reducedDollarLimitCents, earnedIncomeLimitCents));",
    ],
}

STATE_GRADUATED_SHARED_ANCHORS = {
    **STATE_APPORTIONMENT_INPUT_CONFLICT_ANCHORS,
    **STATE_APPORTIONMENT_ANCHORS,
    **STATE_APPORTIONMENT_SUMMARY_ANCHORS,
    **STATE_RECIPROCITY_ANCHORS,
    **STATE_NORTHEAST_HELPERS_ANCHORS,
    **STATE_SCHEDULE_HELPERS_ANCHORS,
    **STATE_ESTIMATED_PAYMENTS_ANCHORS,
    **STATE_WITHHOLDING_ANCHORS,
    **STATE_PRE_OBBBA_DEPENDENT_CARE_ANCHORS,
}
