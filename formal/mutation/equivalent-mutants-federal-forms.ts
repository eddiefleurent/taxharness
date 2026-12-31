import { type EquivalenceEntry, mathEntry, yearCoincidence } from "./equivalent-mutants-ast.ts";

const FTC = "src/tax/foreign-tax-credit.ts";
const ED = "src/tax/core/elective-deferrals.ts";
const SA = "src/tax/special-adjustments.ts";
const IRA = "src/tax/ira-deduction.ts";
const F4562 = "src/tax/form-4562.ts";
const MAGI = "src/tax/core/form-2555-magi.ts";
const FSA = "src/tax/federal-state-allocations.ts";
const AFP = "src/tax/federal-adjusted-income-fixed-point.ts";
const FGI = "src/tax/form-1116-gross-income.ts";
const FDED = "src/tax/federal-deductions.ts";
const PTC = "src/tax/se-health-ptc-iteration.ts";

const UNDEF_GT_ZERO = "undefined > 0 evaluates false identically to 0 > 0";
const ZERO_MUL = "when the numerator factor is 0, rational multiplication and rounding still return 0";
const ZERO_ALLOC = "deductionCents * grossForeignIncomeCents is 0 whenever either factor is 0, and effectiveGrossIncomeCents >= grossForeignIncomeCents";
const ZERO_LIM = "regularTaxCents * cappedForeignIncomeCents is 0 whenever either factor is 0, and adjustedWorldwideTaxableIncomeCents >= cappedForeignIncomeCents";
const QSS_SAME_BRACKETS = "QSS uses the same ordinary and LTCG brackets as MFJ, so buildBasketQdcgInputs output is identical";
const SL_NO_FACTOR = "straight-line assets set straightLine=true before loop entry, so methodFactorRational num/den are never read";
const MACRS_ZERO = "zero basis or exhausted book/recovery units already produce 0 across every loop iteration";

export const EQUIVALENT_MUTANTS_FEDERAL_FORMS: Readonly<Record<string, EquivalenceEntry>> = {
  [`${FTC}|hasCompleteForeignPassiveIncome|if (includedForeignInts(input).some((f) => (f.box6ForeignTaxPaidCents ?? 0) > 0)) return false;|f.box6ForeignTaxPaidCents ?? 0->f.box6ForeignTaxPaidCents#1`]:
    mathEntry(UNDEF_GT_ZERO),
  [`${FTC}|calculateForm1116PassiveCredit|deductionCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0|>->>=#1`]: mathEntry(ZERO_ALLOC),
  [`${FTC}|calculateForm1116PassiveCredit|deductionCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0|>->>=#2`]: mathEntry(ZERO_ALLOC),
  [`${FTC}|calculateForm1116PassiveCredit|deductionCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0|&&->||#2`]: mathEntry(ZERO_ALLOC),
  [`${FTC}|calculateForm1116PassiveCredit|deductionCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0|>->>=#3`]: mathEntry(ZERO_ALLOC),
  [`${FTC}|calculateForm1116PassiveCredit|adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0|>->>=#1`]: mathEntry(ZERO_LIM),
  [`${FTC}|calculateForm1116PassiveCredit|adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0|&&->||#1`]: mathEntry(ZERO_LIM),
  [`${FTC}|calculateForm1116PassiveCredit|adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0|>->>=#2`]: mathEntry(ZERO_LIM),
  [`${FTC}|calculateForm1116PassiveCredit|adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0|&&->||#2`]: mathEntry(ZERO_LIM),
  [`${FTC}|calculateForm1116PassiveCredit|adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0|>->>=#3`]: mathEntry(ZERO_LIM),
  [`${FTC}|buildBasketQdcgInputs|const resolvedParams = params ?? taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);|true->false#1`]:
    yearCoincidence(QSS_SAME_BRACKETS),
  [`${FTC}|buildBasketQdcgInputs|const resolvedParams = params ?? taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);|===->!==#1`]:
    yearCoincidence(QSS_SAME_BRACKETS),
  [`${FTC}|computePassiveBasket|priorCarryforwardCents: ctx.priorCarryforwardCents ?? 0,|ctx.priorCarryforwardCents ?? 0->ctx.priorCarryforwardCents#1`]:
    mathEntry("calculateForm1116PassiveCredit already defaults priorCarryforwardCents with ?? 0"),
  [`${FTC}|computePassiveBasket|relatedExpensesCents: input.foreignPassiveExpensesCents ?? 0,|input.foreignPassiveExpensesCents ?? 0->input.foreignPassiveExpensesCents#1`]:
    mathEntry("calculateForm1116PassiveCredit already defaults relatedExpensesCents with ?? 0"),

  [`${ED}|evaluateOwnerElectiveDeferrals|const maxSimplePlanDeferralsCents = Math.max(0, ...simplePlanTotalsCents);|0->1#1`]:
    mathEntry("1 cent is far below every SIMPLE IRA base limit, so maxSimplePlanDeferralsCents=1 never crosses any threshold"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const rawSimpleBinding = rawSimpleExcessCents > 0 && rawSimpleExcessCents >= rawCombinedExcessCents;|>->>=#1`]:
    mathEntry("when rawSimpleExcessCents === 0, either rawCombinedExcessCents > 0 (making >= false) or both are 0 (rawExcessCents === 0 so rawSimpleBinding is unread)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const baseCombinedExcess = Math.max(0, sumSafeCents([totalDeferralsCents, -limits.baseLimitCents]));|0->1#1`]:
    mathEntry("inside inAgeUncertaintyBand at least one of baseCombinedExcess or baseSimpleExcess is >= 1, so max(1, x) equals max(0, x)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const baseSimpleExcess = Math.max(0, ...simplePlanTotalsCents.map((cents) => sumSafeCents([cents, -limits.simpleBaseLimitCents])));|0->1#1`]:
    mathEntry("inside inAgeUncertaintyBand at least one of baseCombinedExcess or baseSimpleExcess is >= 1, so max(1, x) equals max(0, x)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|maxSimplePlanDeferralsCents > limits.simpleMaxPossibleCombinedLimitCents &&|>->>=#1`]:
    mathEntry("the else-if branch is only entered when !inAgeUncertaintyBand, so totalDeferralsCents <= maxPossibleCombinedLimitCents implies maxSimplePlanDeferralsCents > simpleMaxPossibleCombinedLimitCents"),
  [`${ED}|evaluateOwnerElectiveDeferrals|limits.mandatoryRothCatchUpFicaThresholdCents > 0 &&|0->1#1`]:
    yearCoincidence("shipped mandatoryRothCatchUpFicaThresholdCents is either 0 (<=2025) or 15_000_000 (>=2026), never 1"),

  [`${SA}|computeForm2106PartII|const firstCents = firstMiles > 0 ? math.roundRational(BigInt(firstMiles) * BigInt(mileage.centsPerMileTenths), 10n) : 0;|>->>=#1`]:
    mathEntry(ZERO_MUL),
  [`${SA}|computeForm2106PartII|secondMiles > 0 && mileage.secondHalfCentsPerMileTenths !== undefined|>->>=#1`]: mathEntry(ZERO_MUL),
  [`${SA}|computeForm2106PartII|const l27 = businessMiles > 0 ? math.roundRational(BigInt(l26) * BigInt(businessMiles), BigInt(v.totalMiles)) : 0;|>->>=#1`]:
    mathEntry(ZERO_MUL),
  [`${SA}|computeForm2106PartII|hasSectionDDepreciation: vehicles.some((v) => (v.sectionC?.line28DepreciationCents ?? 0) > 0),|v.sectionC?.line28DepreciationCents ?? 0->v.sectionC?.line28DepreciationCents#1`]:
    mathEntry(UNDEF_GT_ZERO),
  [`${SA}|calculateForm2106|let eligible = false;|false->true#1`]:
    mathEntry("eligible is unconditionally reassigned in all three branches of the category if/else-if/else chain"),
  [`${SA}|calculateForm2106|eligible = (input.reservistMilesFromHome ?? 0) > RESERVIST_MIN_MILES;|input.reservistMilesFromHome ?? 0->input.reservistMilesFromHome#1`]:
    mathEntry("undefined > 100 evaluates false identically to 0 > 100"),
  [`${SA}|calculateForm2106|eligible = (input.reservistMilesFromHome ?? 0) > RESERVIST_MIN_MILES;|0->1#1`]:
    mathEntry("1 > 100 evaluates false identically to 0 > 100"),
  [`${SA}|calculateForm2106|const employerCountOk = (input.performingArtistEmployerCount ?? 0) >= 2;|0->1#1`]:
    mathEntry("1 >= 2 evaluates false identically to 0 >= 2"),
  [`${SA}|calculateForm2106|const employerCountOk = (input.performingArtistEmployerCount ?? 0) >= 2;|input.performingArtistEmployerCount ?? 0->input.performingArtistEmployerCount#1`]:
    mathEntry("undefined >= 2 evaluates false identically to 0 >= 2"),

  [`${IRA}|computeIraPhaseoutLimitCents|if (statutoryLimitCents <= 0) return 0;|<=-><#1`]:
    mathEntry("statutoryLimitCents === 0 yields num=0 and Math.min(0, ...) === 0 in all branches"),
  [`${IRA}|computeIraPhaseoutLimitCents|if (!phaseout || magiCents <= phaseout.startCents) return statutoryLimitCents;|<=-><#1`]:
    mathEntry("at magiCents === phaseout.startCents, remaining === range so roundedUpCents === statutoryLimitCents"),
  [`${IRA}|calculateIraDeduction|foreignEarnedIncomeExclusionCents: 0,|0->1#1`]:
    mathEntry("fallback iraInput literal is never read by resolveForm2555MagiContext (which reads input.iraDeduction directly)"),
  [`${IRA}|calculateIraDeduction|foreignHousingExclusionOrDeductionCents: 0,|0->1#1`]:
    mathEntry("fallback iraInput literal is never read by resolveForm2555MagiContext (which reads input.iraDeduction directly)"),
  [`${IRA}|calculateIraDeduction|: 0;|0->1#1`]:
    mathEntry("spouseOwnComp is only read when allowsSpousalIra is true; when false, combinedCompensationCents and spouseCompCap ignore it"),
  [`${IRA}|calculateIraDeduction|: 0;|0->1#2`]:
    mathEntry("spouseTotalContrib is only read inside if (allowsSpousalIra)"),
  [`${IRA}|calculateIraDeduction|let spouseCompCap = 0;|0->1#1`]:
    mathEntry("spouseCompCap is overwritten inside if (allowsSpousalIra) and only read inside if (allowsSpousalIra && ...)"),
  [`${IRA}|calculateIraDeduction|math.applyRationalRate(spouse?.traditionalExcessContributionCents ?? 0, 3n, 50n),|0->1#1`]:
    mathEntry("applyRationalRate(1, 3n, 50n) rounds to 0 identically to applyRationalRate(0, 3n, 50n)"),
  [`${IRA}|calculateIraDeduction|math.applyRationalRate(spouse?.rothExcessContributionCents ?? 0, 3n, 50n),|0->1#1`]:
    mathEntry("applyRationalRate(1, 3n, 50n) rounds to 0 identically to applyRationalRate(0, 3n, 50n)"),

  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->0n#2`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->2n#2`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->0n#3`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->2n#3`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|<=-><#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|0->1#2`]:
    mathEntry("calculateForm4562 guards macrsCurrentYearCents with p.futurePlaced and clamps uncappedMacrsCents by unrecoveredForMacrsCents=0"),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|||->&&#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|let currentCents = 0;|0->1#1`]:
    mathEntry("currentCents is unconditionally overwritten on the first loop iteration (placedYear <= taxYear)"),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|<=-><#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|>=->>#1`]:
    mathEntry("at convertedUnits === recoveryUnits, bookCents is already 0 from the final SL year"),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|||->&&#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|<-><=#1`]:
    mathEntry("when remainingUnits === 24n, both branches return 24n"),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|24n->25n#1`]:
    mathEntry("remainingUnits is always a multiple of 3n/12n/24n, so 24n < 25n returns 24n identically"),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|24n->23n#1`]:
    mathEntry("remainingUnits < 23n differs only at remainingUnits === 24n, where both branches return 24n"),
  [`${F4562}|macrsCurrentYearCents|if (!straightLine && slNum * dbDen > dbNum * remainingUnits) straightLine = true;|>->>=#1`]:
    mathEntry("when slNum/remainingUnits === dbNum/dbDen, switching to SL produces the exact same depreciation amount"),
  [`${F4562}|calculateForm4562|section179AllocationSharePercent === 100|100->99#1`]:
    mathEntry("applyRationalRate(x, 100n, 100n) === x identically to the shortcut branch"),
  [`${F4562}|calculateForm4562|section179AllocationSharePercent === 100|100->101#1`]:
    mathEntry("applyRationalRate(x, 100n, 100n) === x identically to the shortcut branch"),
  [`${F4562}|calculateForm4562|if (section179AllocationSharePercent < 100 && claimsSection179) {|100->99#1`]:
    yearCoincidence("shipped allocationSharePercent is always 100 (non-MFS) or 50 (MFS), never 99"),
  [`${F4562}|calculateForm4562|: { bonusRatePercent: 0, electedForty: false, acquisitionDateUnconfirmed: false };|false->true#1`]:
    mathEntry("when !bonusEligibleNow, rawBonusCents is 0 so bonusResolution.electedForty is never pushed to bonusClaims"),
  [`${F4562}|calculateForm4562|: { bonusRatePercent: 0, electedForty: false, acquisitionDateUnconfirmed: false };|false->true#2`]:
    mathEntry("when !bonusEligibleNow, rawBonusCents is 0 so bonusResolution.acquisitionDateUnconfirmed is never checked"),
  [`${F4562}|calculateForm4562|bonusEligibleNow && bonusRatePercent > 0 ? applyRationalRate(unrecoveredBeforeBonusCents, BigInt(bonusRatePercent), 100n) : 0;|&&->||#1`]:
    mathEntry("when !bonusEligibleNow, bonusRatePercent is 0, so applyRationalRate(x, 0n, 100n) === 0"),
  [`${F4562}|calculateForm4562|bonusEligibleNow && bonusRatePercent > 0 ? applyRationalRate(unrecoveredBeforeBonusCents, BigInt(bonusRatePercent), 100n) : 0;|0->1#1`]:
    yearCoincidence("shipped positive bonus rates are >= 20%, never 1%"),
  [`${F4562}|calculateForm4562|bonusEligibleNow && bonusRatePercent > 0 ? applyRationalRate(unrecoveredBeforeBonusCents, BigInt(bonusRatePercent), 100n) : 0;|>->>=#1`]:
    mathEntry("when bonusRatePercent === 0, applyRationalRate(x, 0n, 100n) === 0"),
  [`${F4562}|calculateForm4562|bonusClaims.push({ ...bonusResolution, owner: p.owner === "spouse" && params.includesSpouseWages ? "spouse" : "primary" });|===->!==#1`]:
    mathEntry("bonusFortyPercentElectionWarnings only partitions claims by owner label equality, which is invariant under swapping primary/spouse on MFJ"),
  [`${F4562}|calculateForm4562|bonusClaims.push({ ...bonusResolution, owner: p.owner === "spouse" && params.includesSpouseWages ? "spouse" : "primary" });|"spouse" : "primary"->"primary" : "spouse"#1`]:
    mathEntry("bonusFortyPercentElectionWarnings only partitions claims by owner label equality, which is invariant under swapping primary/spouse"),
  [`${F4562}|calculateForm4562|const k1Tentative179 = k1Requested.length > 0 ? allocateProportionally(k1Section179TentativeCents, k1Requested, roundRational) : [];|>->>=#1`]:
    mathEntry("allocateProportionally(0, [], roundRational) returns [] identically to the ternary fallback"),
  [`${FSA}|allocateCapitalGainLossCents|if (combinedCapitalCents < 0 && allowableCapitalCents > combinedCapitalCents) {|<-><=#1`]:
    mathEntry("combinedCapitalCents === 0 already returned above, so combinedCapitalCents < 0 and <= 0 are identical on integers"),
  [`${FSA}|allocateCapitalGainLossCents|if (combinedCapitalCents < 0 && allowableCapitalCents > combinedCapitalCents) {|0->1#1`]:
    mathEntry("combinedCapitalCents === 0 already returned above, so combinedCapitalCents < 0 and < 1 are identical on integers"),
  [`${FSA}|allocateCapitalGainLossCents|return math.roundRational(combinedCapitalCents < 0 ? -numerator : numerator, BigInt(Math.abs(combinedCapitalCents)));|<-><=#1`]:
    mathEntry("combinedCapitalCents === 0 already returned above, so combinedCapitalCents < 0 and <= 0 are identical on integers"),
  [`${FSA}|allocateCapitalGainLossCents|return math.roundRational(combinedCapitalCents < 0 ? -numerator : numerator, BigInt(Math.abs(combinedCapitalCents)));|0->1#1`]:
    mathEntry("combinedCapitalCents === 0 already returned above, so combinedCapitalCents < 0 and < 1 are identical on integers"),
  [`${FSA}|allocateStudentLoanInterestCents|studentLoanDeductionCents <= 0|<=-><#1`]:
    mathEntry("when studentLoanDeductionCents === 0, roundRational(0n * weight, total) and the fallback both evaluate to 0"),
  [`${FSA}|calculateAdjustedTmtCents|amtTaxableExcessCents: Math.max(0, sumSafeCents([amti, -exemption])),|0->1#1`]:
    mathEntry("applyRate(1, 0.26) and applyRate(0, 0.26) both round to 0 in cents and whole-dollar modes"),

  [`${MAGI}|resolveForm2555MagiContext|dependentCreditsExclusionCents > 0 &&|>->>=#1`]:
    mathEntry("with a zero dependent-credit total both branches give the component exclusion as gross and net plus housing as the add-back, and totalConflict tests the zero total itself"),
  [`${MAGI}|resolveForm2555MagiContext|(componentExclusionCents === 0 && housingDeductionCents > 0 && dependentCreditsExclusionCents === housingDeductionCents)|>->>=#1`]:
    mathEntry("the clause only differs when every amount is 0, and max(0, 0 - 0) also gives a gross exclusion of 0"),
  [`${MAGI}|resolveForm2555MagiContext|(componentExclusionCents === 0 && housingDeductionCents > 0 && dependentCreditsExclusionCents === housingDeductionCents)|0->1#2`]:
    mathEntry("when the exclusion is 0 and the total equals a positive housing deduction, dependentMatchesKnownTotal is already true through componentGrossWithHousingCents"),
  [`${MAGI}|resolveForm2555MagiContext|: componentExclusionCents === 0 && housingDeductionCents > 0|>->>=#1`]:
    mathEntry("with no exclusion and no housing deduction, max(0, total - 0) equals max(0, total)"),
  [`${MAGI}|resolveTerritoryExclusionMagiContext|const totalTerritoryAddBackCents = itemizedCents > 0 && !hasConflict ? itemizedCents : Math.max(itemizedCents, ...possessionTotals);|0->1#1`]:
    mathEntry("an itemized total of 1 cent only exists in cents mode, where no conflict means every other positive total is also 1 cent, so the maximum is 1 cent"),

  [`${AFP}|advanceBracket|const nextLo = next > cur ? Math.max(lo, cur) : Math.max(lo, next);|>->>=#1`]:
    mathEntry("advanceBracket is only called when next !== cur, so > and >= select the same branch"),
  [`${AFP}|advanceBracket|const nextHi = next > cur ? Math.min(hi, next) : Math.min(hi, cur);|>->>=#1`]:
    mathEntry("advanceBracket is only called when next !== cur, so > and >= select the same branch"),
  [`${AFP}|advanceBracket|const probe = nextHi - nextLo <= 1 ? (next > cur ? nextHi : nextLo) : Math.floor((nextLo + nextHi) / 2);|>->>=#1`]:
    mathEntry("advanceBracket is only called when next !== cur, so > and >= select the same branch"),
  [`${AFP}|resolveAdjustedIncomeFixedPoint|let primLo = 0;|0->1#1`]:
    mathEntry("the first advance replaces the lower bound while the upper bound is still MAX_SAFE_INTEGER, and until then the width test is false for 0 and 1 alike"),
  [`${AFP}|resolveAdjustedIncomeFixedPoint|let spouseLo = 0;|0->1#1`]:
    mathEntry("the first advance replaces the lower bound while the upper bound is still MAX_SAFE_INTEGER, and until then the width test is false for 0 and 1 alike"),
  [`${AFP}|form8606SameYearBasisWarnings|nonded: iraDeduction.spouse?.nondeductibleContributionCents ?? 0,|iraDeduction.spouse?.nondeductibleContributionCents ?? 0->iraDeduction.spouse?.nondeductibleContributionCents#1`]:
    mathEntry("undefined > 0 evaluates false identically to 0 > 0"),

  [`${FGI}|scheduleCDeductionsCents|includesSpouse || input.scheduleCOwner === "primary" ? line(input.scheduleCNetProfitCents) : 0,|0->1#1`]:
    mathEntry("lossOnly(1) is max(0, -1) = 0, the same as lossOnly(0)"),
  [`${FGI}|scheduleCDeductionsCents|includesSpouse ? line(input.spouseScheduleCNetProfitCents) : 0,|0->1#1`]:
    mathEntry("lossOnly(1) is max(0, -1) = 0, the same as lossOnly(0)"),

  [`${FDED}|calculateFederalDeductions|const seRetirementDeductionCents = adj.seRetirement?.deductionCents ?? 0;|adj.seRetirement?.deductionCents ?? 0->adj.seRetirement?.deductionCents#1`]:
    mathEntry("calculateQbiDeduction defaults an absent retirement or health deduction with ?? 0"),
  [`${FDED}|calculateFederalDeductions|const seHealthInsuranceDeductionCents = seHealthInsurance?.deductionCents ?? 0;|seHealthInsurance?.deductionCents ?? 0->seHealthInsurance?.deductionCents#1`]:
    mathEntry("calculateQbiDeduction defaults an absent retirement or health deduction with ?? 0"),
  [`${FDED}|calculateFederalDeductions|sources.netLongTermGainLossCents > 0 && sources.combinedCapitalGainLossCents > 0|>->>=#1`]:
    mathEntry("when either gain is exactly 0 and the other is not negative, the smaller of the two is 0"),
  [`${FDED}|calculateFederalDeductions|sources.netLongTermGainLossCents > 0 && sources.combinedCapitalGainLossCents > 0|>->>=#2`]:
    mathEntry("when either gain is exactly 0 and the other is not negative, the smaller of the two is 0"),
  [`${FDED}|calculateFederalDeductions|grossUnrecaptured1250Cents > 0|>->>=#1`]:
    mathEntry("with no depreciation gain, max(0, 0 - residual loss) is 0 because the residual loss is never negative"),
  [`${FDED}|calculateFederalDeductions|taxableIncomeBeforeQbiCents: Math.max(0, taxableIncomeBeforeQbiCents),|0->1#1`]:
    mathEntry("20% of 1 cent rounds to 0 in both modes, and 1 cent is below every QBI threshold"),
  [`${FDED}|calculateFederalDeductions|section199aDividendsCents: Math.max(0, reitAndPtpCents),|0->1#1`]:
    mathEntry("20% of 1 cent rounds to 0 in both modes"),
  [`${FDED}|calculateFederalDeductions|const seLtcUsed = seHealthInsurance?.ltcDeductionCents ?? 0;|seHealthInsurance?.ltcDeductionCents ?? 0->seHealthInsurance?.ltcDeductionCents#1`]:
    mathEntry("undefined > 0 evaluates false identically to 0 > 0"),
  [`${FDED}|calculateFederalDeductions|seLtcUsed > 0|>->>=#1`]:
    mathEntry("a long-term care deduction of 0 lowers the Schedule A premium cap by 0, the same as no context"),
  [`${FDED}|calculateFederalDeductions|sources.form8396CurrentYear?.scheduleAMortgageInterestReductionCents ?? 0,|sources.form8396CurrentYear?.scheduleAMortgageInterestReductionCents ?? 0->sources.form8396CurrentYear?.scheduleAMortgageInterestReductionCents#1`]:
    mathEntry("selectDeductions defaults mccInterestReductionCents to 0"),
  [`${FDED}|calculateFederalDeductions|!useItemized && election > 0|&&->||#1`]:
    mathEntry("the recomputed QBI uses the same gain and taxable income as the selected QBI unless a standard-deduction filer elected gain"),
  [`${FDED}|calculateFederalDeductions|!useItemized && election > 0|>->>=#1`]:
    mathEntry("the recomputed QBI uses the same gain and taxable income as the selected QBI unless a standard-deduction filer elected gain"),
  [`${FDED}|calculateFederalDeductions|const taxableIncomeBeforeQbiCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -obbbDeductionsCents]));|0->1#1`]:
    mathEntry("the amount is only compared with the QBI threshold, which is far above 1 cent"),

  [`${PTC}|iterateSeHealthPtc|let converged = false;|false->true#1`]:
    mathEntry("the loop always runs at least once and assigns converged before it is read"),
  [`${PTC}|iterateSeHealthPtc|if (sumSafeCents([deductionCents, ptcCents]) <= specifiedPremiumsCents) {|<=-><#1`]:
    mathEntry("a deduction whose sum with the credit equals the premiums is its own successor, so the loop ends converged and the fallback is unread"),
  [`${PTC}|planSpecifiedPremiums|const { premiumsPaidCents: premiumsEnteredCents, eligibleMonths: specifiedMonths = 12 } = expectDefined(input.seHealthInsurance);|12->13#1`]:
    mathEntry("specifiedMonths is only compared with 12, and neither 12 nor 13 is below it"),
  [`${PTC}|planSpecifiedPremiums|const forSpecifiedMonths = (cents: number) => (specifiedMonths < 12 ? applyRationalRate(cents, BigInt(specifiedMonths), 12n) : cents);|<-><=#1`]:
    mathEntry("twelve twelfths of an already rounded amount is the same amount"),
  [`${PTC}|planSpecifiedPremiums|const forSpecifiedMonths = (cents: number) => (specifiedMonths < 12 ? applyRationalRate(cents, BigInt(specifiedMonths), 12n) : cents);|12->13#1`]:
    mathEntry("twelve twelfths of an already rounded amount is the same amount"),
  [`${PTC}|applySpecifiedDeduction|status: outcome?.status ?? "not_converged",|outcome?.status ?? "not_converged"->outcome?.status#1`]:
    mathEntry("readers only test the status against unresolved, and this provisional record is replaced before it is returned"),
  [`${PTC}|applySpecifiedDeduction|iterations: outcome?.iterations ?? 0,|outcome?.iterations ?? 0->outcome?.iterations#1`]:
    mathEntry("the provisional iteration count is never read and is replaced before it is returned"),
  [`${PTC}|applySpecifiedDeduction|iterations: outcome?.iterations ?? 0,|0->1#1`]:
    mathEntry("the provisional iteration count is never read and is replaced before it is returned"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|if (!baseForm8962 || !exactForm8962) return base;|||->&&#1`]:
    mathEntry("both Form 8962 outcomes are absent for the same inputs, so they are missing together or not at all"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|const form8962 = form8962With(adj, evaluationMath) ?? baseForm8962;|form8962With(adj, evaluationMath) ?? baseForm8962->form8962With(adj, evaluationMath)#1`]:
    mathEntry("Form 8962 is absent only when the form or the filer's claim to it is, and both are checked before evaluateAt runs"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|plan.specifiedMonths < 12|<-><=#1`]:
    mathEntry("twelve twelfths of an already rounded credit is the same credit"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|plan.specifiedMonths < 12|12->13#1`]:
    mathEntry("twelve twelfths of an already rounded credit is the same credit"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|sumSafeCents([outOfPocketCents, plan.aptcCents > 0 ? repayableAptcCents : 0]),|>->>=#1`]:
    mathEntry("without an advance credit repayableAptcCents is itself 0"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|sumSafeCents([outOfPocketCents, plan.aptcCents > 0 ? repayableAptcCents : 0]),|0->1#2`]:
    mathEntry("without an advance credit the out-of-pocket amount equals the specified premiums, which already bound the limit"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|!settled.form8962.eligible && settled.form8962.fplPercent < 100 && evaluateAt(0, math, repaymentLimitationCents).ptcCents > 0;|<-><=#1`]:
    mathEntry("an ineligible filer at exactly 100% of the poverty line is married filing separately, whose credit is 0 at every deduction"),
  [`${PTC}|calculateCoordinatedAdjustedIncome|!settled.form8962.eligible && settled.form8962.fplPercent < 100 && evaluateAt(0, math, repaymentLimitationCents).ptcCents > 0;|100->101#1`]:
    mathEntry("an ineligible filer at exactly 100% of the poverty line is married filing separately, whose credit is 0 at every deduction"),
};
