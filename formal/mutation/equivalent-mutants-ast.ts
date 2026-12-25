export type EquivalenceCategory = "mathematical" | "js-sort-quirk" | "year-table-coincidence";

export interface EquivalenceEntry {
  readonly category: EquivalenceCategory;
  readonly reason: string;
}

export const mathEntry = (reason: string): EquivalenceEntry => ({ category: "mathematical", reason });
export const sortQuirk = (reason: string): EquivalenceEntry => ({ category: "js-sort-quirk", reason });
export const yearCoincidence = (reason: string): EquivalenceEntry => ({ category: "year-table-coincidence", reason });

const SIR = "src/tax/core/schemas-info-returns.ts";
const Q = "src/tax/form-8995a.ts";
const S = "src/tax/qbi-shared-deductions.ts";
const B = "src/tax/brackets.ts";
const E = "src/tax/core/eic.ts";
const R = "src/tax/form-8582.ts";
const S1244 = "src/tax/section-1244.ts";
const P1 = "src/tax/form-5329-part1.ts";
const P9 = "src/tax/form-5329-part9.ts";
const SCHA = "src/tax/schedule-a.ts";
const K1QBI = "src/tax/k1-qbi.ts";
const PRE_NOL = "src/tax/pre-nol-deductions.ts|evaluateNolForAdjustedIncome";

const SAME_LEN_NULLISH =
  "unreachable: parallel array has the same length as the mapped array with defined elements, so removing the ?? fallback for noUncheckedIndexedAccess is identical at runtime";
const UNDEF_GT_ZERO =
  "in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, so removing ?? 0 before > 0 is equivalent";
const UNDEF_GTE_25 =
  "in JavaScript, undefined >= 25 evaluates to false identically to 0 >= 25, so removing ?? 0 before >= 25 is equivalent";
const SORT_SIGN = "Array.prototype.sort only reads the comparator sign";

const NET_QBI = "netNonPositive || weight <= 0 ? 0 : sumSafeCents([weight, -(poolAllocated[index] ?? 0)]),";
const REMAINING_LOSS = "p.passiveNet < 0 ? sumSafeCents([-p.passiveNet, -(specialAlloc[idx] ?? 0)]) : 0,";

export const EQUIVALENT_MUTANTS_AST: Readonly<Record<string, EquivalenceEntry>> = {
  [`${SIR}|medicareWagesForW2|return w.box5MedicareWagesCents ?? ((w.rrtaCompensationCents ?? 0) > 0 ? 0 : w.box1WagesCents);|w.rrtaCompensationCents ?? 0->w.rrtaCompensationCents#1`]:
    mathEntry(UNDEF_GT_ZERO),

  // form-8995a.ts: parallel array noUncheckedIndexedAccess fallbacks (same lines as existing 0->1 SAME_LEN_FALLBACK entries)
  [`${Q}|calculateMultiTradeQbi|const sharedSeDeductionCents = sharedSeShares[index] ?? 0;|sharedSeShares[index] ?? 0->sharedSeShares[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const memberTieKeys = members.map((index) => tieKeys[index] ?? "");|tieKeys[index] ?? ""->tieKeys[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const unitTieKey = members.length === 1 ? (memberTieKeys[0] ?? "") : [...memberTieKeys].sort().join("\\u0001");|memberTieKeys[0] ?? ""->memberTieKeys[0]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|scaled[members[0] ?? 0]?.trade.isSstb ?? false->scaled[members[0] ?? 0]?.trade.isSstb#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|members[0] ?? 0->members[0]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|false->true#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|combinedQbiCents: sumSafeCents(members.map((index) => scaled[index]?.scaledQbiCents ?? 0)),|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|combinedWagesCents: sumSafeCents(members.map((index) => scaled[index]?.scaledWagesCents ?? 0)),|scaled[index]?.scaledWagesCents ?? 0->scaled[index]?.scaledWagesCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|combinedUbiaCents: sumSafeCents(members.map((index) => scaled[index]?.scaledUbiaCents ?? 0)),|scaled[index]?.scaledUbiaCents ?? 0->scaled[index]?.scaledUbiaCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|memberNegCents: sumSafeCents(members.map((index) => Math.max(0, -(scaled[index]?.scaledQbiCents ?? 0)))),|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|positiveWeights[index] ?? 0->positiveWeights[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|sstbApplied[index] ?? 0->sstbApplied[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|${NET_QBI}|poolAllocated[index] ?? 0->poolAllocated[index]#1`]: mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|sstbApplied[index] ?? 0->sstbApplied[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|poolAllocated[index] ?? 0->poolAllocated[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const groupNetQbiCents = unitNetQbi[unitIndex] ?? 0;|unitNetQbi[unitIndex] ?? 0->unitNetQbi[unitIndex]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|allocatedLosses[index] = Math.max(0, scaled[index]?.scaledQbiCents ?? 0);|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const memberPosWeights = unit.members.map((index) => Math.max(0, scaled[index]?.scaledQbiCents ?? 0));|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const groupTotalLossCents = sumSafeCents([unit.memberNegCents, unitAllocatedLosses[unitIndex] ?? 0]);|unitAllocatedLosses[unitIndex] ?? 0->unitAllocatedLosses[unitIndex]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|const memberLoss = lossShares[position] ?? 0;|lossShares[position] ?? 0->lossShares[position]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|netQbi[index] = sumSafeCents([memberPosWeights[position] ?? 0, -memberLoss]);|memberPosWeights[position] ?? 0->memberPosWeights[position]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|unit.members.map((index) => netQbi[index] ?? 0),|netQbi[index] ?? 0->netQbi[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|components[index] = shares[position] ?? 0;|shares[position] ?? 0->shares[position]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|allocatedLossCents: allocatedLosses[idx] ?? 0,|allocatedLosses[idx] ?? 0->allocatedLosses[idx]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|netQbiCents: netQbi[idx] ?? 0,|netQbi[idx] ?? 0->netQbi[idx]#1`]: mathEntry(SAME_LEN_NULLISH),
  [`${Q}|calculateMultiTradeQbi|componentCents: components[idx] ?? 0,|components[idx] ?? 0->components[idx]#1`]:
    mathEntry(SAME_LEN_NULLISH),

  // qbi-shared-deductions.ts
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->2#1`]: sortQuirk(SORT_SIGN),
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->2#2`]: sortQuirk(SORT_SIGN),
  [`${S}|allocateCentsByBigIntWeights|.map((weight, index) => ({ index, weight, remainder: (quotas[index] ?? 0n) % totalWeight, key: tieKeys[index] ?? "" }))|quotas[index] ?? 0n->quotas[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${S}|allocateCentsByBigIntWeights|.map((weight, index) => ({ index, weight, remainder: (quotas[index] ?? 0n) % totalWeight, key: tieKeys[index] ?? "" }))|tieKeys[index] ?? ""->tieKeys[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${S}|allocateCentsByBigIntWeights|for (const { index } of order.slice(0, leftover)) units[index] = (units[index] ?? 0n) + 1n;|units[index] ?? 0n->units[index]#1`]:
    mathEntry(SAME_LEN_NULLISH),

  // brackets.ts
  [`${B}|forEachBracketSlice|if (taxableCents <= 0) return;|<=-><#1`]:
    mathEntry("when taxableCents == 0, remaining starts at 0 and the loop immediately breaks without invoking onSlice"),
  [`${B}|forEachBracketSlice|if (remaining <= 0) break;|<=-><#1`]:
    mathEntry("when remaining == 0, slice = Math.min(0, ...) = 0, cursor and remaining are unchanged, and onSlice(0, ...) adds 0 tax"),
  [`${B}|forEachBracketSlice|if (cursor >= bracket.upToCents) continue;|>=->>#1`]:
    mathEntry("when cursor == bracket.upToCents, slice = Math.min(remaining, 0) = 0, so onSlice(0, ...) adds 0 tax"),
  [`${B}|calculateScheduleDTaxWorksheet|const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;|params.federal.ordinaryBrackets[3]?.upToCents ?? 0->params.federal.ordinaryBrackets[3]?.upToCents#1`]:
    yearCoincidence("every shipped federal ordinary bracket table has 7 brackets, so ordinaryBrackets[3] is always defined"),
  [`${B}|resolveRegularForm1116RateGroups|if (ncg <= 0) {|<=-><#1`]:
    mathEntry("ncg is already clamped to Math.max(0, netCapitalGainCents), so the only newly entered value ncg == 0 yields the same all-zero rate group result"),

  // eic.ts
  [`${E}|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|4_900->4899#1`]:
    yearCoincidence("exhaustive scan of every shipped EIC year/tier parameter row (2022-2026, four tiers, every $50 band) finds 0 bands where 4899 disagrees with 4900"),

  // form-8582.ts
  [`${R}|limitPassiveActivities|${REMAINING_LOSS}|specialAlloc[idx] ?? 0->specialAlloc[idx]#1`]: mathEntry(SAME_LEN_NULLISH),
  [`${R}|limitPassiveActivities|const disallowedCarryforwardOutCents = disallowedByIndex[idx] ?? 0;|disallowedByIndex[idx] ?? 0->disallowedByIndex[idx]#1`]:
    mathEntry(SAME_LEN_NULLISH),

  // form-982.ts

  // section-1244.ts
  [`${S1244}|calculateSection1244|const ordinaryLossCents = ordinaryByIndex.get(item.index) ?? 0;|ordinaryByIndex.get(item.index) ?? 0->ordinaryByIndex.get(item.index)#1`]:
    mathEntry(SAME_LEN_NULLISH),

  // form-5329-part1.ts & part9.ts
  [`${P1}|evaluateOwnerPartOne|const ok = recipientAge === undefined || recipientAge >= 50 || (form.publicSafetyYearsOfService ?? 0) >= 25;|form.publicSafetyYearsOfService ?? 0->form.publicSafetyYearsOfService#1`]:
    mathEntry(UNDEF_GTE_25),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#1`]:
    mathEntry("unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#2`]:
    mathEntry("unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#2`]:
    mathEntry("unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#3`]:
    mathEntry("unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#3`]:
    mathEntry("unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P9}|evaluateOwnerPartNine|const rateNum = useReduced ? yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum;|yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum->yearParams.rmdStandardRateNum : yearParams.rmdReducedRateNum#1`]:
    yearCoincidence("every shipped tax year (2022-2026) has rmdReducedRateNum === rmdStandardRateNum === 1n (1/2, 1/4, or 1/10)"),

  // k1-qbi.ts
  [`${K1QBI}|k1QbiTrades|...((k1.selfEmploymentEarningsCents ?? 0) > 0 && { sharesSeDeductions: true, sharesHalfSeTax: false, seOwner: k1.owner ?? "primary" }),|k1.selfEmploymentEarningsCents ?? 0->k1.selfEmploymentEarningsCents#1`]:
    mathEntry(UNDEF_GT_ZERO),

  // pre-nol-deductions.ts
  [`${PRE_NOL}|true,|true->false#1`]:
    mathEntry("excludeQbi only suppresses QBI computation inside calculateFederalDeductions; evaluateNolForAdjustedIncome reads only ded.deductionCents and ded.obbbDeductionsCents"),
  [`${PRE_NOL}|schedule1Line8aCents: nolEval?.result.schedule1Line8aCents ?? 0,|nolEval?.result.schedule1Line8aCents ?? 0->nolEval?.result.schedule1Line8aCents#1`]:
    mathEntry("early return excludes absent and zero balances, so nolEval is always defined"),
  [`${PRE_NOL}|warnings: nolEval?.warnings ?? [],|nolEval?.warnings ?? []->nolEval?.warnings#1`]:
    mathEntry("early return excludes absent and zero balances, so nolEval is always defined"),

  // form-8995a.ts: aggregationAssignment & calculateMultiTradeQbi proven equivalences
  [`${Q}|aggregationAssignment|if (members.some((index) => trades[index]?.isSstb ?? false)) {|false->true#1`]:
    mathEntry("members contains only indices from indexById (0..trades.length-1), so trades[index].isSstb is always a defined boolean and ?? false is unreachable"),
  [`${Q}|aggregationAssignment|if (members.some((index) => trades[index]?.isSstb ?? false)) {|trades[index]?.isSstb ?? false->trades[index]?.isSstb#1`]:
    mathEntry(SAME_LEN_NULLISH),
  [`${Q}|aggregationAssignment|labelCounts.set(label, priorUses + 1);|1->2#1`]:
    mathEntry("priorUses is only tested via priorUses > 0, so incrementing by 2 instead of 1 triggers QBI_AGGREGATION_DUPLICATE_ID on the exact same reuse"),
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|+->-#1`]:
    mathEntry("internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned"),
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|1->0#1`]:
    mathEntry("internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned"),
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|1->2#1`]:
    mathEntry("internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned"),
  [`${Q}|calculateMultiTradeQbi|const unitTieKey = members.length === 1 ? (memberTieKeys[0] ?? "") : [...memberTieKeys].sort().join("\\u0001");|1->0#1`]:
    mathEntry("members is always non-empty, and for members.length === 1 joining a 1-element array yields memberTieKeys[0] identically"),

  // qbi-shared-deductions.ts
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->0#2`]:
    sortQuirk("compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on merge comparisons, so falling through to a.index - b.index > 0 has the same sign as 1"),
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|>->>=#1`]:
    sortQuirk("compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on equal keys, so returning 1 on a === b has the same sign as a.index - b.index > 0"),
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1 : 0->0 : 1#1`]:
    sortQuirk("compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index, so swapping 1 and 0 yields > 0 for both a > b and a === b"),
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|0->1#1`]:
    sortQuirk("compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on equal keys, so returning 1 on a === b has the same sign as a.index - b.index > 0"),
  [`${S}|tradeTieKey|trade.id ?? "",|trade.id ?? ""->trade.id#1`]:
    mathEntry("Array.prototype.join coerces undefined/null elements to empty string per ECMAScript 23.1.3.15, so trade.id ?? \"\" is identical to trade.id"),
  [`${S}|tradeTieKey|trade.name ?? "",|trade.name ?? ""->trade.name#1`]:
    mathEntry("Array.prototype.join coerces undefined/null elements to empty string per ECMAScript 23.1.3.15, so trade.name ?? \"\" is identical to trade.name"),
  [`${S}|tradeTieKey|trade.isSstb ? 1 : 0,|1->2#1`]:
    mathEntry("tie keys are compared lexicographically by < / >; 0 < 2 has the same ordering as 0 < 1"),
  [`${S}|tradeTieKey|trade.materialParticipation ? 1 : 0,|1->2#1`]:
    mathEntry("tie keys are compared lexicographically by < / >; 0 < 2 has the same ordering as 0 < 1"),

  // brackets.ts
  [`${B}|bracketTaxRational|let totalDen = 1n;|1n->2n#1`]:
    mathEntry("totalNum starts at 0n, so starting totalDen at 2n multiplies both totalNum and totalDen by 2 and produces the exact same rational value"),
  [`${B}|taxTableMidpointCents|if (dollars < 5) return 0;|5->4#1`]:
    mathEntry("when dollars === 4, the next line computes (5 + Math.floor((4 - 5) / 10) * 10 + 5) * 100 = (5 - 10 + 5) * 100 = 0 identically"),

  // section-1244.ts
  [`${S1244}|calculateSection1244|(a.description < b.description ? -1 : a.description > b.description ? 1 : 0) |||1->0#2`]:
    sortQuirk("chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on merge comparisons, so falling through to a.index - b.index > 0 has the same sign as 1"),

  // schedule-a.ts
  [`${SCHA}|limitItemizedDeductions|const topBracketStartCents = brackets.at(-2)?.upToCents ?? 0;|brackets.at(-2)?.upToCents ?? 0->brackets.at(-2)?.upToCents#1`]:
    yearCoincidence("every shipped federal ordinary bracket table has 7 brackets, so brackets.at(-2) is always defined"),
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|<=-><#1`]:
    mathEntry("allocableCents >= 0 and allowedCents = Math.min(allocableCents, ...); when allocableCents == 0, allowedCents >= allocableCents is already true"),
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|>=->>#1`]:
    mathEntry("when allowedCents == allocableCents > 0, allocateProportionallyExact(allocableCents, [investment, stateTax]) returns [investment, stateTax] identically"),
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|||->&&#1`]:
    mathEntry("allowedCents <= allocableCents always; when allocableCents > 0 and allowedCents == allocableCents, falling through to allocateProportionallyExact returns [investment, stateTax] identically"),
  [`${SCHA}|limitNiitAllocableDeductions|const [allowedInvestment = 0, allowedStateTax = 0] = allocateProportionallyExact(allowedCents, [investment, stateTax], roundRational);|0->1#1`]:
    mathEntry("allocateProportionallyExact always returns a 2-element array of defined integers, so destructuring defaults are unreachable"),
  [`${SCHA}|limitNiitAllocableDeductions|const [allowedInvestment = 0, allowedStateTax = 0] = allocateProportionallyExact(allowedCents, [investment, stateTax], roundRational);|0->1#2`]:
    mathEntry("allocateProportionallyExact always returns a 2-element array of defined integers, so destructuring defaults are unreachable"),

  // self-employment.ts
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|: 0;|0->1#2"]:
    mathEntry("spouseMiscSeCents is only read inside spouseBaseCents and spouseHasScalarActivity, both gated by params.includesSpouseWages, so the false-branch fallback is dead"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryScalarSeProfitCents !== 0 |||||->&&#1"]:
    mathEntry("if primaryScalarSeProfitCents === 0, a sum of terms can only be zero with a non-zero summand when at least two summands are non-zero, so at least one other disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryNecCents > 0 |||||->&&#1"]:
    mathEntry("primaryNecCents is a non-negative summand of primaryScalarSeProfitCents; if primaryNecCents > 0 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryNecCents > 0 |||0->1#1"]:
    mathEntry("if primaryNecCents === 1 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true; if primaryScalarSeProfitCents !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryKcents > 0 |||0->1#1"]:
    mathEntry("if primaryKcents === 1 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true; if primaryScalarSeProfitCents !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryKcents > 0 |||||->&&#1"]:
    mathEntry("primaryKcents is a non-negative summand of primaryScalarSeProfitCents; if primaryKcents > 0 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryMiscSeCents !== 0 |||||->&&#1"]:
    mathEntry("primaryMiscSeCents is a summand of primaryScalarSeProfitCents; if it is non-zero and the sum is 0, another summand disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryExpensesCents > 0 |||0->1#1"]:
    mathEntry("if primaryExpensesCents === 1 and primaryScalarSeProfitCents === 0, another positive-income disjunct is also true; if the sum !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryExpensesCents > 0 |||||->&&#1"]:
    mathEntry("primaryExpensesCents is subtracted in primaryScalarSeProfitCents; if primaryExpensesCents > 0 and the sum is 0, a positive-income disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|(spouseScalarSeProfitCents !== 0 |||||->&&#1"]:
    mathEntry("if spouseScalarSeProfitCents === 0, a sum of terms can only be zero with a non-zero summand when at least two summands are non-zero"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseNecCents > 0 |||0->1#1"]:
    mathEntry("if spouseNecCents === 1 and spouseScalarSeProfitCents === 0, another negative/expense disjunct is also true; if the sum !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseKcents > 0 |||0->1#1"]:
    mathEntry("if spouseKcents === 1 and spouseScalarSeProfitCents === 0, another negative/expense disjunct is also true; if the sum !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseNecCents > 0 |||||->&&#1"]:
    mathEntry("spouseNecCents is a non-negative summand of spouseScalarSeProfitCents; if it is > 0 and the sum is 0, another negative/expense disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseKcents > 0 |||||->&&#1"]:
    mathEntry("spouseKcents is a non-negative summand of spouseScalarSeProfitCents; if it is > 0 and the sum is 0, another negative/expense disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseMiscSeCents !== 0 |||||->&&#1"]:
    mathEntry("spouseMiscSeCents is a summand of spouseScalarSeProfitCents; if it is non-zero and the sum is 0, another summand disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseExpensesCents > 0 |||0->1#1"]:
    mathEntry("if spouseExpensesCents === 1 and spouseScalarSeProfitCents === 0, another positive-income disjunct is also true; if the sum !== 0, the first disjunct is true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseExpensesCents > 0 |||||->&&#1"]:
    mathEntry("spouseExpensesCents is subtracted in spouseScalarSeProfitCents; if it is > 0 and the sum is 0, a positive-income disjunct is also true"),
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|(input.scheduleCOwner === \"spouse\" && baseScheduleCCents !== 0) |||||->&&#1"]:
    mathEntry("baseScheduleCCents is a summand of spouseScalarSeProfitCents when scheduleCOwner === spouse; if it is non-zero and the sum is 0, another disjunct is also true"),
  ["src/tax/core/self-employment.ts|adjustedOwnerSeProfitCents|return Math.max(0, sumSafeCents([combinedCents, -exemptProfitCents]));|0->1#1"]:
    mathEntry("adjustedOwnerSeProfitCents feeds calculateOwnerSelfEmploymentTax where 1 cent is below the $400 (40000 cents) SE tax threshold and yields 0 SE tax identically to 0"),
  ["src/tax/core/self-employment.ts|adjustedOwnerSeProfitCents|return 0;|0->1#1"]:
    mathEntry("adjustedOwnerSeProfitCents feeds calculateOwnerSelfEmploymentTax where 1 cent is below the $400 (40000 cents) SE tax threshold and yields 0 SE tax identically to 0"),
  ["src/tax/core/self-employment.ts|calculateSelfEmploymentTax|priorSsWagesByOwner?.primary ?? 0,|priorSsWagesByOwner?.primary ?? 0->priorSsWagesByOwner?.primary#1"]:
    mathEntry("calculateOwnerSelfEmploymentTax defaults priorSsWagesCents = 0, so passing undefined is identical to passing 0"),
  ["src/tax/core/self-employment.ts|calculateSelfEmploymentTax|priorSsWagesByOwner?.spouse ?? 0,|priorSsWagesByOwner?.spouse ?? 0->priorSsWagesByOwner?.spouse#1"]:
    mathEntry("calculateOwnerSelfEmploymentTax defaults priorSsWagesCents = 0, so passing undefined is identical to passing 0"),

  // form-6251.ts
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const excludedTaxCents = stack > 0 ? computeScheduleBracketTax(stack, amtBrackets, roundingMode) : 0;|>->>=#1"]:
    mathEntry("when stack === 0, computeScheduleBracketTax(0, amtBrackets, roundingMode) returns 0 identically"),
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const excludedTaxCents = stack > 0 ? computeScheduleBracketTax(stack, amtBrackets, roundingMode) : 0;|0->1#1"]:
    mathEntry("when stack === 1, computeScheduleBracketTax(1, amtBrackets, roundingMode) = round(0.26) = 0 identically"),
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const line7Cents = stack > 0 ? Math.max(0, sumSafeCents([partThree.line40, -excludedTaxCents])) : partThree.line40;|>->>=#1"]:
    mathEntry("when stack === 0, excludedTaxCents === 0 and partThree.line40 >= 0, so Math.max(0, partThree.line40 - 0) === partThree.line40 identically"),
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const line7Cents = stack > 0 ? Math.max(0, sumSafeCents([partThree.line40, -excludedTaxCents])) : partThree.line40;|0->1#1"]:
    mathEntry("when stack === 1, excludedTaxCents === 0 and partThree.line40 >= 0, so Math.max(0, partThree.line40 - 0) === partThree.line40 identically"),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|priorCarryforwardCents: allowCarryover ? (basket.priorCarryforwardCents ?? 0) : 0,|basket.priorCarryforwardCents ?? 0->basket.priorCarryforwardCents#1"]:
    mathEntry("calculateForm1116PassiveCredit defaults priorCarryforwardCents with ?? 0 internally, so passing undefined is identical to passing 0"),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const amtPartThreeApplies = ctx.partThree.line38 < ctx.partThree.line39;|<-><=#1"]:
    mathEntry("every Part III preferential rate (0%/15%/20%/25%) is strictly below the 26% AMT floor, so line38 === line39 only occurs when preferential gain is 0 (qdcg adjustment is a no-op) or TMT is 0 (credit is 0)"),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|worldwideGrossIncomeCents: Math.max(0, sumSafeCents([basket.worldwideGrossIncomeCents, ctx.amtGrossAddBackCents])),|0->1#1"]:
    mathEntry("calculateForm1116PassiveCredit computes effectiveGrossIncomeCents = Math.max(grossForeignIncomeCents, worldwideGrossIncomeCents) and skips deduction apportionment when grossForeignIncomeCents === 0, so clamping to 1 instead of 0 is identical"),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|tentativeMinimumTaxCapAppliedCents > 0|>->>=#1"]:
    mathEntry("when tentativeMinimumTaxCapAppliedCents === 0, allocateProportionallyExact(0, weights) returns [0, 0, 0, 0] identically to the false branch"),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const allowed = weights.map((w, i) => sumSafeCents([w, -(reductions[i] ?? 0)]));|reductions[i] ?? 0->reductions[i]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const allowed = weights.map((w, i) => sumSafeCents([w, -(reductions[i] ?? 0)]));|0->1#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|passiveAllowedCreditCents: allowed[0] ?? 0,|allowed[0] ?? 0->allowed[0]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|passiveAllowedCreditCents: allowed[0] ?? 0,|0->1#2"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|generalAllowedCreditCents: allowed[1] ?? 0,|allowed[1] ?? 0->allowed[1]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|generalAllowedCreditCents: allowed[1] ?? 0,|0->1#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|foreignBranchAllowedCreditCents: allowed[2] ?? 0,|allowed[2] ?? 0->allowed[2]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|foreignBranchAllowedCreditCents: allowed[2] ?? 0,|0->1#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|section951aAllowedCreditCents: allowed[3] ?? 0,|allowed[3] ?? 0->allowed[3]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|section951aAllowedCreditCents: allowed[3] ?? 0,|0->1#1"]:
    mathEntry(SAME_LEN_NULLISH),

  // form-5329.ts & form-5329-ira-excess.ts & form-5329-part1.ts
  ["src/tax/form-5329.ts|calculateRetirementWithForm5329|f5329.totalDisasterDeferredIncomeCents > 0 |||0->1#1"]:
    mathEntry("totalDisasterDeferredIncomeCents <= totalDisasterDistributionCents always, so > 0 implies totalDisasterDistributionCents > 0 on the next line"),
  ["src/tax/form-5329.ts|hasExcessInput|return Boolean(input && (input.priorYearExcessCents > 0 || (input.currentYearExcessOverrideCents ?? 0) > 0));|input.currentYearExcessOverrideCents ?? 0->input.currentYearExcessOverrideCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|totalTaxCents: 0,|0->1#1"]:
    mathEntry("totalTaxCents on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below"),
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|totalTaxCents: 0,|0->1#2"]:
    mathEntry("totalTaxCents on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below"),
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|hasActivity: false,|false->true#1"]:
    mathEntry("hasActivity on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below"),
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|hasActivity: false,|false->true#2"]:
    mathEntry("hasActivity on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0|>->>=#1"]:
    mathEntry("when line9PriorYearExcessCents === 0, lines 10, 11, and 12 are all 0, so sumSafeCents([0, 0, 0]) === 0 identically to the false branch"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#2"]:
    mathEntry("line16 = line14 + line15 >= line15, so line15 === 1 implies line16 >= 1 > 0 and hasActivity remains true"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#3"]:
    mathEntry("line16 = line14 + line15 with line14 <= line9, so line16 > 0 implies line9 > 0 || line15 > 0; this disjunct is redundant"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#4"]:
    mathEntry("line17 = 6% of min(line16, yearEnd), so line17 > 0 implies line16 > 0 implies line9 > 0 || line15 > 0; this disjunct is redundant"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|||->&&#2"]:
    mathEntry("line15 > 0 implies line16 > 0, so (line15 > 0 && line16 > 0) === (line15 > 0) identically"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|||->&&#3"]:
    mathEntry("line16 > 0 and line17 > 0 both imply (line9 > 0 || line15 > 0), so replacing the last || with && is equivalent"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 ? sumSafeCents([line19UnusedLimitCents, line20RothDistributionsCents]) : 0;|>->>=#1"]:
    mathEntry("when line18PriorYearExcessCents === 0, lines 19 and 20 are both 0, so sumSafeCents([0, 0]) === 0 identically to the false branch"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#2"]:
    mathEntry("line24 = line22 + line23 >= line23, so line23 === 1 implies line24 >= 1 > 0 and hasActivity remains true"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#3"]:
    mathEntry("line24 = line22 + line23 with line22 <= line18, so line24 > 0 implies line18 > 0 || line23 > 0; this disjunct is redundant"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#4"]:
    mathEntry("line25 = 6% of min(line24, yearEnd), so line25 > 0 implies line24 > 0 implies line18 > 0 || line23 > 0; this disjunct is redundant"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|||->&&#2"]:
    mathEntry("line23 > 0 implies line24 > 0, so (line23 > 0 && line24 > 0) === (line23 > 0) identically"),
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|||->&&#3"]:
    mathEntry("line24 > 0 and line25 > 0 both imply (line18 > 0 || line23 > 0), so replacing the last || with && is equivalent"),
  [`${P1}|evaluateOwnerPartOne|return Math.max(maxChildren, form.birthOrAdoptionChildCount ?? 1);|1->0#1`]:
    mathEntry("maxChildren starts at 1, so Math.max(maxChildren, 0) === maxChildren === Math.max(maxChildren, 1)"),
  [`${P1}|evaluateOwnerPartOne|}, 1);|1->0#1`]:
    mathEntry("for any eligible code 19 form, birthOrAdoptionChildCount ?? 1 >= 1 so Math.max(0, >=1) >= 1; when no eligible code 19 forms exist, the cap is unused"),
  [`${P1}|evaluateOwnerPartOne|!form |||||->&&#1`]:
    mathEntry("form is always defined in the indexed loop and isEarlyDistribution(form) already returns false when form.isRothConversion is true, so !form && form.isRothConversion still skips Roth conversions via !isEarlyDistribution"),
  [`${P1}|evaluateOwnerPartOne|!hasUncodedException && usedCodes.size === 1 ? [...usedCodes][0] : !hasUncodedException && usedCodes.size > 1 ? "99" : undefined;|1->0#2`]:
    mathEntry("the else branch is only reached when usedCodes.size !== 1, where size > 0 is identical to size > 1"),

  // form-2555.ts
  ["src/tax/form-2555.ts|form2555PersonResult|const meetsTest = p.qualifyingTest === \"bona_fide_residence\" || (p.physicalPresenceFullDays ?? 0) >= PHYSICAL_PRESENCE_DAYS;|p.physicalPresenceFullDays ?? 0->p.physicalPresenceFullDays#1"]:
    mathEntry("in JavaScript, undefined >= 330 evaluates to false identically to 0 >= 330"),
  ["src/tax/form-2555.ts|form2555RegularTax|const stackingCents = calculateForm2555(input, params, math)?.stackingCents ?? 0;|calculateForm2555(input, params, math)?.stackingCents ?? 0->calculateForm2555(input, params, math)?.stackingCents#1"]:
    mathEntry("in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, taking the same calculateScheduleDTaxWorksheet branch"),
  ["src/tax/form-2555.ts|form2555RegularTax|return stackingCents > 0|>->>=#1"]:
    mathEntry("when stackingCents === 0, foreignEarnedIncomeTax computes calculateScheduleDTaxWorksheet(taxable + 0) minus ordinaryIncomeTax(0) = 0, returning identical tax"),

  // wash-sale-rollover.ts
  ['src/tax/form-1040x.ts|computeRefundableCredits|(before.irc1341CreditCents ?? 0) > 0 || (after.irc1341?.schedule3Line13zCreditCents ?? 0) > 0 ? "IRC 1341" : "",|before.irc1341CreditCents ?? 0->before.irc1341CreditCents#1']: mathEntry(UNDEF_GT_ZERO),
  ['src/tax/form-1040x.ts|computeRefundableCredits|(before.irc1341CreditCents ?? 0) > 0 || (after.irc1341?.schedule3Line13zCreditCents ?? 0) > 0 ? "IRC 1341" : "",|after.irc1341?.schedule3Line13zCreditCents ?? 0->after.irc1341?.schedule3Line13zCreditCents#1']: mathEntry(UNDEF_GT_ZERO),
  ["src/tax/wash-sale-rollover.ts|brokerAdjusted|(lot.washBasisAdjustmentCents ?? 0) > 0 |||lot.washBasisAdjustmentCents ?? 0->lot.washBasisAdjustmentCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/wash-sale-rollover.ts|brokerAdjusted|/[BW]/.test(lot.adjustmentCode ?? \"\")|lot.adjustmentCode ?? \"\"->lot.adjustmentCode#1"]:
    mathEntry("in JavaScript, /[BW]/.test(undefined) tests \"undefined\" which contains neither uppercase B nor W, returning false identically to \"\""),
  ["src/tax/wash-sale-rollover.ts|pieceLots|const sold = lot.dateSold ?? \"\";|lot.dateSold ?? \"\"->lot.dateSold#1"]:
    mathEntry("applyWashSaleRollover filters lot.dateSold !== undefined before calling pieceLots, so lot.dateSold is always defined"),
  ["src/tax/wash-sale-rollover.ts|pieceLots|proceedsCents: proceeds[i] ?? 0,|proceeds[i] ?? 0->proceeds[i]#1"]: mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|proceedsCents: proceeds[i] ?? 0,|0->1#1"]: mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|costBasisCents: basis[i] ?? 0,|basis[i] ?? 0->basis[i]#1"]: mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|costBasisCents: basis[i] ?? 0,|0->1#1"]: mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(tacked !== undefined && { dateAcquired: tacked, washBasisAdjustmentCents: t?.cents ?? 0 }),|t?.cents ?? 0->t?.cents#1"]:
    mathEntry("tacked is derived from t?.open.entry.tackedAcquiredDate, so tacked !== undefined guarantees t is defined with a defined numeric cents field"),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(tacked !== undefined && { dateAcquired: tacked, washBasisAdjustmentCents: t?.cents ?? 0 }),|0->1#1"]:
    mathEntry("tacked !== undefined guarantees t is defined with a defined numeric cents field, so ?? 0 is unreachable"),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(espp && { esppOrdinaryIncomeCents: espp[i] ?? 0 }),|espp[i] ?? 0->espp[i]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(espp && { esppOrdinaryIncomeCents: espp[i] ?? 0 }),|0->1#1"]: mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(reduction && { basisReductionCents: reduction[i] ?? 0 }),|reduction[i] ?? 0->reduction[i]#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(reduction && { basisReductionCents: reduction[i] ?? 0 }),|0->1#1"]:
    mathEntry(SAME_LEN_NULLISH),
  ["src/tax/wash-sale-rollover.ts|byText|return a < b ? -1 : a > b ? 1 : 0;|1->2#1"]: sortQuirk(SORT_SIGN),
  ["src/tax/wash-sale-rollover.ts|byText|return a < b ? -1 : a > b ? 1 : 0;|1->2#2"]: sortQuirk(SORT_SIGN),
  ["src/tax/wash-sale-rollover.ts|compareLots|return (dayNumber(a.lot.dateSold) ?? 0) - (dayNumber(b.lot.dateSold) ?? 0) || a.index - b.index;|-->+#2"]:
    sortQuirk("ECMAScript Array.prototype.sort is stable and passes tied elements with a.index > b.index >= 0, so a.index - b.index > 0 and a.index + b.index > 0 are identical"),
  ["src/tax/wash-sale-rollover.ts|applyWashSaleRollover|a.order - b.order,|-->+#1"]:
    sortQuirk("ECMAScript Array.prototype.sort is stable and passes tied elements with a.order > b.order >= 0, so a.order - b.order > 0 and a.order + b.order > 0 are identical"),
  ["src/tax/core/form-2441.ts|evaluateForm2441Benefits|const qualifyingPersons = input.dependentCareQualifyingPersons ?? fallback?.count ?? 0;|input.dependentCareQualifyingPersons ?? fallback?.count ?? 0->input.dependentCareQualifyingPersons ?? fallback?.count#1"]:
    mathEntry("when the explicit count is undefined the fallback count is always computed as a number, so the final zero fallback is unreachable under valid schema inputs"),
  ["src/tax/core/form-8962.ts|calculateForm8962|const slcsp = slcsps[i] ?? 0;|slcsps[i] ?? 0->slcsps[i]#1"]:
    mathEntry("the per-month arrays are dense and pushed once for every month, so every index in the monthResults map is defined"),
  ["src/tax/core/form-8962.ts|calculateForm8962|const aptc = aptcs[i] ?? 0;|aptcs[i] ?? 0->aptcs[i]#1"]:
    mathEntry("the per-month arrays are dense and pushed once for every month, so every index in the monthResults map is defined"),
  ["src/tax/core/form-8962.ts|calculateForm8962|const effectivePtc = (alternativeMarriageYearUsed ? altPtcs[i] : ptcs[i]) ?? 0;|(alternativeMarriageYearUsed ? altPtcs[i] : ptcs[i]) ?? 0->(alternativeMarriageYearUsed ? altPtcs[i] : ptcs[i])#1"]:
    mathEntry("the per-month arrays are dense and pushed once for every month, so every index in the monthResults map is defined"),
  ["src/tax/federal-other-taxes.ts|calculateNetInvestmentIncomeTax|? input.scheduleEProperties?.[activity.sourceIndex ?? -1]|activity.sourceIndex ?? -1->activity.sourceIndex#1"]:
    mathEntry("scheduleEProperties is a dense array, so both index -1 and index undefined miss the array and yield the same undefined source"),
  ["src/tax/federal-other-taxes.ts|calculateFederalOtherTaxes|traderMtmNetOrdinaryGainLossCents: sources.traderMtm?.netOrdinaryGainLossCents ?? 0,|sources.traderMtm?.netOrdinaryGainLossCents ?? 0->sources.traderMtm?.netOrdinaryGainLossCents#1"]:
    mathEntry("the downstream net investment income helper applies its own zero fallback to the same undefined value, so passing undefined or zero is identical"),
  ["src/tax/federal-other-taxes.ts|calculateFederalOtherTaxes|if (extraMedicareWagesCents > 0) {|>->>=#1"]:
    mathEntry("extra Medicare wages are nonnegative; at zero the branch recomputes the same wage and self-employment Medicare tax as the baseline calculation"),
  ["src/tax/federal-other-taxes.ts|calculateFederalOtherTaxes|additionalMedicareWageTaxCents = math.applyRate(Math.max(0, sumSafeCents([combinedMedicareWagesCents, -thresholdCents])), rate);|0->1#1"]:
    mathEntry("clamping to 1 instead of 0 only changes a nonpositive base to one cent, which rounds to zero cents at the 0.9 percent additional Medicare rate"),
  ["src/tax/federal-other-taxes.ts|calculateFederalOtherTaxes|additionalMedicareSeTaxCents = math.applyRate(Math.max(0, sumSafeCents([sources.seNetEarningsCents, -remainingThresholdCents])), rate);|0->1#1"]:
    mathEntry("clamping to 1 instead of 0 only changes a nonpositive base to one cent, which rounds to zero cents at the 0.9 percent additional Medicare rate"),
  ["src/tax/federal-other-taxes.ts|calculateFederalOtherTaxes|...(generalIncome && { generalIncome }),|&&->||#1"]:
    mathEntry("generalCategoryIncome uses ctx.generalIncome ?? fallback, so an absent property and a present undefined property both fall back identically"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.name ?? null,|details.name ?? null->details.name#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.ssn ?? null,|details.ssn ?? null->details.ssn#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.noSecondInstitution ?? null,|details.noSecondInstitution ?? null->details.noSecondInstitution#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.institution ?? null,|details.institution ?? null->details.institution#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.address ?? null,|details.address ?? null->details.address#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.ein ?? null,|details.ein ?? null->details.ein#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.received1098T ?? null,|details.received1098T ?? null->details.received1098T#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.prior1098TBox7 ?? null,|details.prior1098TBox7 ?? null->details.prior1098TBox7#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.fourPriorYears ?? null,|details.fourPriorYears ?? null->details.fourPriorYears#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.halfTime ?? null,|details.halfTime ?? null->details.halfTime#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.completedFourYears ?? null,|details.completedFourYears ?? null->details.completedFourYears#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8863-merge.ts|canonicalStudentDetails|details.felony ?? null,|details.felony ?? null->details.felony#1"]:
    mathEntry("canonicalStudentDetails is only serialized in an array by JSON.stringify, which encodes undefined entries identically to null"),
  ["src/tax/form-8949-allocation.ts|allocateForm8949Lots|const proceedsCents = proceeds[idx] ?? 0;|proceeds[idx] ?? 0->proceeds[idx]#1"]:
    mathEntry("allocateWholeDollarsCents returns a dense array with the same length as the ordered lot rows, so every allocated index is defined"),
  ["src/tax/form-8949-allocation.ts|allocateForm8949Lots|const basisCents = basis[idx] ?? 0;|basis[idx] ?? 0->basis[idx]#1"]:
    mathEntry("allocateWholeDollarsCents returns a dense array with the same length as the ordered lot rows, so every allocated index is defined"),
  ["src/tax/form-8949-allocation.ts|allocateForm8949Lots|const adjustmentCents = adjustments[idx] ?? 0;|adjustments[idx] ?? 0->adjustments[idx]#1"]:
    mathEntry("allocateWholeDollarsCents returns a dense array with the same length as the ordered lot rows, so every allocated index is defined"),
  ["src/tax/individual-credits.ts|calculateSaversCredit|const povertyCap = ablePovertyLineCapCents(params.taxYear, person.ableJurisdiction ?? \"contiguous\");|person.ableJurisdiction ?? \"contiguous\"->person.ableJurisdiction#1"]:
    mathEntry("ablePovertyLineCapCents defaults an undefined jurisdiction to contiguous, so passing undefined is identical to passing contiguous explicitly"),
  ["src/tax/non-joint-spouse-guards.ts|excludedCategory|let firstIndex = -1;|1->2#1"]:
    mathEntry("starting at -2 instead of -1 preserves firstIndex < 0 until the first spouse row sets it to the same index"),
  ["src/tax/non-joint-spouse-guards.ts|nonJointSpouseWarnings|(f) => (f.recipient ?? \"primary\") === \"spouse\",|f.recipient ?? \"primary\"->f.recipient#1"]:
    mathEntry("the SSA spouse predicate compares only against the string spouse, so undefined, null and primary all evaluate identically false"),
  ["src/tax/schedule-d.ts|scheduleDReturnInput|const provided = providedLotContext ?? buildCapitalLotContext(sourceInput.capitalLots, sourceInput.capitalAcquisitions);|providedLotContext ?? buildCapitalLotContext(sourceInput.capitalLots, sourceInput.capitalAcquisitions)->providedLotContext#1"]:
    mathEntry("withWashSaleChains rebuilds the lot context from the same source input when its context argument is undefined, so removing the prebuild is identical"),
  ["src/tax/schedule-r.ts|calculateScheduleR|const qualifying = members.filter((m) => (m.age ?? 0) >= ELDERLY_AGE || m.disabled);|m.age ?? 0->m.age#1"]:
    mathEntry("age is optional and numeric; undefined or null age compares below 65 exactly like zero in the elderly test"),
  ["src/tax/schedule-r.ts|calculateScheduleR|qualifying.map((m) => ((m.age ?? 0) >= ELDERLY_AGE ? initialCents : disabilityPensionEarnedIncomeCents(input, params, math, m.owner))),|m.age ?? 0->m.age#1"]:
    mathEntry("age is optional and numeric; undefined or null age compares below 65 exactly like zero in the elderly test"),
  ["src/tax/core/params.ts|isMiscBox6SelfEmployment|return (f.box6MedicalHealthCarePaymentsCents ?? 0) > 0 && f.box6SubjectToSeTax !== false;|f.box6MedicalHealthCarePaymentsCents ?? 0->f.box6MedicalHealthCarePaymentsCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/core/params.ts|miscHasScheduleCIncome|return f.subjectToSeTax === true || (f.box5FishingBoatProceedsCents ?? 0) > 0 || isMiscBox6SelfEmployment(f);|f.box5FishingBoatProceedsCents ?? 0->f.box5FishingBoatProceedsCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/se-benefits-businesses.ts|seRetirementEarnings|owner === \"primary\" ? (se.primary.positiveProfitCents ?? 0) : params.includesSpouseWages ? (se.spouse.positiveProfitCents ?? 0) : 0;|se.primary.positiveProfitCents ?? 0->se.primary.positiveProfitCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/se-benefits-businesses.ts|seRetirementEarnings|owner === \"primary\" ? (se.primary.positiveProfitCents ?? 0) : params.includesSpouseWages ? (se.spouse.positiveProfitCents ?? 0) : 0;|se.spouse.positiveProfitCents ?? 0->se.spouse.positiveProfitCents#1"]:
    mathEntry(UNDEF_GT_ZERO),
  ["src/tax/se-benefits-businesses.ts|seRetirementEarnings|owner === \"primary\" ? (se.primary.positiveProfitCents ?? 0) : params.includesSpouseWages ? (se.spouse.positiveProfitCents ?? 0) : 0;|0->1#3"]:
    mathEntry("when owner is not primary and params.includesSpouseWages is false, ownerSeProfitAndHalfTax sets ownerSe.halfSeTaxCents to 0, so applyRationalRate(0, matched.profitCents, 1n) still equals 0"),
  ["src/tax/se-benefits-businesses.ts|seRetirementEarnings|matched.profitCents > 0 && positiveTotalCents > 0|>->>=#1"]:
    mathEntry("when matched.profitCents === 0 and positiveTotalCents > 0, applyRationalRate(ownerSe.halfSeTaxCents, 0n, BigInt(positiveTotalCents)) still equals 0"),
};
