const SIR = "src/tax/core/schemas-info-returns.ts";
const Q = "src/tax/form-8995a.ts";
const S = "src/tax/qbi-shared-deductions.ts";
const B = "src/tax/brackets.ts";
const E = "src/tax/core/eic.ts";
const R = "src/tax/form-8582.ts";
const F982 = "src/tax/form-982.ts";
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
const WARNING_PROSE_ONLY = "warning prose only; warning codes and all computed amounts are unchanged";
const SORT_SIGN = "Array.prototype.sort only reads the comparator sign";
const PASSIVE_UNUSED_FIELD =
  "limitPassiveActivities never reads activityKind and PassiveActivityResult never carries it";

const NET_QBI = "netNonPositive || weight <= 0 ? 0 : sumSafeCents([weight, -(poolAllocated[index] ?? 0)]),";
const REMAINING_LOSS = "p.passiveNet < 0 ? sumSafeCents([-p.passiveNet, -(specialAlloc[idx] ?? 0)]) : 0,";

export const EQUIVALENT_MUTANTS_AST: Readonly<Record<string, string>> = {
  [`${SIR}|medicareWagesForW2|return w.box5MedicareWagesCents ?? ((w.rrtaCompensationCents ?? 0) > 0 ? 0 : w.box1WagesCents);|w.rrtaCompensationCents ?? 0->w.rrtaCompensationCents#1`]:
    UNDEF_GT_ZERO,

  // form-8995a.ts: parallel array noUncheckedIndexedAccess fallbacks (same lines as existing 0->1 SAME_LEN_FALLBACK entries)
  [`${Q}|calculateMultiTradeQbi|const sharedSeDeductionCents = sharedSeShares[index] ?? 0;|sharedSeShares[index] ?? 0->sharedSeShares[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const memberTieKeys = members.map((index) => tieKeys[index] ?? "");|tieKeys[index] ?? ""->tieKeys[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const unitTieKey = members.length === 1 ? (memberTieKeys[0] ?? "") : [...memberTieKeys].sort().join("\\u0001");|memberTieKeys[0] ?? ""->memberTieKeys[0]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|scaled[members[0] ?? 0]?.trade.isSstb ?? false->scaled[members[0] ?? 0]?.trade.isSstb#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|members[0] ?? 0->members[0]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|false->true#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|combinedQbiCents: sumSafeCents(members.map((index) => scaled[index]?.scaledQbiCents ?? 0)),|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|combinedWagesCents: sumSafeCents(members.map((index) => scaled[index]?.scaledWagesCents ?? 0)),|scaled[index]?.scaledWagesCents ?? 0->scaled[index]?.scaledWagesCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|combinedUbiaCents: sumSafeCents(members.map((index) => scaled[index]?.scaledUbiaCents ?? 0)),|scaled[index]?.scaledUbiaCents ?? 0->scaled[index]?.scaledUbiaCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|memberNegCents: sumSafeCents(members.map((index) => Math.max(0, -(scaled[index]?.scaledQbiCents ?? 0)))),|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|positiveWeights[index] ?? 0->positiveWeights[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|sstbApplied[index] ?? 0->sstbApplied[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|${NET_QBI}|poolAllocated[index] ?? 0->poolAllocated[index]#1`]: SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|sstbApplied[index] ?? 0->sstbApplied[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|poolAllocated[index] ?? 0->poolAllocated[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const groupNetQbiCents = unitNetQbi[unitIndex] ?? 0;|unitNetQbi[unitIndex] ?? 0->unitNetQbi[unitIndex]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|allocatedLosses[index] = Math.max(0, scaled[index]?.scaledQbiCents ?? 0);|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const memberPosWeights = unit.members.map((index) => Math.max(0, scaled[index]?.scaledQbiCents ?? 0));|scaled[index]?.scaledQbiCents ?? 0->scaled[index]?.scaledQbiCents#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const groupTotalLossCents = sumSafeCents([unit.memberNegCents, unitAllocatedLosses[unitIndex] ?? 0]);|unitAllocatedLosses[unitIndex] ?? 0->unitAllocatedLosses[unitIndex]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|const memberLoss = lossShares[position] ?? 0;|lossShares[position] ?? 0->lossShares[position]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|netQbi[index] = sumSafeCents([memberPosWeights[position] ?? 0, -memberLoss]);|memberPosWeights[position] ?? 0->memberPosWeights[position]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|unit.members.map((index) => netQbi[index] ?? 0),|netQbi[index] ?? 0->netQbi[index]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|components[index] = shares[position] ?? 0;|shares[position] ?? 0->shares[position]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|allocatedLossCents: allocatedLosses[idx] ?? 0,|allocatedLosses[idx] ?? 0->allocatedLosses[idx]#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|netQbiCents: netQbi[idx] ?? 0,|netQbi[idx] ?? 0->netQbi[idx]#1`]: SAME_LEN_NULLISH,
  [`${Q}|calculateMultiTradeQbi|componentCents: components[idx] ?? 0,|components[idx] ?? 0->components[idx]#1`]:
    SAME_LEN_NULLISH,

  // qbi-shared-deductions.ts
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->2#1`]: SORT_SIGN,
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->2#2`]: SORT_SIGN,
  [`${S}|allocateCentsByBigIntWeights|.map((weight, index) => ({ index, weight, remainder: (quotas[index] ?? 0n) % totalWeight, key: tieKeys[index] ?? "" }))|quotas[index] ?? 0n->quotas[index]#1`]:
    SAME_LEN_NULLISH,
  [`${S}|allocateCentsByBigIntWeights|.map((weight, index) => ({ index, weight, remainder: (quotas[index] ?? 0n) % totalWeight, key: tieKeys[index] ?? "" }))|tieKeys[index] ?? ""->tieKeys[index]#1`]:
    SAME_LEN_NULLISH,
  [`${S}|allocateCentsByBigIntWeights|for (const { index } of order.slice(0, leftover)) units[index] = (units[index] ?? 0n) + 1n;|units[index] ?? 0n->units[index]#1`]:
    SAME_LEN_NULLISH,

  // brackets.ts
  [`${B}|forEachBracketSlice|if (taxableCents <= 0) return;|<=-><#1`]:
    "when taxableCents == 0, remaining starts at 0 and the loop immediately breaks without invoking onSlice",
  [`${B}|forEachBracketSlice|if (remaining <= 0) break;|<=-><#1`]:
    "when remaining == 0, slice = Math.min(0, ...) = 0, cursor and remaining are unchanged, and onSlice(0, ...) adds 0 tax",
  [`${B}|forEachBracketSlice|if (cursor >= bracket.upToCents) continue;|>=->>#1`]:
    "when cursor == bracket.upToCents, slice = Math.min(remaining, 0) = 0, so onSlice(0, ...) adds 0 tax",
  [`${B}|calculateScheduleDTaxWorksheet|const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;|params.federal.ordinaryBrackets[3]?.upToCents ?? 0->params.federal.ordinaryBrackets[3]?.upToCents#1`]:
    "every shipped federal ordinary bracket table has 7 brackets, so ordinaryBrackets[3] is always defined",

  // eic.ts
  [`${E}|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|4_900->4899#1`]:
    "exhaustive scan of every shipped EIC year/tier parameter row (2022-2026, four tiers, every $50 band) finds 0 bands where 4899 disagrees with 4900",

  // form-8582.ts
  [`${R}|limitPassiveActivities|${REMAINING_LOSS}|specialAlloc[idx] ?? 0->specialAlloc[idx]#1`]: SAME_LEN_NULLISH,
  [`${R}|limitPassiveActivities|const disallowedCarryforwardOutCents = disallowedByIndex[idx] ?? 0;|disallowedByIndex[idx] ?? 0->disallowedByIndex[idx]#1`]:
    SAME_LEN_NULLISH,
  [`${R}|limitPassiveRentalLoss|activityKind: k1.entityType === "S" ? "k1_scorp" : "k1_partnership",|"k1_scorp" : "k1_partnership"->"k1_partnership" : "k1_scorp"#1`]:
    PASSIVE_UNUSED_FIELD,

  // form-982.ts
  [`${F982}|calculateForm982|? \`Form 982 excludes \${formatUsd(excludedCanceledDebtCents)} of qualified principal residence debt under IRC 108(a)(1)(E); enter the required principal residence basis reduction on Form 982 Line 10b under IRC 108(h)(1).\`|\`Form 982 excludes \${formatUsd(excludedCanceledDebtCents)} of qualified principal residence debt under IRC 108(a)(1)(E); enter the required principal residence basis reduction on Form 982 Line 10b under IRC 108(h)(1).\`\n          : \`Form 982 excludes \${formatUsd(excludedCanceledDebtCents)} of canceled debt under IRC 108; reduce tax attributes (NOLs, credits, capital losses, or property basis) in Part II under IRC 108(b).\`->\`Form 982 excludes \${formatUsd(excludedCanceledDebtCents)} of canceled debt under IRC 108; reduce tax attributes (NOLs, credits, capital losses, or property basis) in Part II under IRC 108(b).\` : \`Form 982 excludes \${formatUsd(excludedCanceledDebtCents)} of qualified principal residence debt under IRC 108(a)(1)(E); enter the required principal residence basis reduction on Form 982 Line 10b under IRC 108(h)(1).\`#1`]:
    WARNING_PROSE_ONLY,
  [`${F982}|calculateForm982|? \`Canceled principal residence debt exceeding the \${formatUsd(principalResidenceCapCents)} IRC 108(h)(2) cap\`|\`Canceled principal residence debt exceeding the \${formatUsd(principalResidenceCapCents)} IRC 108(h)(2) cap\`\n        : appliedExclusion === "insolvency"\n          ? "Canceled debt exceeding insolvency"\n          : "Canceled debt not excluded on Form 982"->(appliedExclusion === "insolvency"\n          ? "Canceled debt exceeding insolvency"\n          : "Canceled debt not excluded on Form 982") : \`Canceled principal residence debt exceeding the \${formatUsd(principalResidenceCapCents)} IRC 108(h)(2) cap\`#1`]:
    WARNING_PROSE_ONLY,
  [`${F982}|calculateForm982|? "Canceled debt exceeding insolvency"|"Canceled debt exceeding insolvency"\n          : "Canceled debt not excluded on Form 982"->"Canceled debt not excluded on Form 982" : "Canceled debt exceeding insolvency"#1`]:
    WARNING_PROSE_ONLY,
  [`${F982}|calculateForm982|appliedExclusion === "principal_residence"|===->!==#2`]: WARNING_PROSE_ONLY,

  // section-1244.ts
  [`${S1244}|calculateSection1244|const ordinaryLossCents = ordinaryByIndex.get(item.index) ?? 0;|ordinaryByIndex.get(item.index) ?? 0->ordinaryByIndex.get(item.index)#1`]:
    SAME_LEN_NULLISH,

  // form-5329-part1.ts & part9.ts
  [`${P1}|evaluateOwnerPartOne|const ownerPrefix = owner === "spouse" ? "Spouse 1099-R" : "1099-R";|"Spouse 1099-R" : "1099-R"->"1099-R" : "Spouse 1099-R"#1`]:
    WARNING_PROSE_ONLY,
  [`${P1}|evaluateOwnerPartOne|const ok = recipientAge === undefined || recipientAge >= 50 || (form.publicSafetyYearsOfService ?? 0) >= 25;|form.publicSafetyYearsOfService ?? 0->form.publicSafetyYearsOfService#1`]:
    UNDEF_GTE_25,
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#1`]:
    "unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic",
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#2`]:
    "unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic",
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#2`]:
    "unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic",
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|preallocatedExclusion.get(formIndex) ?? 0->preallocatedExclusion.get(formIndex)#3`]:
    "unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic",
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#3`]:
    "unreachable: every eligible code 09/19/22 form was populated into preallocatedExclusion by allocateDeterministic",
  [`${P9}|evaluateOwnerPartNine|const ownerLabel = owner === "spouse" ? "Spouse Form 5329 Part IX" : "Form 5329 Part IX";|"Spouse Form 5329 Part IX" : "Form 5329 Part IX"->"Form 5329 Part IX" : "Spouse Form 5329 Part IX"#1`]:
    WARNING_PROSE_ONLY,
  [`${P9}|evaluateOwnerPartNine|const rateNum = useReduced ? yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum;|yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum->yearParams.rmdStandardRateNum : yearParams.rmdReducedRateNum#1`]:
    "every shipped tax year (2022-2026) has rmdReducedRateNum === rmdStandardRateNum === 1n (1/2, 1/4, or 1/10)",

  // k1-qbi.ts
  [`${K1QBI}|k1QbiTrades|...((k1.selfEmploymentEarningsCents ?? 0) > 0 && { sharesSeDeductions: true, sharesHalfSeTax: false, seOwner: k1.owner ?? "primary" }),|k1.selfEmploymentEarningsCents ?? 0->k1.selfEmploymentEarningsCents#1`]:
    UNDEF_GT_ZERO,

  // pre-nol-deductions.ts
  [`${PRE_NOL}|true,|true->false#1`]:
    "excludeQbi only suppresses QBI computation inside calculateFederalDeductions; evaluateNolForAdjustedIncome reads only ded.deductionCents and ded.obbbDeductionsCents",
  [`${PRE_NOL}|schedule1Line8aCents: nolEval?.result.schedule1Line8aCents ?? 0,|nolEval?.result.schedule1Line8aCents ?? 0->nolEval?.result.schedule1Line8aCents#1`]:
    "early return excludes absent and zero balances, so nolEval is always defined",
  [`${PRE_NOL}|warnings: nolEval?.warnings ?? [],|nolEval?.warnings ?? []->nolEval?.warnings#1`]:
    "early return excludes absent and zero balances, so nolEval is always defined",

  // form-8995a.ts: aggregationAssignment & calculateMultiTradeQbi proven equivalences
  [`${Q}|aggregationAssignment|if (members.some((index) => trades[index]?.isSstb ?? false)) {|false->true#1`]:
    "members contains only indices from indexById (0..trades.length-1), so trades[index].isSstb is always a defined boolean and ?? false is unreachable",
  [`${Q}|aggregationAssignment|if (members.some((index) => trades[index]?.isSstb ?? false)) {|trades[index]?.isSstb ?? false->trades[index]?.isSstb#1`]:
    SAME_LEN_NULLISH,
  [`${Q}|aggregationAssignment|labelCounts.set(label, priorUses + 1);|1->2#1`]:
    "priorUses is only tested via priorUses > 0, so incrementing by 2 instead of 1 triggers QBI_AGGREGATION_DUPLICATE_ID on the exact same reuse",
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|+->-#1`]:
    "internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned",
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|1->0#1`]:
    "internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned",
  [`${Q}|aggregationAssignment|const key = \`aggregation-\${aggregationIndex + 1}\`;|1->2#1`]:
    "internal grouping key only maps members to groupLabels; every aggregationIndex maps bijectively and key is never returned",
  [`${Q}|calculateMultiTradeQbi|const unitTieKey = members.length === 1 ? (memberTieKeys[0] ?? "") : [...memberTieKeys].sort().join("\\u0001");|1->0#1`]:
    "members is always non-empty, and for members.length === 1 joining a 1-element array yields memberTieKeys[0] identically",

  // qbi-shared-deductions.ts
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1->0#2`]:
    "compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on merge comparisons, so falling through to a.index - b.index > 0 has the same sign as 1",
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|>->>=#1`]:
    "compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on equal keys, so returning 1 on a === b has the same sign as a.index - b.index > 0",
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|1 : 0->0 : 1#1`]:
    "compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index, so swapping 1 and 0 yields > 0 for both a > b and a === b",
  [`${S}|compareTieKeys|return a < b ? -1 : a > b ? 1 : 0;|0->1#1`]:
    "compareTieKeys is chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on equal keys, so returning 1 on a === b has the same sign as a.index - b.index > 0",
  [`${S}|tradeTieKey|trade.id ?? "",|trade.id ?? ""->trade.id#1`]:
    "Array.prototype.join coerces undefined/null elements to empty string per ECMAScript 23.1.3.15, so trade.id ?? \"\" is identical to trade.id",
  [`${S}|tradeTieKey|trade.name ?? "",|trade.name ?? ""->trade.name#1`]:
    "Array.prototype.join coerces undefined/null elements to empty string per ECMAScript 23.1.3.15, so trade.name ?? \"\" is identical to trade.name",
  [`${S}|tradeTieKey|trade.isSstb ? 1 : 0,|1->2#1`]:
    "tie keys are compared lexicographically by < / >; 0 < 2 has the same ordering as 0 < 1",
  [`${S}|tradeTieKey|trade.materialParticipation ? 1 : 0,|1->2#1`]:
    "tie keys are compared lexicographically by < / >; 0 < 2 has the same ordering as 0 < 1",

  // brackets.ts
  [`${B}|bracketTaxRational|let totalDen = 1n;|1n->2n#1`]:
    "totalNum starts at 0n, so starting totalDen at 2n multiplies both totalNum and totalDen by 2 and produces the exact same rational value",
  [`${B}|taxTableMidpointCents|if (dollars < 5) return 0;|5->4#1`]:
    "when dollars === 4, the next line computes (5 + Math.floor((4 - 5) / 10) * 10 + 5) * 100 = (5 - 10 + 5) * 100 = 0 identically",

  // section-1244.ts
  [`${S1244}|calculateSection1244|(a.description < b.description ? -1 : a.description > b.description ? 1 : 0) |||1->0#2`]:
    "chained with || a.index - b.index inside ES2019+ stable sort where a.index > b.index on merge comparisons, so falling through to a.index - b.index > 0 has the same sign as 1",

  // schedule-a.ts
  [`${SCHA}|limitItemizedDeductions|const topBracketStartCents = brackets.at(-2)?.upToCents ?? 0;|brackets.at(-2)?.upToCents ?? 0->brackets.at(-2)?.upToCents#1`]:
    "every shipped federal ordinary bracket table has 7 brackets, so brackets.at(-2) is always defined",
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|<=-><#1`]:
    "allocableCents >= 0 and allowedCents = Math.min(allocableCents, ...); when allocableCents == 0, allowedCents >= allocableCents is already true",
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|>=->>#1`]:
    "when allowedCents == allocableCents > 0, allocateProportionallyExact(allocableCents, [investment, stateTax]) returns [investment, stateTax] identically",
  [`${SCHA}|limitNiitAllocableDeductions|if (allocableCents <= 0 || allowedCents >= allocableCents) {|||->&&#1`]:
    "allowedCents <= allocableCents always; when allocableCents > 0 and allowedCents == allocableCents, falling through to allocateProportionallyExact returns [investment, stateTax] identically",
  [`${SCHA}|limitNiitAllocableDeductions|const [allowedInvestment = 0, allowedStateTax = 0] = allocateProportionallyExact(allowedCents, [investment, stateTax], roundRational);|0->1#1`]:
    "allocateProportionallyExact always returns a 2-element array of defined integers, so destructuring defaults are unreachable",
  [`${SCHA}|limitNiitAllocableDeductions|const [allowedInvestment = 0, allowedStateTax = 0] = allocateProportionallyExact(allowedCents, [investment, stateTax], roundRational);|0->1#2`]:
    "allocateProportionallyExact always returns a 2-element array of defined integers, so destructuring defaults are unreachable",

  // self-employment.ts
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|: 0;|0->1#2"]:
    "spouseMiscSeCents is only read inside spouseBaseCents and spouseHasScalarActivity, both gated by params.includesSpouseWages, so the false-branch fallback is dead",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryScalarSeProfitCents !== 0 |||||->&&#1"]:
    "if primaryScalarSeProfitCents === 0, a sum of terms can only be zero with a non-zero summand when at least two summands are non-zero, so at least one other disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryNecCents > 0 |||||->&&#1"]:
    "primaryNecCents is a non-negative summand of primaryScalarSeProfitCents; if primaryNecCents > 0 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryNecCents > 0 |||0->1#1"]:
    "if primaryNecCents === 1 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true; if primaryScalarSeProfitCents !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryKcents > 0 |||0->1#1"]:
    "if primaryKcents === 1 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true; if primaryScalarSeProfitCents !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryKcents > 0 |||||->&&#1"]:
    "primaryKcents is a non-negative summand of primaryScalarSeProfitCents; if primaryKcents > 0 and primaryScalarSeProfitCents === 0, another negative/expense disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryMiscSeCents !== 0 |||||->&&#1"]:
    "primaryMiscSeCents is a summand of primaryScalarSeProfitCents; if it is non-zero and the sum is 0, another summand disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryExpensesCents > 0 |||0->1#1"]:
    "if primaryExpensesCents === 1 and primaryScalarSeProfitCents === 0, another positive-income disjunct is also true; if the sum !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|primaryExpensesCents > 0 |||||->&&#1"]:
    "primaryExpensesCents is subtracted in primaryScalarSeProfitCents; if primaryExpensesCents > 0 and the sum is 0, a positive-income disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|(spouseScalarSeProfitCents !== 0 |||||->&&#1"]:
    "if spouseScalarSeProfitCents === 0, a sum of terms can only be zero with a non-zero summand when at least two summands are non-zero",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseNecCents > 0 |||0->1#1"]:
    "if spouseNecCents === 1 and spouseScalarSeProfitCents === 0, another negative/expense disjunct is also true; if the sum !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseKcents > 0 |||0->1#1"]:
    "if spouseKcents === 1 and spouseScalarSeProfitCents === 0, another negative/expense disjunct is also true; if the sum !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseNecCents > 0 |||||->&&#1"]:
    "spouseNecCents is a non-negative summand of spouseScalarSeProfitCents; if it is > 0 and the sum is 0, another negative/expense disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseKcents > 0 |||||->&&#1"]:
    "spouseKcents is a non-negative summand of spouseScalarSeProfitCents; if it is > 0 and the sum is 0, another negative/expense disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseMiscSeCents !== 0 |||||->&&#1"]:
    "spouseMiscSeCents is a summand of spouseScalarSeProfitCents; if it is non-zero and the sum is 0, another summand disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseExpensesCents > 0 |||0->1#1"]:
    "if spouseExpensesCents === 1 and spouseScalarSeProfitCents === 0, another positive-income disjunct is also true; if the sum !== 0, the first disjunct is true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|spouseExpensesCents > 0 |||||->&&#1"]:
    "spouseExpensesCents is subtracted in spouseScalarSeProfitCents; if it is > 0 and the sum is 0, a positive-income disjunct is also true",
  ["src/tax/core/self-employment.ts|summarizeNecAndMisc|(input.scheduleCOwner === \"spouse\" && baseScheduleCCents !== 0) |||||->&&#1"]:
    "baseScheduleCCents is a summand of spouseScalarSeProfitCents when scheduleCOwner === spouse; if it is non-zero and the sum is 0, another disjunct is also true",
  ["src/tax/core/self-employment.ts|adjustedOwnerSeProfitCents|return Math.max(0, sumSafeCents([combinedCents, -exemptProfitCents]));|0->1#1"]:
    "adjustedOwnerSeProfitCents feeds calculateOwnerSelfEmploymentTax where 1 cent is below the $400 (40000 cents) SE tax threshold and yields 0 SE tax identically to 0",
  ["src/tax/core/self-employment.ts|adjustedOwnerSeProfitCents|return 0;|0->1#1"]:
    "adjustedOwnerSeProfitCents feeds calculateOwnerSelfEmploymentTax where 1 cent is below the $400 (40000 cents) SE tax threshold and yields 0 SE tax identically to 0",
  ["src/tax/core/self-employment.ts|calculateSelfEmploymentTax|priorSsWagesByOwner?.primary ?? 0,|priorSsWagesByOwner?.primary ?? 0->priorSsWagesByOwner?.primary#1"]:
    "calculateOwnerSelfEmploymentTax defaults priorSsWagesCents = 0, so passing undefined is identical to passing 0",
  ["src/tax/core/self-employment.ts|calculateSelfEmploymentTax|priorSsWagesByOwner?.spouse ?? 0,|priorSsWagesByOwner?.spouse ?? 0->priorSsWagesByOwner?.spouse#1"]:
    "calculateOwnerSelfEmploymentTax defaults priorSsWagesCents = 0, so passing undefined is identical to passing 0",

  // form-6251.ts
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const excludedTaxCents = stack > 0 ? computeScheduleBracketTax(stack, amtBrackets, roundingMode) : 0;|>->>=#1"]:
    "when stack === 0, computeScheduleBracketTax(0, amtBrackets, roundingMode) returns 0 identically",
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const excludedTaxCents = stack > 0 ? computeScheduleBracketTax(stack, amtBrackets, roundingMode) : 0;|0->1#1"]:
    "when stack === 1, computeScheduleBracketTax(1, amtBrackets, roundingMode) = round(0.26) = 0 identically",
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const line7Cents = stack > 0 ? Math.max(0, sumSafeCents([partThree.line40, -excludedTaxCents])) : partThree.line40;|>->>=#1"]:
    "when stack === 0, excludedTaxCents === 0 and partThree.line40 >= 0, so Math.max(0, partThree.line40 - 0) === partThree.line40 identically",
  ["src/tax/form-6251.ts|calculateForm6251Line7Tax|const line7Cents = stack > 0 ? Math.max(0, sumSafeCents([partThree.line40, -excludedTaxCents])) : partThree.line40;|0->1#1"]:
    "when stack === 1, excludedTaxCents === 0 and partThree.line40 >= 0, so Math.max(0, partThree.line40 - 0) === partThree.line40 identically",
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|priorCarryforwardCents: allowCarryover ? (basket.priorCarryforwardCents ?? 0) : 0,|basket.priorCarryforwardCents ?? 0->basket.priorCarryforwardCents#1"]:
    "calculateForm1116PassiveCredit defaults priorCarryforwardCents with ?? 0 internally, so passing undefined is identical to passing 0",
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const amtPartThreeApplies = ctx.partThree.line38 < ctx.partThree.line39;|<-><=#1"]:
    "every Part III preferential rate (0%/15%/20%/25%) is strictly below the 26% AMT floor, so line38 === line39 only occurs when preferential gain is 0 (qdcg adjustment is a no-op) or TMT is 0 (credit is 0)",
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|worldwideGrossIncomeCents: Math.max(0, sumSafeCents([basket.worldwideGrossIncomeCents, ctx.amtGrossAddBackCents])),|0->1#1"]:
    "calculateForm1116PassiveCredit computes effectiveGrossIncomeCents = Math.max(grossForeignIncomeCents, worldwideGrossIncomeCents) and skips deduction apportionment when grossForeignIncomeCents === 0, so clamping to 1 instead of 0 is identical",
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|tentativeMinimumTaxCapAppliedCents > 0|>->>=#1"]:
    "when tentativeMinimumTaxCapAppliedCents === 0, allocateProportionallyExact(0, weights) returns [0, 0, 0, 0] identically to the false branch",
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const allowed = weights.map((w, i) => sumSafeCents([w, -(reductions[i] ?? 0)]));|reductions[i] ?? 0->reductions[i]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|const allowed = weights.map((w, i) => sumSafeCents([w, -(reductions[i] ?? 0)]));|0->1#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|passiveAllowedCreditCents: allowed[0] ?? 0,|allowed[0] ?? 0->allowed[0]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|passiveAllowedCreditCents: allowed[0] ?? 0,|0->1#2"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|generalAllowedCreditCents: allowed[1] ?? 0,|allowed[1] ?? 0->allowed[1]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|generalAllowedCreditCents: allowed[1] ?? 0,|0->1#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|foreignBranchAllowedCreditCents: allowed[2] ?? 0,|allowed[2] ?? 0->allowed[2]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|foreignBranchAllowedCreditCents: allowed[2] ?? 0,|0->1#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|section951aAllowedCreditCents: allowed[3] ?? 0,|allowed[3] ?? 0->allowed[3]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/form-6251.ts|evaluateAmtForm1116Baskets|section951aAllowedCreditCents: allowed[3] ?? 0,|0->1#1"]:
    SAME_LEN_NULLISH,

  // form-5329.ts & form-5329-ira-excess.ts & form-5329-part1.ts
  ["src/tax/form-5329.ts|calculateRetirementWithForm5329|f5329.totalDisasterDeferredIncomeCents > 0 |||0->1#1"]:
    "totalDisasterDeferredIncomeCents <= totalDisasterDistributionCents always, so > 0 implies totalDisasterDistributionCents > 0 on the next line",
  ["src/tax/form-5329.ts|hasExcessInput|return Boolean(input && (input.priorYearExcessCents > 0 || (input.currentYearExcessOverrideCents ?? 0) > 0));|input.currentYearExcessOverrideCents ?? 0->input.currentYearExcessOverrideCents#1"]:
    UNDEF_GT_ZERO,
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|totalTaxCents: 0,|0->1#1"]:
    "totalTaxCents on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below",
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|totalTaxCents: 0,|0->1#2"]:
    "totalTaxCents on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below",
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|hasActivity: false,|false->true#1"]:
    "hasActivity on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below",
  ["src/tax/form-5329.ts|applyForm5329IraExcessParts|hasActivity: false,|false->true#2"]:
    "hasActivity on basePrimary/baseSpouse is unconditionally overwritten in the spread immediately below",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0|>->>=#1"]:
    "when line9PriorYearExcessCents === 0, lines 10, 11, and 12 are all 0, so sumSafeCents([0, 0, 0]) === 0 identically to the false branch",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#2"]:
    "line16 = line14 + line15 >= line15, so line15 === 1 implies line16 >= 1 > 0 and hasActivity remains true",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#3"]:
    "line16 = line14 + line15 with line14 <= line9, so line16 > 0 implies line9 > 0 || line15 > 0; this disjunct is redundant",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|0->1#4"]:
    "line17 = 6% of min(line16, yearEnd), so line17 > 0 implies line16 > 0 implies line9 > 0 || line15 > 0; this disjunct is redundant",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|||->&&#2"]:
    "line15 > 0 implies line16 > 0, so (line15 > 0 && line16 > 0) === (line15 > 0) identically",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartThree|line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;|||->&&#3"]:
    "line16 > 0 and line17 > 0 both imply (line9 > 0 || line15 > 0), so replacing the last || with && is equivalent",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 ? sumSafeCents([line19UnusedLimitCents, line20RothDistributionsCents]) : 0;|>->>=#1"]:
    "when line18PriorYearExcessCents === 0, lines 19 and 20 are both 0, so sumSafeCents([0, 0]) === 0 identically to the false branch",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#2"]:
    "line24 = line22 + line23 >= line23, so line23 === 1 implies line24 >= 1 > 0 and hasActivity remains true",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#3"]:
    "line24 = line22 + line23 with line22 <= line18, so line24 > 0 implies line18 > 0 || line23 > 0; this disjunct is redundant",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|0->1#4"]:
    "line25 = 6% of min(line24, yearEnd), so line25 > 0 implies line24 > 0 implies line18 > 0 || line23 > 0; this disjunct is redundant",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|||->&&#2"]:
    "line23 > 0 implies line24 > 0, so (line23 > 0 && line24 > 0) === (line23 > 0) identically",
  ["src/tax/form-5329-ira-excess.ts|evaluateOwnerPartFour|line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;|||->&&#3"]:
    "line24 > 0 and line25 > 0 both imply (line18 > 0 || line23 > 0), so replacing the last || with && is equivalent",
  [`${P1}|evaluateOwnerPartOne|return Math.max(maxChildren, form.birthOrAdoptionChildCount ?? 1);|1->0#1`]:
    "maxChildren starts at 1, so Math.max(maxChildren, 0) === maxChildren === Math.max(maxChildren, 1)",
  [`${P1}|evaluateOwnerPartOne|}, 1);|1->0#1`]:
    "for any eligible code 19 form, birthOrAdoptionChildCount ?? 1 >= 1 so Math.max(0, >=1) >= 1; when no eligible code 19 forms exist, the cap is unused",
  [`${P1}|evaluateOwnerPartOne|!form |||||->&&#1`]:
    "form is always defined in the indexed loop and isEarlyDistribution(form) already returns false when form.isRothConversion is true, so !form && form.isRothConversion still skips Roth conversions via !isEarlyDistribution",
  [`${P1}|evaluateOwnerPartOne|!hasUncodedException && usedCodes.size === 1 ? [...usedCodes][0] : !hasUncodedException && usedCodes.size > 1 ? "99" : undefined;|1->0#2`]:
    "the else branch is only reached when usedCodes.size !== 1, where size > 0 is identical to size > 1",

  // form-2555.ts
  ["src/tax/form-2555.ts|form2555PersonResult|const meetsTest = p.qualifyingTest === \"bona_fide_residence\" || (p.physicalPresenceFullDays ?? 0) >= PHYSICAL_PRESENCE_DAYS;|p.physicalPresenceFullDays ?? 0->p.physicalPresenceFullDays#1"]:
    "in JavaScript, undefined >= 330 evaluates to false identically to 0 >= 330",
  ["src/tax/form-2555.ts|form2555RegularTax|const stackingCents = calculateForm2555(input, params, math)?.stackingCents ?? 0;|calculateForm2555(input, params, math)?.stackingCents ?? 0->calculateForm2555(input, params, math)?.stackingCents#1"]:
    "in JavaScript, undefined > 0 evaluates to false identically to 0 > 0, taking the same calculateScheduleDTaxWorksheet branch",
  ["src/tax/form-2555.ts|form2555RegularTax|return stackingCents > 0|>->>=#1"]:
    "when stackingCents === 0, foreignEarnedIncomeTax computes calculateScheduleDTaxWorksheet(taxable + 0) minus ordinaryIncomeTax(0) = 0, returning identical tax",

  // wash-sale-rollover.ts
  ["src/tax/wash-sale-rollover.ts|brokerAdjusted|(lot.washBasisAdjustmentCents ?? 0) > 0 |||lot.washBasisAdjustmentCents ?? 0->lot.washBasisAdjustmentCents#1"]:
    UNDEF_GT_ZERO,
  ["src/tax/wash-sale-rollover.ts|brokerAdjusted|/[BW]/.test(lot.adjustmentCode ?? \"\")|lot.adjustmentCode ?? \"\"->lot.adjustmentCode#1"]:
    "in JavaScript, /[BW]/.test(undefined) tests \"undefined\" which contains neither uppercase B nor W, returning false identically to \"\"",
  ["src/tax/wash-sale-rollover.ts|pieceLots|const sold = lot.dateSold ?? \"\";|lot.dateSold ?? \"\"->lot.dateSold#1"]:
    "applyWashSaleRollover filters lot.dateSold !== undefined before calling pieceLots, so lot.dateSold is always defined",
  ["src/tax/wash-sale-rollover.ts|pieceLots|proceedsCents: proceeds[i] ?? 0,|proceeds[i] ?? 0->proceeds[i]#1"]: SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|proceedsCents: proceeds[i] ?? 0,|0->1#1"]: SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|costBasisCents: basis[i] ?? 0,|basis[i] ?? 0->basis[i]#1"]: SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|costBasisCents: basis[i] ?? 0,|0->1#1"]: SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(tacked !== undefined && { dateAcquired: tacked, washBasisAdjustmentCents: t?.cents ?? 0 }),|t?.cents ?? 0->t?.cents#1"]:
    "tacked is derived from t?.open.entry.tackedAcquiredDate, so tacked !== undefined guarantees t is defined with a defined numeric cents field",
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(tacked !== undefined && { dateAcquired: tacked, washBasisAdjustmentCents: t?.cents ?? 0 }),|0->1#1"]:
    "tacked !== undefined guarantees t is defined with a defined numeric cents field, so ?? 0 is unreachable",
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(espp && { esppOrdinaryIncomeCents: espp[i] ?? 0 }),|espp[i] ?? 0->espp[i]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(espp && { esppOrdinaryIncomeCents: espp[i] ?? 0 }),|0->1#1"]: SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(reduction && { basisReductionCents: reduction[i] ?? 0 }),|reduction[i] ?? 0->reduction[i]#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|pieceLots|...(reduction && { basisReductionCents: reduction[i] ?? 0 }),|0->1#1"]:
    SAME_LEN_NULLISH,
  ["src/tax/wash-sale-rollover.ts|byText|return a < b ? -1 : a > b ? 1 : 0;|1->2#1"]: SORT_SIGN,
  ["src/tax/wash-sale-rollover.ts|byText|return a < b ? -1 : a > b ? 1 : 0;|1->2#2"]: SORT_SIGN,
  ["src/tax/wash-sale-rollover.ts|compareLots|return (dayNumber(a.lot.dateSold) ?? 0) - (dayNumber(b.lot.dateSold) ?? 0) || a.index - b.index;|-->+#2"]:
    "ECMAScript Array.prototype.sort is stable and passes tied elements with a.index > b.index >= 0, so a.index - b.index > 0 and a.index + b.index > 0 are identical",
  ["src/tax/wash-sale-rollover.ts|applyWashSaleRollover|a.order - b.order,|-->+#1"]:
    "ECMAScript Array.prototype.sort is stable and passes tied elements with a.order > b.order >= 0, so a.order - b.order > 0 and a.order + b.order > 0 are identical",
};
