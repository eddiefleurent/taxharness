import {
  EQUIVALENT_MUTANTS_AST,
  type EquivalenceCategory,
  type EquivalenceEntry,
  mathEntry,
  sortQuirk,
  yearCoincidence,
} from "./equivalent-mutants-ast.ts";
import { EQUIVALENT_MUTANTS_FEDERAL_FORMS } from "./equivalent-mutants-federal-forms.ts";
import { EQUIVALENT_MUTANTS_BUSINESS_PROPERTY } from "./equivalent-mutants-business-property.ts";
import { EQUIVALENT_MUTANTS_EXPANDED } from "./equivalent-mutants-expanded.ts";
import { EQUIVALENT_MUTANTS_INDIVIDUAL_RETURN } from "./equivalent-mutants-individual-return.ts";

export type { EquivalenceCategory, EquivalenceEntry };

const T = "src/tax/core/tapers.ts";
const P = "src/tax/core/printed-tariff.ts";
const Q = "src/tax/form-8995a.ts";
const S = "src/tax/qbi-shared-deductions.ts";
const SS = "src/tax/core/social-security.ts";
const B = "src/tax/brackets.ts";
const SE = "src/tax/core/self-employment.ts";
const E = "src/tax/core/eic.ts";
const F = "src/tax/core/form-8863.ts";
const H = "src/tax/core/form-8889.ts";
const R = "src/tax/form-8582.ts";
const F6781 = "src/tax/form-6781.ts";
const S1244 = "src/tax/section-1244.ts";
const P1 = "src/tax/form-5329-part1.ts";
const P9 = "src/tax/form-5329-part9.ts";
const F5329 = "src/tax/form-5329.ts";
const F8615W = "src/tax/form-8615-worksheet.ts";
const OBBB = "src/tax/obbb-deductions.ts";
const SCHA = "src/tax/schedule-a.ts";
const K1SE = "src/tax/k1-self-employment.ts";
const F2555 = "src/tax/form-2555.ts";
const ADDM = "src/tax/additional-medicare.ts";
const NIIT = "src/tax/federal-other-taxes.ts";
const INDC = "src/tax/individual-credits.ts";
const F8962 = "src/tax/core/form-8962.ts";
const CAPA = "src/tax/core/capital-adjustments.ts";
const SCHD = "src/tax/schedule-d.ts";
const MNY = "src/tax/core/money.ts";
const F2441 = "src/tax/core/form-2441.ts";
const F4952 = "src/tax/form-4952.ts";
const F8396 = "src/tax/form-8396.ts";
const SCHR = "src/tax/schedule-r.ts";
const F8949A = "src/tax/form-8949-allocation.ts";
const ADDM_ZERO_RATE = "applyRate(1, 0.009) and applyRate(0, 0.009) are both 0 in cents and whole-dollar modes";
const ABLE_CAP_UNUSED = "capCents is never read when eligibleCents and excessCents are both 0";
const BIGINT_ZERO_NEG = "for bigint num == 0n, -0n === 0n and safeCentsFromBigInt(0n, true) === 0 === safeCentsFromBigInt(0n, false)";
const F8962_CONTRIB = "const annual = bps !== null && positive > 0 ? math.applyRationalRate(positive, BigInt(bps), 10_000n) : 0;";
const F8962_ALT_M = "if (alt && taxpayerAlt && spouseAlt) {";
const F4952_LTCG = "investmentNetLongTermCents > 0 && investmentCombinedCents > 0 ? Math.min(investmentNetLongTermCents, investmentCombinedCents) : 0;";
const F8396_RAW = "mortgageInterestPaidCents > 0 && certificateCreditRatePercent > 0 ? applyRationalRate(mortgageInterestPaidCents, num, den * 100n) : 0;";
const F2441_RATE_GUARD = "if (agiCents > s.at && rate > s.floor) {";
const F2555_TEST =
  'const meetsTest = p.qualifyingTest === "bona_fide_residence" || (p.physicalPresenceFullDays ?? 0) >= PHYSICAL_PRESENCE_DAYS;';
const K1_HALF_SHARE =
  "const [, k1Share = 0] = proRataShares(deductibleHalfSeTaxCents, [Math.max(0, otherSeBaseCents), Math.max(0, k1SeBaseCents)]);";

const LINEAR_GUARD = "if (incomeCents <= startCents || span === 0n || rateNum === 0n) {";
const STEPPED_GUARD = "if (incomeCents <= startCents || span === 0n || dropPerStepCents === 0) {";
const TENTATIVE = "const tentative = netQbiCents > 0 ? applyRationalRate(netQbiCents, 1n, 5n) : 0;";
const IN_PHASE = "const inPhaseIn = excessCents > 0 && excessCents < phaseoutRangeCents;";
const NET_QBI = "netNonPositive || weight <= 0 ? 0 : sumSafeCents([weight, -(poolAllocated[index] ?? 0)]),";
const INCOME_LIMIT = "const qbiIncomeLimitCents = applyRationalRate(Math.max(0, taxableIncomeBeforeQbiCents - q.netCapitalGainCents), 1n, 5n);";
const SINGLE_TENTATIVE = "const tentativeBusinessQbiComponentCents = netBusinessQbiCents > 0 ? applyRationalRate(netBusinessQbiCents, 1n, 5n) : 0;";
const SINGLE_PHASE = "const qbiInPhaseIn = qbiExcessOverThresholdCents > 0 && qbiExcessOverThresholdCents < qbiPhaseoutRangeCents;";
const CARRY = "const qbiLossCarryforwardOutCents = sumSafeCents([netBusinessQbiCents < 0 ? -netBusinessQbiCents : 0, strandedPriorSstbCents]);";
const SORT =
  "(a, b) => (a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1) || compareTieKeys(a.key, b.key) || a.index - b.index,";

const ZERO_PCT_FALLTHROUGH = "excess 0 yields the rational (range - 0) / range, which applyRationalRate treats exactly like 1/1";
const FULL_RANGE = "excess == range yields (range - range) / range = 0, identical to the 0/1 branch";
const ZERO_OVER_TWO = "0/2 and 0/1 both scale every amount to 0";
const PHASE_EDGE = "at excess 0 the final `excess <= 0 ? tentative` short-circuits; at excess == range phasedIn = greaterLimit = limited";
const PHASE_TIE = "tentative == greaterLimit makes phasedIn = tentative - 0 = limited";
const ONE_FIFTH = "applyRationalRate(1, 1, 5) and applyRationalRate(0, 1, 5) are both 0 in cents and whole-dollar modes";
const EIC_TABLE_SCAN =
  "exhaustive scan of every shipped EIC year/tier parameter row (2022-2026, four tiers, every $50 band) finds no band where the mutated and original conditions disagree";
const HSA_TAXABLE_EXCESS_EMPLOYER =
  "employer withdrawals only start after direct contributions are exhausted and total at most max(0, employer - limit), so min(max(0, employer - limit), excessEmployer + withdrawn) always equals max(0, employer - limit)";
const HSA_SPOUSE_NON_JOINT =
  "the false branch applies only when joint is false, and every reader of this value (hasSpouseHsa, hasSpousePart3, the spouse account) is guarded by joint";
const PASSIVE_ZERO_WEIGHT =
  "passiveNet == 0 gives weight -0 or 0, which sumSafeCents and allocateProportionally normalize, so every share and JSON output is unchanged";
const NEG_ZERO = "netBusinessQbiCents == 0 only swaps 0 for -0, which sumSafeCents and JSON both normalize to 0";
const SAME_LEN_FALLBACK =
  "unreachable: parallel array has the same length as the mapped array with defined numeric elements, so the ?? fallback for noUncheckedIndexedAccess never executes";
const REMAINING_LOSS = "p.passiveNet < 0 ? sumSafeCents([-p.passiveNet, -(specialAlloc[idx] ?? 0)]) : 0,";

const PRE_NOL = "src/tax/pre-nol-deductions.ts|evaluateNolForAdjustedIncome";
const EMPTY_NOL = "if (!nolInput || (math.line(nolInput.pre2018CarryforwardCents) <= 0 && math.line(nolInput.post2017CarryforwardCents) <= 0)) {";
const ZERO_NOL_REASON = "With both rounded balances zero, calculateNolCarryforward returns undefined and the fallback still emits zero income and no warnings.";

export const EQUIVALENT_MUTANT_ENTRIES: Readonly<Record<string, EquivalenceEntry>> = {
  [`${T}|roundNonNegativeRationalBigInt|if (num <= 0n) return 0n;|<=-><#1`]: mathEntry("num == 0 rounds to 0 in halfUp, floor, ceil and wholeDollar"),
  [`${T}|roundNonNegativeRationalBigInt|if (num <= 0n) return 0n;|0n->1n#2`]:
    mathEntry("unreachable: every caller passes num > 0 (positive excess, rate and span are guaranteed by the early returns)"),
  [`${T}|linearPhaseoutCents|${LINEAR_GUARD}|<=-><#1`]: mathEntry("income == start gives excess 0, reduction 0 and maxCents, same as the early return"),
  [`${T}|linearPhaseoutCents|${LINEAR_GUARD}|||->&&#1`]: mathEntry("income <= start falls through to num <= 0, reduction 0 < span, so maxCents again"),
  [`${T}|linearPhaseoutCents|${LINEAR_GUARD}|||->&&#2`]: mathEntry("span 0 falls through to reduction >= 0 = span and returns floor == max; rate 0 gives reduction 0"),
  [`${T}|linearPhaseoutCents|if (reduction >= span) {|>=->>#1`]: mathEntry("reduction == span returns max - span == floor either way"),
  [`${T}|steppedPhaseoutCents|${STEPPED_GUARD}|<=-><#1`]: mathEntry("income == start gives excess 0 and ceil((0 + step - 1) / step) = 0 steps"),
  [`${T}|steppedPhaseoutCents|${STEPPED_GUARD}|||->&&#2`]: mathEntry("span 0 returns floor == max; drop 0 gives reduction 0 and maxCents"),
  [`${T}|steppedPhaseoutCents|if (reduction >= span) {|>=->>#1`]: mathEntry("reduction == span returns max - span == floor either way"),
  [`${T}|ratioPhaseoutCents|if (reduction >= span) {|>=->>#1`]: mathEntry("reduction == span returns max - span == floor either way"),
  [`${T}|ratioPhaseoutCents|if (remaining >= span) {|>=->>#1`]: mathEntry("remaining == span returns floor + span == max either way"),
  [`${P}|evaluateProgressiveTaxCents|if (incomeCents <= 0) return 0;|<=-><#1`]: mathEntry("income 0 accumulates zero bracket tax"),
  [`${P}|evaluateProgressiveTaxCents|if (incomeCents <= 0) return 0;|0->1#2`]:
    mathEntry("the <= 0 branch only feeds validateCeilingMonotonicity, where both compared taxes shift together; computePrintedTariffTaxCents returns 0 before calling it"),
  [`${P}|computePrintedTariffTaxCents|if (taxableIncomeCents <= 0) return 0;|<=-><#1`]: mathEntry("taxTableBandMidpointCents(0) is 0, so the next guard returns 0"),
  [`${Q}|sstbApplicablePercent|return !isSstb || excessCents <= 0|<=-><#1`]: mathEntry(ZERO_PCT_FALLTHROUGH),
  [`${Q}|sstbApplicablePercent|: excessCents >= phaseoutRangeCents|>=->>#1`]: mathEntry(FULL_RANGE),
  [`${Q}|sstbApplicablePercent|? { num: 0n, den: 1n }|1n->2n#1`]: mathEntry(ZERO_OVER_TWO),
  [`${Q}|tradeComponentCents|${TENTATIVE}|>->>=#1`]: mathEntry("only called for groups with net QBI > 0 (calculateMultiTradeQbi skips net <= 0)"),
  [`${Q}|tradeComponentCents|${TENTATIVE}|0->1#1`]: mathEntry(ONE_FIFTH),
  [`${Q}|tradeComponentCents|${TENTATIVE}|0->1#2`]: mathEntry("unreachable: only called for groups with net QBI > 0"),
  [`${Q}|tradeComponentCents|${IN_PHASE}|>->>=#1`]: mathEntry(PHASE_EDGE),
  [`${Q}|tradeComponentCents|${IN_PHASE}|<-><=#1`]: mathEntry(PHASE_EDGE),
  [`${Q}|tradeComponentCents|inPhaseIn && tentative > greaterLimit|>->>=#1`]: mathEntry(PHASE_TIE),
  [`${Q}|calculateMultiTradeQbi|const sharedSeDeductionCents = sharedSeShares[index] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|isSstb: members.length === 1 && (scaled[members[0] ?? 0]?.trade.isSstb ?? false),|0->1#2`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|combinedQbiCents: sumSafeCents(members.map((index) => scaled[index]?.scaledQbiCents ?? 0)),|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|combinedWagesCents: sumSafeCents(members.map((index) => scaled[index]?.scaledWagesCents ?? 0)),|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|combinedUbiaCents: sumSafeCents(members.map((index) => scaled[index]?.scaledUbiaCents ?? 0)),|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|memberNegCents: sumSafeCents(members.map((index) => Math.max(0, -(scaled[index]?.scaledQbiCents ?? 0)))),|0->1#2`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const adjustedWeights = units.map((_unit, index) => sumSafeCents([positiveWeights[index] ?? 0, -(sstbApplied[index] ?? 0)]));|0->1#2`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const netNonPositive = lossPoolCents > 0 && adjustedPositiveCents <= lossPoolCents;|>->>=#1`]:
    mathEntry("when lossPoolCents == 0 and adjustedPositiveCents <= 0, every positive weight is 0 so poolAllocated is all zeros and netQbi is 0 either way"),
  [`${Q}|calculateMultiTradeQbi|const netNonPositive = lossPoolCents > 0 && adjustedPositiveCents <= lossPoolCents;|<=-><#1`]:
    mathEntry("when adjustedPositiveCents == lossPoolCents > 0, poolAllocated allocates each unit its exact adjusted weight, so netQbi is 0 either way"),
  [`${Q}|calculateMultiTradeQbi|${NET_QBI}|||->&&#1`]: mathEntry("netNonPositive allocates each unit its whole weight (net 0); zero weights receive zero pool share"),
  [`${Q}|calculateMultiTradeQbi|${NET_QBI}|<=-><#1`]: mathEntry("weight 0 receives zero pool share, so 0 - 0 = 0"),
  [`${Q}|calculateMultiTradeQbi|${NET_QBI}|0->1#3`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const unitAllocatedLosses = units.map((_unit, index) => sumSafeCents([sstbApplied[index] ?? 0, poolAllocated[index] ?? 0]));|0->1#2`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const allocatedLosses = scaled.map(() => 0);|0->1#1`]:
    mathEntry("every trade belongs to exactly one unit and both branches of units.forEach overwrite allocatedLosses[index]"),
  [`${Q}|calculateMultiTradeQbi|const groupNetQbiCents = unitNetQbi[unitIndex] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|allocatedLosses[index] = Math.max(0, scaled[index]?.scaledQbiCents ?? 0);|0->1#2`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const memberPosWeights = unit.members.map((index) => Math.max(0, scaled[index]?.scaledQbiCents ?? 0));|0->1#2`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const groupTotalLossCents = sumSafeCents([unit.memberNegCents, unitAllocatedLosses[unitIndex] ?? 0]);|0->1#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|const memberLoss = lossShares[position] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|netQbi[index] = sumSafeCents([memberPosWeights[position] ?? 0, -memberLoss]);|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|unit.members.map((index) => netQbi[index] ?? 0),|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|components[index] = shares[position] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|allocatedLossCents: allocatedLosses[idx] ?? 0,|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|netQbiCents: netQbi[idx] ?? 0,|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|componentCents: components[idx] ?? 0,|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${Q}|calculateMultiTradeQbi|if (componentCents <= 0) return;|<=-><#1`]: mathEntry("allocating a zero component gives every member 0"),
  [`${Q}|calculateMultiTradeQbi|${INCOME_LIMIT}|0->1#1`]: mathEntry(ONE_FIFTH),
  [`${Q}|calculateQbiDeduction|!input.qbiIsSstb || qbiExcessOverThresholdCents <= 0|<=-><#1`]: mathEntry(ZERO_PCT_FALLTHROUGH),
  [`${Q}|calculateQbiDeduction|: qbiExcessOverThresholdCents >= qbiPhaseoutRangeCents|>=->>#1`]: mathEntry(FULL_RANGE),
  [`${Q}|calculateQbiDeduction|? { num: 0n, den: 1n }|1n->2n#1`]: mathEntry(ZERO_OVER_TWO),
  [`${Q}|calculateQbiDeduction|${SINGLE_TENTATIVE}|>->>=#1`]: mathEntry("net 0 scales to 0 either way"),
  [`${Q}|calculateQbiDeduction|${SINGLE_TENTATIVE}|0->1#1`]: mathEntry(ONE_FIFTH),
  [`${Q}|calculateQbiDeduction|${SINGLE_PHASE}|>->>=#1`]: mathEntry(PHASE_EDGE),
  [`${Q}|calculateQbiDeduction|${SINGLE_PHASE}|<-><=#1`]: mathEntry(PHASE_EDGE),
  [`${Q}|calculateQbiDeduction|qbiInPhaseIn && tentativeBusinessQbiComponentCents > qbiGreaterLimitCents|>->>=#1`]: mathEntry(PHASE_TIE),
  [`${Q}|calculateQbiDeduction|${CARRY}|<-><=#1`]: mathEntry(NEG_ZERO),
  [`${Q}|calculateQbiDeduction|${CARRY}|0->1#1`]: mathEntry(NEG_ZERO),
  [`${Q}|calculateQbiDeduction|${INCOME_LIMIT}|0->1#1`]: mathEntry(ONE_FIFTH),
  [`${Q}|calculateQbiDeduction|const rawUbiaCents = input.qbiUbiaCents > 0 ? line(input.qbiUbiaCents) : line(q.extractedUbiaCents ?? 0);|0->1#2`]:
    mathEntry("rawUbiaCents is only multiplied by 2.5% (1/40), and applyRationalRate(1, 1, 40) rounds to 0 in both cents and whole-dollar modes"),
  [`${S}|allocateCentsByBigIntWeights|.map((weight, index) => ({ index, weight, remainder: (quotas[index] ?? 0n) % totalWeight, key: tieKeys[index] ?? "" }))|0n->1n#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${S}|allocateCentsByBigIntWeights|.filter(({ weight }) => weight > 0)|>->>=#1`]:
    mathEntry("zero weights have remainder 0; at least `leftover` positive remainders exist and sort first"),
  [`${S}|allocateCentsByBigIntWeights|${SORT}|>->>=#1`]: mathEntry("equal remainders are handled by the preceding === branch"),
  [`${S}|allocateCentsByBigIntWeights|${SORT}|1->2#1`]: sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S}|allocateCentsByBigIntWeights|${SORT}|1->2#2`]: sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S}|allocateCentsByBigIntWeights|${SORT}|-->+#1`]:
    sortQuirk("order is initialized in ascending index order and ES2019 Array.prototype.sort is stable, so a positive tie-breaker preserves ascending index order identically"),
  [`${S}|allocateCentsByBigIntWeights|for (const { index } of order.slice(0, leftover)) units[index] = (units[index] ?? 0n) + 1n;|0n->1n#1`]:
    mathEntry(SAME_LEN_FALLBACK),
  [`${S}|allocatePool|const weights = positive.some((weight) => weight > 0) ? positive : eligible.map((isEligible) => (isEligible ? 1 : 0));|1->2#1`]:
    mathEntry("an equal split with weight 2 per eligible trade is the same Hamilton allocation as weight 1"),
  [`${SS}|calculateSocialSecurityBenefits|if (provisionalIncomeCents <= baseCents) {|<=-><#1`]:
    mathEntry("at provisional == base, tier1 = min(halfGross, round(0.5 * 0)) = 0, identical to the early return"),
  [`${SS}|calculateSocialSecurityBenefits|if (adjustedBaseCents === 0) {|0->1#1`]:
    mathEntry("every shipped status sets adjustedBaseCents to either 0 (MFS lived together) or >= $34,000, never 1 cent"),
  [`${SS}|calculateSocialSecurityBenefits|if (provisionalIncomeCents <= adjustedBaseCents) {|<=-><#1`]:
    mathEntry("at provisional == adjusted base the tier-2 path gives min(max, min(tier1, cap) + 0) and tier1 = min(half, cap) <= half <= 85% of gross, so it equals tier1"),
  [`${B}|calculateQdcgTax|if (totalPreferentialIncomeCents <= 0) {|<=-><#1`]:
    mathEntry("preferential income 0 forces taxable >= 0, so the ordinary part equals regular tax, the zero-width preferential slice taxes 0, and the fallthrough returns the same triple"),
  [`${B}|calculateScheduleDTaxWorksheet|if (unrecapturedSection1250GainCents <= 0 && rate28GainCents <= 0) {|<=-><#1`]:
    mathEntry("when both s1250 and rate28 are 0, s1250Cents = rate28Cents = 0 and the worksheet reduces identically to calculateQdcgTax"),
  [`${B}|calculateScheduleDTaxWorksheet|if (unrecapturedSection1250GainCents <= 0 && rate28GainCents <= 0) {|<=-><#2`]:
    mathEntry("when both s1250 and rate28 are 0, s1250Cents = rate28Cents = 0 and the worksheet reduces identically to calculateQdcgTax"),
  [`${B}|calculateScheduleDTaxWorksheet|const totalNetCapGainCents = Math.min(taxableIncomeCents, netCapitalGainCents);|Math.min(->Math.max(#1`]:
    mathEntry("when taxable <= 0 all slices are <= 0 giving {0,0,0}; when ncg <= 0 and taxable > 0 ordinaryRateBase >= taxable so worksheetTax >= regularTax and the regular-tax clamp returns the identical triple"),
  [`${B}|calculateScheduleDTaxWorksheet|if (totalNetCapGainCents <= 0) {|<=-><#1`]:
    mathEntry("net capital gain 0 forces s1250, rate28, and ltcg slices to 0 and ordinaryRateBase to taxableIncomeCents, so the fallthrough returns the identical regular-tax triple"),
  [`${B}|calculateScheduleDTaxWorksheet|const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;|0->1#1`]:
    yearCoincidence("every shipped federal ordinary bracket table has 7 brackets, so ordinaryBrackets[3] is always defined"),
  [`${SE}|calculateOwnerSelfEmploymentTax|const remainingOasdiCapCents = Math.max(0, params.federal.oasdiWageBaseCents - ownerSsWagesCents);|0->1#1`]:
    mathEntry("a 1-cent OASDI base taxes 0.124 cents, which rounds to 0 in cents and whole-dollar modes"),
  [`${SE}|calculateOwnerSelfEmploymentTax|const rawSeNetEarningsCents = profitCents > 0 ? applyRationalRate(profitCents, 9235n, 10000n) : 0;|>->>=#1`]:
    mathEntry("profitCents == 0 yields applyRationalRate(0, 9235, 10000) == 0"),
  [`${SE}|calculateOwnerSelfEmploymentTax|const rawSeNetEarningsCents = profitCents > 0 ? applyRationalRate(profitCents, 9235n, 10000n) : 0;|0->1#1`]:
    mathEntry("profitCents == 1 yields 1 cent of SE net earnings, well below the $400 statutory SE tax threshold"),
  [`${SE}|calculateOwnerSelfEmploymentTax|const rawSeNetEarningsCents = profitCents > 0 ? applyRationalRate(profitCents, 9235n, 10000n) : 0;|0->1#2`]:
    mathEntry("returning 1 cent instead of 0 for non-positive profit is well below the $400 statutory SE tax threshold"),
  [`${E}|bandLowerCents|return Math.floor(Math.floor(cents / 100) / 50) * 5_000;|Math.floor(->Math.ceil(#2`]:
    mathEntry("calculateTableEic only calls bandLowerCents on whole-dollar rounded amounts (multiples of 100 cents), so cents / 100 is always an exact integer"),
  [`${E}|calculateTableEic|if (roundedEarned <= 0 || roundedEarned >= completedPhaseoutCents || roundedAgi >= completedPhaseoutCents) {|0->1#1`]:
    mathEntry("roundedEarned is a whole-dollar multiple of 100 cents, so <= 1 is identical to <= 0"),
  [`${E}|calculateTableEic|const effectiveMidpoint = Math.min(lower + 2_500, (lower + completedPhaseoutCents) / 2);|2_500->2501#1`]:
    yearCoincidence("the shifted midpoint never crosses a whole-dollar rounding boundary: exhaustive scan of every shipped parameter row and $50 band"),
  [`${E}|calculateTableEic|const roundedAgi = Math.max(0, math.line(agiCents));|0->1#1`]:
    mathEntry("AGI 1 and AGI 0 both sit in band 0 below every phaseout start, so phaseoutScaled is 0 and earned (>= $1 here) dominates the max base"),
  [`${E}|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|>=->>#1`]:
    yearCoincidence(`at earned == earnedIncomeAmount the second operand already holds: ${EIC_TABLE_SCAN}`),
  [`${E}|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|4_900->4901#1`]: yearCoincidence(EIC_TABLE_SCAN),
  [`${E}|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|>=->>#2`]: yearCoincidence(EIC_TABLE_SCAN),
  [`${E}|calculateTableEic|: BigInt(eiLower + 2_500) * creditBps;|2_500->2501#1`]:
    yearCoincidence("the shifted midpoint never crosses a whole-dollar rounding boundary: exhaustive scan of every shipped parameter row and $50 band"),
  [`${E}|calculateTableEic|const netScaled = fromEarned < fromAgi ? fromEarned : fromAgi;|<-><=#1`]: mathEntry("on a tie both operands are the same value"),
  [`${E}|calculateTableEic|creditCents: netScaled <= 0n ? 0 : math.roundRational(netScaled, 10_000n),|<=-><#1`]: mathEntry("roundRational(0, 10000) is 0"),
  [`${E}|calculateTableEic|creditCents: netScaled <= 0n ? 0 : math.roundRational(netScaled, 10_000n),|0n->1n#1`]:
    mathEntry("roundRational(1, 10000) is 0 in whole-dollar mode"),
  [`${E}|calculateTableEic|creditCents: netScaled <= 0n ? 0 : math.roundRational(netScaled, 10_000n),|0->1#1`]:
    yearCoincidence("unreachable: net <= 0 never occurs below the completed phaseout (exhaustive scan of every shipped parameter row, both joint and other, every $50 band)"),
  [`${E}|calculateEarnedIncomeCredit|phaseoutBaseCents > phaseoutStartCents|>->>=#1`]: mathEntry("base == start gives applyRate(0) = 0, the same as the else branch"),
  [`${F}|tentativeAotcForStudent|const secondTier = Math.min(AOTC_SECOND_TIER_CENTS, Math.max(0, expenses - AOTC_FIRST_TIER_CENTS));|0->1#1`]:
    mathEntry("1 cent of second-tier AOTC expenses is multiplied by 25% (1/4), which rounds to 0 in both cents and whole-dollar modes"),
  [`${F}|phaseOut|if (!row.eligible || tentativeCents <= 0) return 0;|<=-><#1`]:
    mathEntry("tentative 0 reaches ratioPhaseoutCents with maxCents 0 (span 0), which returns maxCents = 0"),
  [`${H}|calculateAccount|let employerExcessWithdrawnCents = 0;|0->1#1`]: mathEntry(HSA_TAXABLE_EXCESS_EMPLOYER),
  [`${H}|calculateAccount|const taxableExcessEmployerCents = Math.min(|Math.min(->Math.max(#1`]: mathEntry(HSA_TAXABLE_EXCESS_EMPLOYER),
  [`${H}|calculateAccount|Math.max(0, employerBox12WCents - annualLimitCents),|0->1#1`]: mathEntry(HSA_TAXABLE_EXCESS_EMPLOYER),
  [`${H}|calculateAccount|Math.max(0, employerBox12WCents - annualLimitCents),|-->+#1`]: mathEntry(HSA_TAXABLE_EXCESS_EMPLOYER),
  [`${H}|calculateHsaDeduction|const spouseDirect = joint ? line(hsa?.spouseDirectContributionsCents ?? 0) : 0;|0->1#2`]: mathEntry(HSA_SPOUSE_NON_JOINT),
  [`${H}|calculateHsaDeduction|const spousePriorExcess = joint ? line(hsa?.spousePriorYearExcessHsaCents ?? 0) : 0;|0->1#2`]: mathEntry(HSA_SPOUSE_NON_JOINT),
  [`${H}|calculateHsaDeduction|lastMonthRuleFailureCents: joint ? line(hsa?.spouseLastMonthRuleFailureCents ?? 0) : 0,|0->1#2`]: mathEntry(HSA_SPOUSE_NON_JOINT),
  [`${H}|calculateHsaDeduction|qhfdFailureCents: joint ? line(hsa?.spouseQhfdFailureCents ?? 0) : 0,|0->1#2`]: mathEntry(HSA_SPOUSE_NON_JOINT),
  [`${H}|calculateHsaDeduction|if (primaryMonths === 0 || spouseMonths === 0) {|||->&&#1`]:
    mathEntry("when one spouse has 0 months, the else branch computes overlapLimit = 0 and gives the other spouse its full prorated family limit identically"),
  [`${H}|calculateHsaDeduction|if (primaryMonths >= spouseMonths) {|>=->>#1`]:
    mathEntry("equal months make combinedLimit equal overlapLimit, so both branches yield primary = primaryOverlap and spouse = overlapLimit - primaryOverlap"),
  [`${R}|limitPassiveActivities|const edpaLossRelease = !treatedAsNonPassive && disposedInFull && net < 0;|<-><=#1`]:
    mathEntry("when net == 0 (cur == prior >= 0), passiveCur and passivePrior cancel to passiveNet = 0 with allowed = prior and disallowed = 0 either way"),
  [`${R}|limitPassiveActivities|const edpaLossRelease = !treatedAsNonPassive && disposedInFull && net < 0;|0->1#1`]:
    mathEntry("for integer net, net < 1 is identical to net <= 0, and net == 0 yields passiveNet = 0, allowed = prior, disallowed = 0 either way"),
  [`${R}|limitPassiveActivities|const reProPriorUsed = treatedAsNonPassive ? Math.min(prior, Math.max(0, cur)) : 0;|0->1#2`]:
    mathEntry("the false branch only applies when treatedAsNonPassive is false, and reProPriorUsed is only read inside a treatedAsNonPassive guard"),
  [`${R}|limitPassiveActivities|const nonPassiveNet = treatedAsNonPassive ? sumSafeCents([cur, -reProPriorUsed]) : 0;|0->1#1`]:
    mathEntry("the false branch only applies when treatedAsNonPassive is false, and nonPassiveNet is only read inside reProNonPassive / shortTermNonPassive / selfRentalRecharacterized guards"),
  [`${R}|limitPassiveActivities|if (line4NetCents < 0) {|<-><=#1`]:
    mathEntry("when line4NetCents == 0, netPassiveLossCents = 0 yields specialAllowanceCents = 0 and all-zero disallowedByIndex, identical to skipping the branch"),
  [`${R}|limitPassiveActivities|if (line4NetCents < 0) {|0->1#1`]:
    mathEntry("for integer line4NetCents, < 1 is identical to <= 0, and line4NetCents == 0 produces identical zero allowance and disallowance"),
  [`${R}|limitPassiveRentalLoss|if (netPassiveCents >= 0) {|>=->>#1`]:
    mathEntry("when netPassiveCents == 0, the fallthrough has netPassiveLossCents = 0 and produces identical ordinary income, allowed = priorSuspendedCents, and disallowed = 0"),
  [`${R}|limitPassiveRentalLoss|if (netPassiveCents >= 0) {|0->1#1`]:
    mathEntry("for integer netPassiveCents, >= 1 is identical to > 0, and netPassiveCents == 0 produces identical outputs in the fallthrough"),
  [`${R}|limitPassiveActivities|const activeLossWeights = prepared.map((p) => (p.passiveActiveRental && p.passiveNet < 0 ? -p.passiveNet : 0));|<-><=#1`]:
    mathEntry(PASSIVE_ZERO_WEIGHT),
  [`${R}|limitPassiveActivities|const activeLossWeights = prepared.map((p) => (p.passiveActiveRental && p.passiveNet < 0 ? -p.passiveNet : 0));|0->1#1`]:
    mathEntry(PASSIVE_ZERO_WEIGHT),
  [`${R}|limitPassiveActivities|${REMAINING_LOSS}|<-><=#1`]: mathEntry(PASSIVE_ZERO_WEIGHT),
  [`${R}|limitPassiveActivities|${REMAINING_LOSS}|0->1#1`]: mathEntry(PASSIVE_ZERO_WEIGHT),
  [`${R}|limitPassiveActivities|${REMAINING_LOSS}|0->1#2`]: mathEntry(SAME_LEN_FALLBACK),
  [`${R}|limitPassiveActivities|const disallowedCarryforwardOutCents = disallowedByIndex[idx] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F6781}|calculateForm6781|lossCents: directNetCents < 0 ? -directNetCents : 0,|<-><=#1`]:
    mathEntry("directNetCents == 0 only swaps 0 for -0, which sumSafeCents and JSON normalize to 0"),
  [`${F6781}|calculateForm6781|lossCents: directNetCents < 0 ? -directNetCents : 0,|0->1#1`]:
    mathEntry("directNetCents == 0 only swaps 0 for -0, which sumSafeCents and JSON normalize to 0"),
  [`${F6781}|calculateForm6781|const sign = line7NetGainLossCents < 0 ? -1 : 1;|<-><=#1`]:
    mathEntry("when line7NetGainLossCents == 0 both magnitudes are 0, so sign is never multiplied by a nonzero value"),
  [`${F6781}|calculateForm6781|const sign = line7NetGainLossCents < 0 ? -1 : 1;|0->1#1`]:
    mathEntry("when line7NetGainLossCents == 0 both magnitudes are 0, so sign is never multiplied by a nonzero value"),
  [`${S1244}|calculateSection1244|(a.term === b.term ? 0 : a.term === "long" ? -1 : 1) |||1->2#1`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S1244}|calculateSection1244|(a.term === b.term ? 0 : a.term === "long" ? -1 : 1) |||1->2#2`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S1244}|calculateSection1244|(a.description < b.description ? -1 : a.description > b.description ? 1 : 0) |||1->2#1`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S1244}|calculateSection1244|(a.description < b.description ? -1 : a.description > b.description ? 1 : 0) |||1->2#2`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${S1244}|calculateSection1244|a.proceedsCents - b.proceedsCents,|-->+#1`]:
    mathEntry("when totalLossCents and costBasisCents are already tied, proceedsCents is equal unless both have 0 loss (where both receive 0 ordinary loss)"),
  [`${S1244}|calculateSection1244|const ordinaryLossCents = ordinaryByIndex.get(item.index) ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${S1244}|calculateSection1244|form4797OrdinaryLossCents: ordinaryLossAllowedCents === 0 ? 0 : -ordinaryLossAllowedCents,|0->1#2`]:
    mathEntry("unreachable: totalQualifiedLossCents > 0 and statutoryOrdinaryCapCents > 0 guarantee ordinaryLossAllowedCents > 0"),
  [`${F5329}|calculateForm5329|totalPartThreeTaxCents: 0,|0->1#1`]:
    mathEntry("placeholder overwritten by applyForm5329IraExcessParts, which recomputes totalPartThreeTaxCents from the Part III line 17 amounts before any consumer reads it"),
  [`${F5329}|calculateForm5329|totalPartFourTaxCents: 0,|0->1#1`]:
    mathEntry("placeholder overwritten by applyForm5329IraExcessParts, which recomputes totalPartFourTaxCents from the Part IV line 25 amounts before any consumer reads it"),
  [`${P9}|evaluateOwnerPartNine|const hasActivity = rawShortfall > 0 || line55AdditionalTaxCents > 0;|0->1#2`]:
    mathEntry("line55AdditionalTaxCents > 0 implies taxableShortfall > 0 implies rawShortfall > 0, so the first disjunct is already true"),
  [`${P1}|evaluateOwnerPartOne|for (let index = 0; index < ownerForms.length; index += 1) {|<-><=#1`]:
    mathEntry("at index === ownerForms.length, ownerForms[index] is undefined and the immediate if (!form) continue guard skips it"),
  [`${P1}|evaluateOwnerPartOne|(a, b) => Number(b.isSimple) - Number(a.isSimple) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || b.eligible - a.eligible,|1->2#1`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${P1}|evaluateOwnerPartOne|(a, b) => Number(b.isSimple) - Number(a.isSimple) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || b.eligible - a.eligible,|1->2#2`]:
    sortQuirk("Array.prototype.sort only reads the comparator sign"),
  [`${P1}|evaluateOwnerPartOne|for (let formIndex = 0; formIndex < ownerForms.length; formIndex += 1) {|<-><=#1`]:
    mathEntry("at formIndex === ownerForms.length, ownerForms[formIndex] is undefined and the immediate if (!form) continue guard skips it"),
  [`${P1}|evaluateOwnerPartOne|const ok = recipientAge === undefined || recipientAge >= 50 || (form.publicSafetyYearsOfService ?? 0) >= 25;|0->1#1`]:
    mathEntry("both 0 >= 25 and 1 >= 25 evaluate to false"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#1`]:
    mathEntry("unreachable: every eligible code 09 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#2`]:
    mathEntry("unreachable: every eligible code 19 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|excluded = preallocatedExclusion.get(formIndex) ?? 0;|0->1#3`]:
    mathEntry("unreachable: every eligible code 22 form was populated into preallocatedExclusion by allocateDeterministic"),
  [`${P1}|evaluateOwnerPartOne|if (yearParams.domesticAbuseCapCents > 0) {|>->>=#1`]:
    mathEntry("when domesticAbuseCapCents == 0, allocateDeterministic with cap 0 allocates 0 to every eligible form"),
  [`${P1}|evaluateOwnerPartOne|if (yearParams.domesticAbuseCapCents > 0) {|0->1#1`]:
    yearCoincidence("every shipped year parameter (2022-2026) sets domesticAbuseCapCents to either 0 or >= $10,000, never 1 cent"),
  [`${P1}|evaluateOwnerPartOne|if (yearParams.domesticAbuseCapCents <= 0) {|0->1#1`]:
    yearCoincidence("every shipped year parameter (2022-2026) sets domesticAbuseCapCents to either 0 or >= $10,000, never 1 cent"),
  [`${P1}|evaluateOwnerPartOne|if (yearParams.emergencyPersonalExpenseCapCents <= 0) {|0->1#1`]:
    yearCoincidence("every shipped year parameter (2022-2026) sets emergencyPersonalExpenseCapCents to either 0 or $1,000, never 1 cent"),
  [`${P1}|evaluateOwnerPartOne|if (yearParams.longTermCareAnnualCapCents <= 0) {|0->1#1`]:
    yearCoincidence("every shipped year parameter (2022-2026) sets longTermCareAnnualCapCents to either 0 or >= $2,500, never 1 cent"),
  [`${P1}|evaluateOwnerPartOne|!hasUncodedException && usedCodes.size === 1 ? [...usedCodes][0] : !hasUncodedException && usedCodes.size > 1 ? "99" : undefined;|>->>=#1`]:
    mathEntry("usedCodes.size === 1 is already handled by the preceding ternary branch"),
  [`${P1}|evaluateOwnerPartOne|hasActivity: line1EarlyDistributionsCents > 0 || line4AdditionalTaxCents > 0,|0->1#2`]:
    mathEntry("line4AdditionalTaxCents > 0 implies line3SubjectToTaxCents > 0 implies line1EarlyDistributionsCents > 0, so the first disjunct is already true"),
  [`${F8615W}|prorateCents|if (amountCents <= 0 || numeratorCents <= 0 || denominatorCents <= 0) return 0;|<=-><#1`]:
    mathEntry("when amountCents == 0, 0 * numerator / denominator rounds to 0 either way"),
  [`${F8615W}|prorateCents|if (amountCents <= 0 || numeratorCents <= 0 || denominatorCents <= 0) return 0;|<=-><#2`]:
    mathEntry("when numeratorCents == 0, amount * 0 / denominator rounds to 0 either way"),
  [`${F8615W}|line5WorksheetPreferential|if (prefTotal <= 0 || args.line5Cents <= 0) return { qualifiedDividendsCents: 0, netCapitalGainCents: 0 };|<=-><#1`]:
    mathEntry("when prefTotal == 0, both qd and ncg are 0 so every branch returns { 0, 0 }"),
  [`${F8615W}|line5WorksheetPreferential|if (prefTotal <= 0 || args.line5Cents <= 0) return { qualifiedDividendsCents: 0, netCapitalGainCents: 0 };|<=-><#2`]:
    mathEntry("when line5Cents == 0, clampCents(..., 0, 0) returns 0 for both qualifiedDividendsCents and netCapitalGainCents"),
  [`${F8615W}|line5WorksheetPreferential|const line15 = agi > 0 ? prorate(args.worksheet3DeductionCents, prefTotal, agi) : 0;|>->>=#1`]:
    mathEntry("when agi == 0, prorate(..., ..., 0) returns 0 either way"),
  [`${OBBB}|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|<=-><#1`]:
    mathEntry("when claimedCents == 0, maxCents is 0 (span 0) so steppedPhaseoutCents returns 0 either way"),
  [`${OBBB}|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|||->&&#1`]:
    yearCoincidence("every shipped cap with !cap.ok also has cap.max == 0, and claimedCents <= 0 gives maxCents <= 0 where steppedPhaseoutCents returns 0"),
  [`${OBBB}|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|||->&&#2`]:
    yearCoincidence("every shipped cap with !cap.ok also has cap.max == 0, and maxCents <= 0 makes steppedPhaseoutCents return 0 either way"),
  [`${OBBB}|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|<=-><#2`]:
    mathEntry("when cap.max == 0, maxCents is 0 (span 0) so steppedPhaseoutCents returns 0 either way"),
  [`${OBBB}|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|0->1#2`]:
    yearCoincidence("every shipped OBBB cap.max is either 0 or >= $10,000, never 1 cent"),
  [`${OBBB}|calculateObbbDeductions|if (deductionUsed === "standard" && cfg.charityCap > 0) {|>->>=#1`]:
    mathEntry("when cfg.charityCap == 0, Math.min(..., 0, ...) returns 0 either way"),
  [`${OBBB}|calculateObbbDeductions|if (deductionUsed === "standard" && cfg.charityCap > 0) {|0->1#1`]:
    yearCoincidence("every shipped OBBB charityCap is either 0 or >= $1,000, never 1 cent"),
  [`${SCHA}|limitItemizedDeductions|const topBracketStartCents = brackets.at(-2)?.upToCents ?? 0;|0->1#1`]:
    yearCoincidence("every shipped federal ordinary bracket table has 7 brackets, so brackets.at(-2) is always defined"),
  [`${SCHA}|limitItemizedDeductions|const topBracketIncomeCents = Math.max(0, sumSafeCents([incomeBeforeItemizingCents, -topBracketStartCents]));|0->1#1`]:
    mathEntry("applyRationalRate(1, 2, 37) rounds to 0 in both cents and whole-dollar modes"),
  [`${SCHA}|calculateScheduleA|mortgageAverageBalanceCents > mortgageDebtLimitCents && rawMortgageInterestCents > 0|>->>=#1`]:
    mathEntry("when mortgageAverageBalanceCents == mortgageDebtLimitCents, the ratio is 1000/1000 = 1 so Math.min(raw, raw) equals raw"),
  [`${SCHA}|calculateScheduleA|mortgageAverageBalanceCents > mortgageDebtLimitCents && rawMortgageInterestCents > 0|>->>=#2`]:
    mathEntry("when rawMortgageInterestCents == 0, Math.min(0, applyRationalRate(0, ...)) equals 0 either way"),
  [`${SCHA}|calculateScheduleA|if (mortgageInsurancePremiumsEnteredCents > 0 && biParams.pmiEligible) {|>->>=#1`]:
    mathEntry("when mortgageInsurancePremiumsEnteredCents == 0, every PMI branch computes 0 either way"),
  [`${K1SE}|k1HalfSeShareCents|${K1_HALF_SHARE}|0->1#1`]:
    mathEntry("proRataShares returns one share per weight, so the second element always exists and the default is never used"),
  [`${K1SE}|k1HalfSeShareCents|${K1_HALF_SHARE}|0->1#2`]:
    mathEntry("a 1-cent weight for a nonpositive other base moves round(half / (k1 + 1)) cents, which is 0 because the deductible half of SE tax is below half of the K-1 SE earnings"),
  [`${K1SE}|k1HalfSeShareCents|${K1_HALF_SHARE}|0->1#3`]:
    mathEntry("a 1-cent weight for a nonpositive K-1 base takes round(half / (other + 1)) cents, which is 0 because the deductible half of SE tax is below half of the other SE base"),
  [`${F2555}|form2555PersonResult|${F2555_TEST}|0->1#1`]:
    mathEntry("the schema requires physicalPresenceFullDays for the physical presence test, so the default is never read on that branch"),
  [`${F2555}|foreignEarnedIncomeTax|if (taxable <= 0) return { ordinaryTaxCents: 0, preferentialTaxCents: 0, incomeTaxCents: 0 };|<=-><#1`]:
    mathEntry("when taxable == 0, line4.incomeTaxCents <= ordinaryIncomeTax(stack) == line5 so max(0, line4 - line5) is 0 and all returned tax fields are 0 either way"),
  [`${SCHA}|calculateScheduleA|if (agiCents <= pmiBounds.startCents) {|<=-><#1`]:
    mathEntry("when agiCents == pmiBounds.startCents, excessCents is 0, steps is 0, and allowedNum == stepReductionDenominator so applyRationalRate returns the full entered amount"),
  [`${PRE_NOL}|${EMPTY_NOL}|<=-><#1`]: mathEntry(ZERO_NOL_REASON),
  [`${PRE_NOL}|${EMPTY_NOL}|<=-><#2`]: mathEntry(ZERO_NOL_REASON),
  [`${PRE_NOL}|schedule1Line8aCents: nolEval?.result.schedule1Line8aCents ?? 0,|0->1#1`]:
    mathEntry("The early return excludes absent and zero balances. Nonnegative inputs with a positive rounded total always produce a numeric Schedule 1 line 8a."),
  [`${ADDM}|calculateAdditionalMedicare|medicareTaxWithheldCents > 0 ? Math.max(0, medicareTaxWithheldCents - applyRationalRate(medicareWagesCents, 145n, 10000n)) : 0;|>->>=#1`]:
    mathEntry("when medicareTaxWithheldCents == 0, Math.max(0, 0 - nonneg) == 0 either way"),
  [`${ADDM}|calculateAdditionalMedicare|const wageTaxCents = applyRate(Math.max(0, sumSafeCents([medicareWagesCents, -thresholdCents])), rate);|0->1#1`]: mathEntry(ADDM_ZERO_RATE),
  [`${ADDM}|calculateAdditionalMedicare|const selfEmploymentTaxCents = applyRate(Math.max(0, sumSafeCents([seNetEarningsCents, -remainingThresholdCents])), rate);|0->1#1`]: mathEntry(ADDM_ZERO_RATE),
  [`${ADDM}|calculateAdditionalMedicare|const rrtaTaxCents = applyRate(Math.max(0, sumSafeCents([rrtaCompensationCents, -thresholdCents])), rate);|0->1#1`]: mathEntry(ADDM_ZERO_RATE),
  [`${NIIT}|calculateNetInvestmentIncomeTax|? input.scheduleEProperties?.[activity.sourceIndex ?? -1]|1->2#1`]:
    mathEntry("both -1 and -2 are out-of-bounds array indices returning undefined"),
  [`${NIIT}|calculateNetInvestmentIncomeTax|(source?.selfRentalRecharacterization && activity.netScheduleECents > 0))|>->>=#1`]:
    mathEntry("when netScheduleECents == 0, excluding or including 0 leaves netInvestmentIncomeCents unchanged"),
  [`${NIIT}|calculateNetInvestmentIncomeTax|const propertyGainAdjustmentCents = cappedExcludedPropertyGainCents > 0 ? -cappedExcludedPropertyGainCents : 0;|>->>=#1`]:
    mathEntry("when cappedExcludedPropertyGainCents == 0, -0 === 0 in sumSafeCents"),
  [`${INDC}|calculateSaversCredit|if (!person || person.ineligible) return { eligibleCents: 0, capCents: 0, excessCents: 0 };|0->1#2`]: mathEntry(ABLE_CAP_UNUSED),
  [`${INDC}|calculateSaversCredit|if (entered <= 0) return { eligibleCents: 0, capCents: 0, excessCents: 0 };|<=-><#1`]:
    mathEntry("when entered == 0, Math.min(0, cap) == 0 and excess == 0 either way"),
  [`${INDC}|calculateSaversCredit|if (entered <= 0) return { eligibleCents: 0, capCents: 0, excessCents: 0 };|0->1#3`]: mathEntry(ABLE_CAP_UNUSED),
  [`${INDC}|calculateSaversCredit|const spouseAble = params.includesSpouseWages ? evaluateAble(input.spouse) : { eligibleCents: 0, capCents: 0, excessCents: 0 };|0->1#2`]: mathEntry(ABLE_CAP_UNUSED),
  [`${INDC}|calculateSaversCredit|const contributionBase = (person: SaversContributor | undefined, ableEligibleCents = 0): number => {|0->1#1`]:
    mathEntry("every call site explicitly passes ableEligibleCents so the default parameter is never used"),
  [`${F8962}|contributionForIncome|const positive = Math.max(0, incomeCents);|0->1#1`]:
    mathEntry("for positive == 1, fplPercent == 0 (< 100, ineligible) and applyRationalRate(1, bps, 10000) == 0"),
  [`${F8962}|contributionForIncome|const fplPercent = BigInt(positive) > BigInt(fplCents) * 4n ? 401 : Number((BigInt(positive) * 100n) / BigInt(fplCents));|401->402#1`]:
    mathEntry("applicableFigureBpsFor treats every fplPercent >= 400 identically (null or 850 bps)"),
  [`${F8962}|contributionForIncome|${F8962_CONTRIB}|>->>=#1`]: mathEntry("when positive == 0, applyRationalRate(0, bps, 10000) == 0 either way"),
  [`${F8962}|contributionForIncome|${F8962_CONTRIB}|0->1#1`]: mathEntry("when positive == 1, bps <= 996 so applyRationalRate(1, bps, 10000) == 0"),
  [`${F8962}|contributionForIncome|${F8962_CONTRIB}|0->1#2`]: mathEntry("roundRational(1n, 12n) == 0 in both cents and whole-dollar modes"),
  [`${F8962}|periodPtcCents|if (!eligible || slcspCents <= 0) {|<=-><#1`]: mathEntry("when slcspCents == 0, Math.max(0, 0 - nonneg) == 0 either way"),
  [`${F8962}|calculateForm8962|const positiveIncomeCents = Math.max(0, householdIncomeCents);|0->1#1`]:
    mathEntry("for positiveIncomeCents == 1, fplPercent == 0 and applyRationalRate(1, bps, 10000) == 0"),
  [`${F8962}|calculateForm8962|applicableFigureBps !== null && positiveIncomeCents > 0|>->>=#1`]:
    mathEntry("when positiveIncomeCents == 0, applyRationalRate(0, bps, 10000) == 0 either way"),
  [`${F8962}|calculateForm8962|applicableFigureBps !== null && positiveIncomeCents > 0|0->1#1`]:
    mathEntry("when positiveIncomeCents == 1, bps <= 996 so applyRationalRate(1, bps, 10000) == 0"),
  [`${F8962}|calculateForm8962|${F8962_ALT_M}|&&->||#1`]: mathEntry("taxpayerAlt and spouseAlt are both defined iff alt is defined"),
  [`${F8962}|calculateForm8962|${F8962_ALT_M}|&&->||#2`]: mathEntry("taxpayerAlt and spouseAlt are both defined iff alt is defined"),
  [`${F8962}|calculateForm8962|const slcsp = slcsps[i] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F8962}|calculateForm8962|const aptc = aptcs[i] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F8962}|calculateForm8962|const effectivePtc = (alternativeMarriageYearUsed ? altPtcs[i] : ptcs[i]) ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F8962}|calculateForm8962|if (totalPtcCents >= totalAptcCents) {|>=->>#1`]:
    mathEntry("when totalPtcCents == totalAptcCents, netPtc == 0 and excessAptc == 0 in both branches"),
  [`${CAPA}|calculateEsppDisqualifyingAdjustment|adjustmentCents: ordinaryIncomeCents > 0 ? -ordinaryIncomeCents : 0,|>->>=#1`]:
    mathEntry("when ordinaryIncomeCents == 0, -0 === 0"),
  [`${CAPA}|effectiveWashSaleCents|if (raw <= 0) return 0;|<=-><#1`]: mathEntry("when raw == 0, min(0n, economicLoss) == 0 either way"),
  [`${CAPA}|effectiveWashSaleCents|if (economicLoss <= 0n) return 0;|<=-><#1`]: mathEntry("when economicLoss == 0n, min(wash, 0n) == 0 either way"),
  [`${CAPA}|effectiveWashSaleCents|return Number(wash < economicLoss ? wash : economicLoss);|<-><=#1`]:
    mathEntry("when wash == economicLoss both ternary branches return the same value"),
  [`${SCHD}|applyCapitalLossCarryforward|if (combinedCapitalGainLossCents >= 0) return;|>=->>#1`]:
    mathEntry("when combined == 0, netLoss == 0 so short/long carryforwards are both 0 and mutating nothing is identical"),
  [`${SCHD}|applyCapitalLossCarryforward|if (combinedCapitalGainLossCents >= 0) return;|0->1#1`]:
    mathEntry("for combined == 0, netLoss == 0 so the function body is a no-op"),
  [`${MNY}|roundRationalHalfUpToCents|const absNum = num < 0n ? -num : num;|<-><=#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalHalfUpToCents|const absNum = num < 0n ? -num : num;|0n->1n#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalHalfUpToCents|return safeCentsFromBigInt((2n * absNum + den) / (2n * den), num < 0n);|<-><=#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalHalfUpToCents|return safeCentsFromBigInt((2n * absNum + den) / (2n * den), num < 0n);|0n->1n#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalToWholeDollarsCents|const absNum = num < 0n ? -num : num;|<-><=#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalToWholeDollarsCents|const absNum = num < 0n ? -num : num;|0n->1n#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalToWholeDollarsCents|return safeCentsFromBigInt(((absNum + 50n * den) / (100n * den)) * 100n, num < 0n);|<-><=#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|roundRationalToWholeDollarsCents|return safeCentsFromBigInt(((absNum + 50n * den) / (100n * den)) * 100n, num < 0n);|0n->1n#1`]: mathEntry(BIGINT_ZERO_NEG),
  [`${MNY}|allocateProportionally|if (totalToAllocateCents <= 0 || totalWeight <= 0) {|<=-><#1`]:
    mathEntry("when totalToAllocateCents == 0 and totalWeight > 0, every proportional share is 0 either way"),
  [`${MNY}|allocateProportionallyExact|for (let index = weights.length - 1; index >= 0; index--) {|-->+#1`]:
    mathEntry("out-of-bounds indices n+1 and n yield undefined (weight 0), so the loop still hits index n-1 first"),
  [`${MNY}|allocateProportionallyExact|if ((weights[index] ?? 0) > 0) {|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${MNY}|allocateProportionallyExact|shares[index] = sumSafeCents([shares[index] ?? 0, remainder]);|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${MNY}|allocateWholeDollarsCents|if (steps > 0) {|>->>=#1`]:
    mathEntry("steps === 0 returns floors before this branch, so steps > 0 and steps >= 0 govern the same inputs"),
  [`${MNY}|allocateWholeDollarsCents|remainders.sort((a, b) => b.rem - a.rem || a.index - b.index);|-->+#2`]:
    sortQuirk("remainders are created in ascending index order and Bun sort preserves input order when the tie comparator is positive, matching the ascending index tie-break"),
  [`${MNY}|allocateWholeDollarsCents|allocated[target.index] = sumSafeCents([allocated[target.index] ?? 0, 100]);|allocated[target.index] ?? 0->allocated[target.index]#1`]:
    mathEntry("allocated is a dense copy of floors and target.index comes from an index pushed for every amount, so the fallback is unreachable"),
  [`${MNY}|allocateWholeDollarsCents|allocated[target.index] = sumSafeCents([allocated[target.index] ?? 0, 100]);|0->1#1`]:
    mathEntry("allocated[target.index] is always defined, so the 0 to 1 fallback change is unreachable"),
  [`${MNY}|allocateWholeDollarsCents|remainders.sort((a, b) => a.rem - b.rem || a.index - b.index);|-->+#2`]:
    sortQuirk("remainders are created in ascending index order and Bun sort preserves input order when the tie comparator is positive, matching the ascending index tie-break"),
  [`${MNY}|allocateWholeDollarsCents|const current = allocated[entry.index] ?? 0;|allocated[entry.index] ?? 0->allocated[entry.index]#1`]:
    mathEntry("allocated is a dense copy of floors and entry.index comes from an index pushed for every amount, so the fallback is unreachable"),
  [`${MNY}|allocateWholeDollarsCents|const current = allocated[entry.index] ?? 0;|0->1#1`]:
    mathEntry("allocated[entry.index] is always defined, so the 0 to 1 fallback change is unreachable"),
  [`${MNY}|allocateWholeDollarsCents|if (allNonNegative && current < 100) continue;|100->99#1`]:
    mathEntry("with allNonNegative, allocated entries start as multiples of 100 and only shift by 100, so current < 99 and current < 100 hold only at zero"),
  [`${MNY}|allocateWholeDollarsCents|allocated[entry.index] = sumSafeCents([allocated[entry.index] ?? 0, -100]);|allocated[entry.index] ?? 0->allocated[entry.index]#1`]:
    mathEntry("allocated is a dense copy of floors and entry.index comes from an index pushed for every amount, so the fallback is unreachable"),
  [`${MNY}|allocateWholeDollarsCents|allocated[entry.index] = sumSafeCents([allocated[entry.index] ?? 0, -100]);|0->1#1`]:
    mathEntry("allocated[entry.index] is always defined, so the 0 to 1 fallback change is unreachable"),
  [`${MNY}|rateToRational|const intPart = match[1] ?? "";|match[1] ?? ""->match[1]#1`]:
    mathEntry("group 1 is a mandatory capture in the matched rate pattern, so match[1] is always a string when matched"),
  [`${MNY}|rateToRational|const rawNum = BigInt(digits) * (negative ? -1n : 1n);|*->/#1`]:
    mathEntry("the right operand is always 1n or -1n, so exact BigInt multiplication and division produce the same value"),
  [`${MNY}|rateToRational|if (shift >= 0) {|>=->>#1`]:
    mathEntry("at shift == 0 the else branch returns den 10n ** 0n == 1n, identical to the nonnegative branch"),
  [`${MNY}|rateToRational|if (shift >= 0) {|0->1#1`]:
    mathEntry("at shift == 0 both branches return rawNum and denominator 1n; positive and negative shifts follow the same branches"),
  [`${MNY}|allocateProportionallyExact|for (let index = weights.length - 1; index >= 0; index--) {|1->0#1`]:
    mathEntry("the extra first iteration reads weights[length] as undefined, the ?? 0 fallback skips it, and the loop then matches the original"),
  [`${MNY}|allocateProportionallyExact|if ((weights[index] ?? 0) > 0) {|weights[index] ?? 0->weights[index]#1`]:
    mathEntry("allocateProportionally validates every weight as a safe integer, so each in-range weights[index] is defined"),
  [`${MNY}|allocateProportionallyExact|shares[index] = sumSafeCents([shares[index] ?? 0, remainder]);|shares[index] ?? 0->shares[index]#1`]:
    mathEntry("shares is a dense weights.map result with the same length, so each in-range shares[index] is defined"),
  [`${F2441}|computeForm2441RatePercent|${F2441_RATE_GUARD}|>->>=#1`]: mathEntry("when agiCents == s.at, steps == 0n so rate -= 0"),
  [`${F2441}|computeForm2441RatePercent|${F2441_RATE_GUARD}|>->>=#2`]: mathEntry("when rate == s.floor, maxDrop == 0n so rate -= 0"),
  [`${F2441}|computeForm2441RatePercent|rate -= Number(steps > maxDrop ? maxDrop : steps);|>->>=#1`]:
    mathEntry("when steps == maxDrop both ternary branches equal maxDrop"),
  [`${F2441}|evaluateForm2441Benefits|const qualifyingPersons = input.dependentCareQualifyingPersons ?? fallback?.count ?? 0;|0->1#1`]:
    mathEntry("fallback is always computed when dependentCareQualifyingPersons is undefined, so ?? 0 is unreachable"),
  [`${F4952}|calculateForm4952|${F4952_LTCG}|>->>=#1`]: mathEntry("when investmentNetLongTermCents == 0 and combined >= 0, Math.min == 0"),
  [`${F4952}|calculateForm4952|${F4952_LTCG}|>->>=#2`]: mathEntry("when investmentCombinedCents == 0 and lt >= 0, Math.min == 0"),
  [`${F8396}|calculateForm8396CurrentYear|${F8396_RAW}|>->>=#1`]: mathEntry("when mortgageInterestPaidCents == 0, applyRationalRate(0, ...) == 0"),
  [`${F8396}|calculateForm8396CurrentYear|${F8396_RAW}|&&->||#1`]: mathEntry("inputs are nonnegative so when either is 0, applyRationalRate returns 0"),
  [`${F8396}|calculateForm8396CurrentYear|${F8396_RAW}|>->>=#2`]: mathEntry("when certificateCreditRatePercent == 0, num == 0n so applyRationalRate returns 0"),
  [`${SCHR}|calculateScheduleR|const qualifying = members.filter((m) => (m.age ?? 0) >= ELDERLY_AGE || m.disabled);|0->1#1`]:
    mathEntry("ELDERLY_AGE is 65, so (undefined ?? 0) >= 65 and (undefined ?? 1) >= 65 are both false"),
  [`${SCHR}|calculateScheduleR|qualifying.map((m) => ((m.age ?? 0) >= ELDERLY_AGE ? initialCents : disabilityPensionEarnedIncomeCents(input, params, math, m.owner))),|0->1#1`]:
    mathEntry("ELDERLY_AGE is 65, so (undefined ?? 0) >= 65 and (undefined ?? 1) >= 65 are both false"),
  [`${F8949A}|allocateForm8949Lots|const proceedsCents = proceeds[idx] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F8949A}|allocateForm8949Lots|const basisCents = basis[idx] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  [`${F8949A}|allocateForm8949Lots|const adjustmentCents = adjustments[idx] ?? 0;|0->1#1`]: mathEntry(SAME_LEN_FALLBACK),
  ["src/tax/form-461.ts|calculateForm461|? Math.floor(params.federal.excessBusinessLossThresholdCents / 2)|Math.floor(->Math.ceil(#1"]:
    yearCoincidence("every shipped excessBusinessLossThresholdCents is divisible by 4 cents, so both threshold halvings are exact integers"),
  ["src/tax/form-461.ts|calculateForm461|const oneLineLossCutoffCents = Math.floor(singleThresholdCents / 2);|Math.floor(->Math.ceil(#1"]:
    yearCoincidence("every shipped excessBusinessLossThresholdCents is divisible by 4 cents, so both threshold halvings are exact integers"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.solarElectricCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.solarWaterHeatingCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.smallWindEnergyCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.geothermalHeatPumpCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.batteryStorageCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.fuelCellCostCents) > 0 |||>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.priorYearCarryforwardCents) > 0|>->>=#1"]:
    mathEntry("at zero the mutant only enters Worksheet B when every Form 5695 Part I input is zero, where no Worksheet B credit is available and both branches yield identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.solarElectricCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.solarWaterHeatingCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.smallWindEnergyCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.geothermalHeatPumpCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.batteryStorageCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput|math.line(input.fuelCellCostCents) > 0 |||0->1#1"]:
    mathEntry("one cent of 30% clean energy cost rounds to a zero credit, so the mutant branch change still produces identical credits"),
  ["src/tax/schedule-8812-worksheet-b.ts|hasSchedule8812WorksheetBCredits|const hasForm8396 = input.form8396 !== undefined && form8396CurrentYear !== undefined;|&&->||#1"]:
    mathEntry("form8396CurrentYear is produced from input.form8396 by calculateForm8396CurrentYear and is defined exactly when input.form8396 is defined"),
  ["src/tax/form-collection-expansion.ts|foldForm1098s|const enteredMortgageInterestCents = base.mortgageInterestCents ?? 0;|base.mortgageInterestCents ?? 0->base.mortgageInterestCents#1"]:
    mathEntry("ScheduleAInputSchema defaults mortgageInterestCents to 0 (zeroCents), so base.mortgageInterestCents is always a non-negative integer and never nullish"),
  ["src/tax/form-collection-expansion.ts|foldForm1098s|const enteredMortgageInterestCents = base.mortgageInterestCents ?? 0;|0->1#1"]:
    mathEntry("ScheduleAInputSchema defaults mortgageInterestCents to 0 (zeroCents), so the ?? fallback is unreachable for any parsed ScheduleAInput"),
  ["src/tax/form-collection-expansion.ts|hasAdbBenefitAmounts|(adb.grossLtcPaymentsCents ?? 0) > 0 |||adb.grossLtcPaymentsCents ?? 0->adb.grossLtcPaymentsCents#1"]:
    mathEntry("in JS undefined > 0 is false, matching (undefined ?? 0) > 0 for every optional non-negative integer"),
  ["src/tax/form-collection-expansion.ts|hasAdbBenefitAmounts|(adb.qualifiedLtcPaymentsCents ?? 0) > 0 |||adb.qualifiedLtcPaymentsCents ?? 0->adb.qualifiedLtcPaymentsCents#1"]:
    mathEntry("in JS undefined > 0 is false, matching (undefined ?? 0) > 0 for every optional non-negative integer"),
  ["src/tax/form-collection-expansion.ts|hasAdbBenefitAmounts|(adb.acceleratedDeathBenefitsCents ?? 0) > 0|adb.acceleratedDeathBenefitsCents ?? 0->adb.acceleratedDeathBenefitsCents#1"]:
    mathEntry("in JS undefined > 0 is false, matching (undefined ?? 0) > 0 for every optional non-negative integer"),
  ...EQUIVALENT_MUTANTS_AST,
  ...EQUIVALENT_MUTANTS_FEDERAL_FORMS,
  ...EQUIVALENT_MUTANTS_EXPANDED,
  ...EQUIVALENT_MUTANTS_BUSINESS_PROPERTY,
  ...EQUIVALENT_MUTANTS_INDIVIDUAL_RETURN,
};

export const EQUIVALENT_MUTANTS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(EQUIVALENT_MUTANT_ENTRIES).map(([key, entry]) => [key, entry.reason]),
);

export const EQUIVALENCE_CATEGORY_CEILINGS = {
  "js-sort-quirk": 22,
  "year-table-coincidence": 40,
} as const;

export function checkEquivalenceCategoryCeilings(
  entries: Readonly<Record<string, EquivalenceEntry>> = EQUIVALENT_MUTANT_ENTRIES,
): string[] {
  const counts: Record<EquivalenceCategory, number> = { mathematical: 0, "js-sort-quirk": 0, "year-table-coincidence": 0 };
  for (const entry of Object.values(entries)) counts[entry.category] += 1;
  const errors: string[] = [];
  if (counts["js-sort-quirk"] > EQUIVALENCE_CATEGORY_CEILINGS["js-sort-quirk"]) {
    errors.push(`js-sort-quirk equivalences = ${counts["js-sort-quirk"]}, expected <= ${EQUIVALENCE_CATEGORY_CEILINGS["js-sort-quirk"]}`);
  }
  if (counts["year-table-coincidence"] > EQUIVALENCE_CATEGORY_CEILINGS["year-table-coincidence"]) {
    errors.push(`year-table-coincidence equivalences = ${counts["year-table-coincidence"]}, expected <= ${EQUIVALENCE_CATEGORY_CEILINGS["year-table-coincidence"]}`);
  }
  return errors;
}

export function assertLiveEquivalences(liveKeys: ReadonlySet<string>, selectedFiles?: ReadonlySet<string>): void {
  const orphaned = Object.keys(EQUIVALENT_MUTANTS).filter(
    (key) => (!selectedFiles || selectedFiles.has(key.split("|")[0] ?? "")) && !liveKeys.has(key),
  );
  if (orphaned.length) throw new Error(`STALE equivalent mutants:\n${orphaned.join("\n")}`);
}
