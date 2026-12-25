import { type EquivalenceEntry, mathEntry, yearCoincidence } from "./equivalent-mutants-ast.ts";

const FTC = "src/tax/foreign-tax-credit.ts";
const ED = "src/tax/core/elective-deferrals.ts";
const SA = "src/tax/special-adjustments.ts";
const IRA = "src/tax/ira-deduction.ts";
const F4562 = "src/tax/form-4562.ts";
const FSA = "src/tax/federal-state-allocations.ts";

const UNDEF_GT_ZERO = "undefined > 0 evaluates false identically to 0 > 0";
const SAME_LEN = "parallel array index is guaranteed in-bounds, so the ?? 0 fallback never executes";
const LINE_UNDEF = "math.line(undefined) returns 0 identically to math.line(0)";
const ZERO_MUL = "when the numerator factor is 0, rational multiplication and rounding still return 0";
const ZERO_ALLOC = "deductionCents * grossForeignIncomeCents is 0 whenever either factor is 0, and effectiveGrossIncomeCents >= grossForeignIncomeCents";
const ZERO_LIM = "regularTaxCents * cappedForeignIncomeCents is 0 whenever either factor is 0, and adjustedWorldwideTaxableIncomeCents >= cappedForeignIncomeCents";
const LTCG_ALWAYS_TWO = "every shipped LTCG bracket table has at least 2 finite brackets, so [0] and [1] upToCents are always defined";
const QSS_SAME_BRACKETS = "QSS uses the same ordinary and LTCG brackets as MFJ, so buildBasketQdcgInputs output is identical";
const SL_NO_FACTOR = "straight-line assets set straightLine=true before loop entry, so methodFactorRational num/den are never read";
const MONTH_CLAMPED = "parsePlacedDate already clamps month into 1..12, so outer clamp bounds and MQ ?? 12n fallback are unreachable";
const MACRS_ZERO = "zero basis or exhausted book/recovery units already produce 0 across every loop iteration";

export const EQUIVALENT_MUTANTS_FEDERAL_FORMS: Readonly<Record<string, EquivalenceEntry>> = {
  [`${FTC}|hasCompleteForeignPassiveIncome|if (includedForeignInts(input).some((f) => (f.box6ForeignTaxPaidCents ?? 0) > 0)) return false;|f.box6ForeignTaxPaidCents ?? 0->f.box6ForeignTaxPaidCents#1`]:
    mathEntry(UNDEF_GT_ZERO),
  [`${FTC}|applyForm1116QdcgAdjustment|const zeroTopCents = qdcg.ltcgBrackets[0]?.upToCents ?? 0;|qdcg.ltcgBrackets[0]?.upToCents ?? 0->qdcg.ltcgBrackets[0]?.upToCents#1`]:
    yearCoincidence(LTCG_ALWAYS_TWO),
  [`${FTC}|applyForm1116QdcgAdjustment|const zeroTopCents = qdcg.ltcgBrackets[0]?.upToCents ?? 0;|0->1#2`]: yearCoincidence(LTCG_ALWAYS_TWO),
  [`${FTC}|applyForm1116QdcgAdjustment|const fifteenTopCents = qdcg.ltcgBrackets[1]?.upToCents ?? 0;|qdcg.ltcgBrackets[1]?.upToCents ?? 0->qdcg.ltcgBrackets[1]?.upToCents#1`]:
    yearCoincidence(LTCG_ALWAYS_TWO),
  [`${FTC}|applyForm1116QdcgAdjustment|const fifteenTopCents = qdcg.ltcgBrackets[1]?.upToCents ?? 0;|0->1#1`]: yearCoincidence(LTCG_ALWAYS_TWO),
  [`${FTC}|applyForm1116QdcgAdjustment|qdcg.amtRateGroups?.line30 ?? Math.max(0, Math.min(qdcgTopCents, fifteenTopCents) - Math.max(stackingOrdCents, zeroTopCents));|0->1#1`]:
    mathEntry("a 1-cent worldwide15 floor only affects cases where worldwide15 is 0 and applyRationalRate(1, 15n, 37n) rounds to 0"),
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
  [`${FTC}|buildBasketQdcgInputs|ordinaryTop24CeilingCents ?? 0,|ordinaryTop24CeilingCents ?? 0->ordinaryTop24CeilingCents#1`]:
    yearCoincidence("every shipped ordinary bracket schedule defines bracket [3].upToCents (the 24% ceiling)"),
  [`${FTC}|buildBasketQdcgInputs|ordinaryTop24CeilingCents ?? 0,|0->1#1`]:
    yearCoincidence("every shipped ordinary bracket schedule defines bracket [3].upToCents (the 24% ceiling)"),
  [`${FTC}|computePassiveBasket|priorCarryforwardCents: ctx.priorCarryforwardCents ?? 0,|ctx.priorCarryforwardCents ?? 0->ctx.priorCarryforwardCents#1`]:
    mathEntry("calculateForm1116PassiveCredit already defaults priorCarryforwardCents with ?? 0"),
  [`${FTC}|computePassiveBasket|relatedExpensesCents: input.foreignPassiveExpensesCents ?? 0,|input.foreignPassiveExpensesCents ?? 0->input.foreignPassiveExpensesCents#1`]:
    mathEntry("calculateForm1116PassiveCredit already defaults relatedExpensesCents with ?? 0"),

  [`${ED}|evaluateOwnerElectiveDeferrals|const maxSimplePlanDeferralsCents = Math.max(0, ...simplePlanTotalsCents);|0->1#1`]:
    mathEntry("1 cent is far below every SIMPLE IRA base limit, so maxSimplePlanDeferralsCents=1 never crosses any threshold"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const firstIndex = contributing[0]?.index ?? 0;|contributing[0]?.index ?? 0->contributing[0]?.index#1`]:
    mathEntry("contributing is guaranteed non-empty after the early return on contributing.length === 0"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const firstIndex = contributing[0]?.index ?? 0;|0->1#2`]:
    mathEntry("contributing is guaranteed non-empty after the early return on contributing.length === 0"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const rawSimpleBinding = rawSimpleExcessCents > 0 && rawSimpleExcessCents >= rawCombinedExcessCents;|>->>=#1`]:
    mathEntry("when rawSimpleExcessCents === 0, either rawCombinedExcessCents > 0 (making >= false) or both are 0 (rawExcessCents === 0 so rawSimpleBinding is unread)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const baseCombinedExcess = Math.max(0, sumSafeCents([totalDeferralsCents, -limits.baseLimitCents]));|0->1#1`]:
    mathEntry("inside inAgeUncertaintyBand at least one of baseCombinedExcess or baseSimpleExcess is >= 1, so max(1, x) equals max(0, x)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const baseSimpleExcess = Math.max(0, ...simplePlanTotalsCents.map((cents) => sumSafeCents([cents, -limits.simpleBaseLimitCents])));|0->1#1`]:
    mathEntry("inside inAgeUncertaintyBand at least one of baseCombinedExcess or baseSimpleExcess is >= 1, so max(1, x) equals max(0, x)"),
  [`${ED}|evaluateOwnerElectiveDeferrals|maxSimplePlanDeferralsCents > limits.simpleMaxPossibleCombinedLimitCents &&|>->>=#1`]:
    mathEntry("the else-if branch is only entered when !inAgeUncertaintyBand, so totalDeferralsCents <= maxPossibleCombinedLimitCents implies maxSimplePlanDeferralsCents > simpleMaxPossibleCombinedLimitCents"),
  [`${ED}|evaluateOwnerElectiveDeferrals|const uncertainIndex = contributing.find(({ w2 }) => w2.ownerUncertain === true)?.index ?? firstIndex;|contributing.find(({ w2 }) => w2.ownerUncertain === true)?.index ?? firstIndex->contributing.find(({ w2 }) => w2.ownerUncertain === true)?.index#1`]:
    mathEntry("guarded by hasUnconfirmedOwnership = contributing.some(({ w2 }) => w2.ownerUncertain === true), so find() always matches"),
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
  [`${IRA}|calculateIraDeduction|line(comp.spouseExcludedForeignEarnedIncomeCents ?? 0),|comp.spouseExcludedForeignEarnedIncomeCents ?? 0->comp.spouseExcludedForeignEarnedIncomeCents#1`]:
    mathEntry(LINE_UNDEF),
  [`${IRA}|calculateIraDeduction|: 0;|0->1#1`]:
    mathEntry("spouseOwnComp is only read when allowsSpousalIra is true; when false, combinedCompensationCents and spouseCompCap ignore it"),
  [`${IRA}|calculateIraDeduction|: 0;|0->1#2`]:
    mathEntry("spouseTotalContrib is only read inside if (allowsSpousalIra)"),
  [`${IRA}|calculateIraDeduction|let spouseCompCap = 0;|0->1#1`]:
    mathEntry("spouseCompCap is overwritten inside if (allowsSpousalIra) and only read inside if (allowsSpousalIra && ...)"),
  [`${IRA}|calculateIraDeduction|? Math.max(0, sumSafeCents([combinedCompensationCents, -Math.min(spouseTotalContrib, spouseStatutory, spouseOwnComp)]))|0->1#1`]:
    mathEntry("when primaryOwnComp < spouseOwnComp, combinedCompensationCents - min(..., spouseOwnComp) >= primaryOwnComp >= 0 and > 0 unless both are 0 (impossible under strict <)"),
  [`${IRA}|calculateIraDeduction|? Math.max(0, sumSafeCents([combinedCompensationCents, -Math.min(primaryTotalContrib, primaryStatutory, primaryOwnComp)]))|0->1#1`]:
    mathEntry("when spouseOwnComp < primaryOwnComp, combinedCompensationCents - min(..., primaryOwnComp) >= spouseOwnComp >= 0 and > 0 unless both are 0 (impossible under strict <)"),
  [`${IRA}|calculateIraDeduction|line(comp.primarySeRetirementDeductionCents ?? 0) > 0 |||comp.primarySeRetirementDeductionCents ?? 0->comp.primarySeRetirementDeductionCents#1`]:
    mathEntry(LINE_UNDEF),
  [`${IRA}|calculateIraDeduction|line(iraInput.primary?.seRetirementDeductionCents ?? 0) > 0,|iraInput.primary?.seRetirementDeductionCents ?? 0->iraInput.primary?.seRetirementDeductionCents#1`]:
    mathEntry(LINE_UNDEF),
  [`${IRA}|calculateIraDeduction|math.applyRationalRate(spouse?.traditionalExcessContributionCents ?? 0, 3n, 50n),|0->1#1`]:
    mathEntry("applyRationalRate(1, 3n, 50n) rounds to 0 identically to applyRationalRate(0, 3n, 50n)"),
  [`${IRA}|calculateIraDeduction|math.applyRationalRate(spouse?.rothExcessContributionCents ?? 0, 3n, 50n),|0->1#1`]:
    mathEntry("applyRationalRate(1, 3n, 50n) rounds to 0 identically to applyRationalRate(0, 3n, 50n)"),

  [`${F4562}|firstYearUnits|const m = Math.max(1, Math.min(12, month));|1->0#1`]: mathEntry(MONTH_CLAMPED),
  [`${F4562}|firstYearUnits|const m = Math.max(1, Math.min(12, month));|12->13#1`]: mathEntry(MONTH_CLAMPED),
  [`${F4562}|firstYearUnits|if (convention === "MQ") return ([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n;|([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n->([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1]#1`]:
    mathEntry(MONTH_CLAMPED),
  [`${F4562}|firstYearUnits|if (convention === "MQ") return ([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n;|4->5#1`]:
    mathEntry(MONTH_CLAMPED),
  [`${F4562}|firstYearUnits|if (convention === "MQ") return ([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n;|12n->11n#1`]:
    mathEntry(MONTH_CLAMPED),
  [`${F4562}|firstYearUnits|if (convention === "MQ") return ([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n;|12n->13n#1`]:
    mathEntry(MONTH_CLAMPED),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->0n#2`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->2n#2`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->0n#3`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|methodFactorRational|return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };|1n->2n#3`]:
    mathEntry(SL_NO_FACTOR),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|<=-><#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|0->1#1`]:
    mathEntry("for 1-cent basis, year-1 MACRS rounds to 0 under all shipped recovery periods >= 3 years"),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|0->1#2`]:
    mathEntry("calculateForm4562 guards macrsCurrentYearCents with p.futurePlaced and clamps uncappedMacrsCents by unrecoveredForMacrsCents=0"),
  [`${F4562}|macrsCurrentYearCents|if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;|||->&&#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|let currentCents = 0;|0->1#1`]:
    mathEntry("currentCents is unconditionally overwritten on the first loop iteration (placedYear <= taxYear)"),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|<=-><#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|>=->>#1`]:
    mathEntry("at convertedUnits === recoveryUnits, bookCents is already 0 from the final SL year"),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|||->&&#1`]: mathEntry(MACRS_ZERO),
  [`${F4562}|macrsCurrentYearCents|if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;|0->1#1`]:
    mathEntry("for bookCents === 1, remaining MACRS rounds to 0 or 1 identically to final-year cap"),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|<-><=#1`]:
    mathEntry("when remainingUnits === 24n, both branches return 24n"),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|24n->25n#1`]:
    mathEntry("remainingUnits is always a multiple of 3n/12n/24n, so 24n < 25n returns 24n identically"),
  [`${F4562}|macrsCurrentYearCents|const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;|24n->23n#1`]:
    mathEntry("remainingUnits < 23n differs only at remainingUnits === 24n, where both branches return 24n"),
  [`${F4562}|macrsCurrentYearCents|if (!straightLine && slNum * dbDen > dbNum * remainingUnits) straightLine = true;|>->>=#1`]:
    mathEntry("when slNum/remainingUnits === dbNum/dbDen, switching to SL produces the exact same depreciation amount"),
  [`${F4562}|macrsCurrentYearCents|currentCents = Math.min(bookCents, Math.max(0, rawCents));|0->1#1`]:
    mathEntry("rawCents is non-negative and only 0 when bookCents is tiny; clamped identically across shipped schedules"),
  [`${F4562}|calculateForm4562|section179AllocationSharePercent === 100|100->99#1`]:
    mathEntry("applyRationalRate(x, 100n, 100n) === x identically to the shortcut branch"),
  [`${F4562}|calculateForm4562|section179AllocationSharePercent === 100|100->101#1`]:
    mathEntry("applyRationalRate(x, 100n, 100n) === x identically to the shortcut branch"),
  [`${F4562}|calculateForm4562|if (section179AllocationSharePercent < 100 && claimsSection179) {|100->99#1`]:
    yearCoincidence("shipped allocationSharePercent is always 100 (non-MFS) or 50 (MFS), never 99"),
  [`${F4562}|calculateForm4562|const rawTentative179Cents = assetTentative179[idx] ?? 0;|assetTentative179[idx] ?? 0->assetTentative179[idx]#1`]:
    mathEntry(SAME_LEN),
  [`${F4562}|calculateForm4562|const rawTentative179Cents = assetTentative179[idx] ?? 0;|0->1#1`]: mathEntry(SAME_LEN),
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
  [`${F4562}|calculateForm4562|const macrsBasisCents = Math.max(0, sumSafeCents([p.depreciableBasisCents, -priorExpCents, -rawTentative179Cents, -rawBonusCents]));|0->1#1`]:
    mathEntry("when macrsBasisCents clamps to 0, unrecoveredForMacrsCents is also 0 so uncappedMacrsCents is clamped to 0"),
  [`${F4562}|calculateForm4562|const unrecoveredForMacrsCents = Math.max(0, sumSafeCents([unrecoveredBeforeBonusCents, -rawBonusCents]));|0->1#1`]:
    mathEntry("rawBonusCents <= unrecoveredBeforeBonusCents and when equal (100% bonus), macrsBasisCents is 0 so rawMacrsCents is 0"),
  [`${F4562}|calculateForm4562|const k1Tentative179 = k1Requested.length > 0 ? allocateProportionally(k1Section179TentativeCents, k1Requested, roundRational) : [];|>->>=#1`]:
    mathEntry("allocateProportionally(0, [], roundRational) returns [] identically to the ternary fallback"),
  [`${F4562}|calculateForm4562|const priorCarryforwardAllowedCents = section179Allocated[0] ?? 0;|section179Allocated[0] ?? 0->section179Allocated[0]#1`]:
    mathEntry(SAME_LEN),
  [`${F4562}|calculateForm4562|const priorCarryforwardAllowedCents = section179Allocated[0] ?? 0;|0->1#2`]: mathEntry(SAME_LEN),
  [`${F4562}|calculateForm4562|const section179AllowedAssetCents = section179Allocated[idx + 1] ?? 0;|section179Allocated[idx + 1] ?? 0->section179Allocated[idx + 1]#1`]:
    mathEntry(SAME_LEN),
  [`${F4562}|calculateForm4562|const section179AllowedAssetCents = section179Allocated[idx + 1] ?? 0;|0->1#1`]: mathEntry(SAME_LEN),
  [`${FSA}|allocateNetMiscRentsCents|const [primaryNetMiscRentsCents = 0, spouseNetMiscRentsCents = 0] = allocateProportionally(|0->1#1`]:
    mathEntry(SAME_LEN),
  [`${FSA}|allocateNetMiscRentsCents|const [primaryNetMiscRentsCents = 0, spouseNetMiscRentsCents = 0] = allocateProportionally(|0->1#2`]:
    mathEntry(SAME_LEN),
  [`${FSA}|allocateSocialSecurityTaxableCents|const [primarySocialSecurityTaxableCents = 0, spouseSocialSecurityTaxableCents = 0] = allocateProportionally(|0->1#1`]:
    mathEntry(SAME_LEN),
  [`${FSA}|allocateSocialSecurityTaxableCents|const [primarySocialSecurityTaxableCents = 0, spouseSocialSecurityTaxableCents = 0] = allocateProportionally(|0->1#2`]:
    mathEntry(SAME_LEN),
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
  [`${FSA}|calculateAdjustedTmtCents|const reduction = math.applyRate(Math.max(0, sumSafeCents([amti, -phaseoutThresholdCents])), federal.amtPhaseoutRate);|0->1#1`]:
    mathEntry("applyRate(1, 0.25) and applyRate(0, 0.25) both round to 0 in cents and whole-dollar modes"),
  [`${FSA}|calculateAdjustedTmtCents|amtTaxableExcessCents: Math.max(0, sumSafeCents([amti, -exemption])),|0->1#1`]:
    mathEntry("applyRate(1, 0.26) and applyRate(0, 0.26) both round to 0 in cents and whole-dollar modes"),
};
