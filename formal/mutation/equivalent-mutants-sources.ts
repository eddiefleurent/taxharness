import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

export const EQUIVALENT_MUTANTS_SOURCES: Readonly<Record<string, EquivalenceEntry>> = {
  ["src/tax/core/individual-breaks-params.ts|d|const d = (dollars: number): number => Math.round(dollars * 100);|Math.round(->Math.floor(#1"]:
    mathEntry("Every call to d supplies a whole dollar limit. Multiplication by 100 is exact and integral within the safe range, so floor and round agree."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|qcdEval && qcdEval.result.excludedQcdCents > 0|>->>=#1"]:
    mathEntry("At zero total exclusion both owner amounts are zero, so the second retirement calculation repeats the first with its default exclusions."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|spouseQcdExcludedCents: qcdEval.result.spouse?.excludedQcdCents ?? 0,|qcdEval.result.spouse?.excludedQcdCents ?? 0->qcdEval.result.spouse?.excludedQcdCents#1"]:
    mathEntry("The retirement calculation defaults an omitted spouse exclusion to zero and ignores it on nonjoint returns, the only rows without a spouse result."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|spouseQcdExcludedCents: qcdEval.result.spouse?.excludedQcdCents ?? 0,|0->1#1"]:
    mathEntry("The retirement calculation defaults an omitted spouse exclusion to zero and ignores it on nonjoint returns, the only rows without a spouse result."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form4684GainOffsetsFor(involuntaryConversionEval?.result, input.involuntaryConversion?.term ?? \"long\"),|input.involuntaryConversion?.term ?? \"long\"->input.involuntaryConversion?.term#1"]:
    mathEntry("A missing term means there is no conversion. All three casualty gain offsets are then zero regardless of term."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|suppressHomeSaleOnScheduleD ? 0 : (homeSaleEval?.result.taxableShortTermGainCents ?? 0),|homeSaleEval?.result.taxableShortTermGainCents ?? 0->homeSaleEval?.result.taxableShortTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|suppressHomeSaleOnScheduleD ? 0 : (homeSaleEval?.result.taxableLongTermGainCents ?? 0),|homeSaleEval?.result.taxableLongTermGainCents ?? 0->homeSaleEval?.result.taxableLongTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form6252ShortTermGainCents: form6252Eval?.result.recognizedShortTermGainCents ?? 0,|form6252Eval?.result.recognizedShortTermGainCents ?? 0->form6252Eval?.result.recognizedShortTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form6252LongTermGainCents: form6252Eval?.result.recognizedLongTermGainCents ?? 0,|form6252Eval?.result.recognizedLongTermGainCents ?? 0->form6252Eval?.result.recognizedLongTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form8824ShortTermGainCents: form8824Eval?.result.recognizedShortTermGainCents ?? 0,|form8824Eval?.result.recognizedShortTermGainCents ?? 0->form8824Eval?.result.recognizedShortTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form8824LongTermGainCents: form8824Eval?.result.recognizedLongTermGainCents ?? 0,|form8824Eval?.result.recognizedLongTermGainCents ?? 0->form8824Eval?.result.recognizedLongTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form6781ShortTermGainLossCents: biSources.form6781?.line8ShortTermGainLossCents ?? 0,|biSources.form6781?.line8ShortTermGainLossCents ?? 0->biSources.form6781?.line8ShortTermGainLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form6781LongTermGainLossCents: biSources.form6781?.line9LongTermGainLossCents ?? 0,|biSources.form6781?.line9LongTermGainLossCents ?? 0->biSources.form6781?.line9LongTermGainLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|section1244ShortTermLossCents: biSources.section1244?.scheduleDShortTermLossCents ?? 0,|biSources.section1244?.scheduleDShortTermLossCents ?? 0->biSources.section1244?.scheduleDShortTermLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|section1244LongTermLossCents: biSources.section1244?.scheduleDLongTermLossCents ?? 0,|biSources.section1244?.scheduleDLongTermLossCents ?? 0->biSources.section1244?.scheduleDLongTermLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|involuntaryConversionShortTermGainCents: involuntaryConversionEval?.result.recognizedShortTermGainCents ?? 0,|involuntaryConversionEval?.result.recognizedShortTermGainCents ?? 0->involuntaryConversionEval?.result.recognizedShortTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|involuntaryConversionLongTermGainCents: involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0,|involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0->involuntaryConversionEval?.result.recognizedLongTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|capitalLossSpecialShortTermLossCents: capLossSpecialEval?.result.scheduleDShortTermLossCents ?? 0,|capLossSpecialEval?.result.scheduleDShortTermLossCents ?? 0->capLossSpecialEval?.result.scheduleDShortTermLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|capitalLossSpecialLongTermLossCents: capLossSpecialEval?.result.scheduleDLongTermLossCents ?? 0,|capLossSpecialEval?.result.scheduleDLongTermLossCents ?? 0->capLossSpecialEval?.result.scheduleDLongTermLossCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form4684ShortTermGainCents: form4684Eval?.result.line15ShortTermPersonalGainCents ?? 0,|form4684Eval?.result.line15ShortTermPersonalGainCents ?? 0->form4684Eval?.result.line15ShortTermPersonalGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form4684LongTermGainCents: form4684Eval?.result.line15LongTermPersonalGainCents ?? 0,|form4684Eval?.result.line15LongTermPersonalGainCents ?? 0->form4684Eval?.result.line15LongTermPersonalGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|form4684Section1231GainCents: form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0,|form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0->form4684Eval?.result.sectionBLine39LongTermNetGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|qofInclusionShortTermGainCents: ozEval.result?.scheduleDInclusionShortTermGainCents ?? 0,|ozEval.result?.scheduleDInclusionShortTermGainCents ?? 0->ozEval.result?.scheduleDInclusionShortTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|qofInclusionLongTermGainCents: ozEval.result?.scheduleDInclusionLongTermGainCents ?? 0,|ozEval.result?.scheduleDInclusionLongTermGainCents ?? 0->ozEval.result?.scheduleDInclusionLongTermGainCents#1"]:
    mathEntry("The corresponding Schedule D argument has its own zero default for undefined, preserving the absent source amount."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|if (totalRate28SourceCents > 0) {|>->>=#1"]:
    mathEntry("A zero collectible source less nonnegative losses cannot yield a positive amount, so no rate28GainCents is emitted."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|scheduleD.netLongTermGainLossCents > 0 && scheduleD.combinedCapitalGainLossCents > 0|>->>=#1"]:
    mathEntry("If either gain is nonpositive their minimum is nonpositive, and the final positive-only assignment omits the component either way."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|scheduleD.netLongTermGainLossCents > 0 && scheduleD.combinedCapitalGainLossCents > 0|&&->||#1"]:
    mathEntry("If either gain is nonpositive their minimum is nonpositive, and the final positive-only assignment omits the component either way."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|scheduleD.netLongTermGainLossCents > 0 && scheduleD.combinedCapitalGainLossCents > 0|>->>=#2"]:
    mathEntry("If either gain is nonpositive their minimum is nonpositive, and the final positive-only assignment omits the component either way."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|section1231OrdinaryLossCents(input, math, form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0),|form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0->form4684Eval?.result.sectionBLine39LongTermNetGainCents#1"]:
    mathEntry("section1231OrdinaryLossCents defaults its third argument to zero when the casualty form is absent."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|? (involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0)|involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0->involuntaryConversionEval?.result.recognizedLongTermGainCents#1"]:
    mathEntry("The combined 1033 flag requires an evaluated conversion whose recognized long-term gain is always populated."),
  ["src/tax/federal-income-sources.ts|calculateFederalIncomeSources|? (involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0)|0->1#1"]:
    mathEntry("The combined 1033 flag requires an evaluated conversion whose recognized long-term gain is always populated."),
  ["src/tax/equity-comp-reconciler.ts|dateKey|return date ? date.year * 10_000 + date.month * 100 + date.day : undefined;|100->99#1"]:
    mathEntry("Month weights 99 through 101 all exceed the maximum day difference and keep the entire month-day span below 10000. Anniversary ordering is unchanged."),
  ["src/tax/equity-comp-reconciler.ts|dateKey|return date ? date.year * 10_000 + date.month * 100 + date.day : undefined;|100->101#1"]:
    mathEntry("Month weights 99 through 101 all exceed the maximum day difference and keep the entire month-day span below 10000. Anniversary ordering is unchanged."),
  ["src/tax/equity-comp-reconciler.ts|factTotals|actualCostCents: scaled(fact.actualCostCents, lotUnits, factUnits) ?? 0,|scaled(fact.actualCostCents, lotUnits, factUnits) ?? 0->scaled(fact.actualCostCents, lotUnits, factUnits)#1"]:
    mathEntry("Actual cost is required and scaling a defined integer always produces a defined value."),
  ["src/tax/equity-comp-reconciler.ts|factTotals|actualCostCents: scaled(fact.actualCostCents, lotUnits, factUnits) ?? 0,|0->1#1"]:
    mathEntry("Actual cost is required and scaling a defined integer always produces a defined value."),
  ["src/tax/equity-comp-reconciler.ts|washReplacement|if ((lot.washBasisAdjustmentCents ?? 0) > 0) return true;|lot.washBasisAdjustmentCents ?? 0->lot.washBasisAdjustmentCents#1"]:
    mathEntry("Positive wash basis already returns in reconcileFact before washReplacement is reached. Undefined and zero both fail the positive test."),
  ["src/tax/equity-comp-reconciler.ts|washReplacement|if ((lot.washBasisAdjustmentCents ?? 0) > 0) return true;|0->1#2"]:
    mathEntry("Positive wash basis already returns in reconcileFact before washReplacement is reached. Undefined and zero both fail the positive test."),
  ["src/tax/equity-comp-reconciler.ts|washReplacement|if ((lot.washBasisAdjustmentCents ?? 0) > 0) return true;|true->false#1"]:
    mathEntry("Positive wash basis already returns in reconcileFact before washReplacement is reached. Undefined and zero both fail the positive test."),
  ["src/tax/equity-comp-reconciler.ts|reconcileFact|if ((lot.washBasisAdjustmentCents ?? 0) > 0) return { ...base, status: \"skipped\", reason: \"wash_sale_reported\" };|lot.washBasisAdjustmentCents ?? 0->lot.washBasisAdjustmentCents#1"]:
    mathEntry("Both undefined and zero fail the positive wash-basis comparison."),
  ["src/tax/equity-comp-reconciler.ts|reconcileEquityComp|const owned = owners.map((owner, index) => sumSafeCents([income(plan, owner), -planEvidence(byOwner[index] ?? [], plan)]));|byOwner[index] ?? []->byOwner[index]#1"]:
    mathEntry("byOwner is mapped over the same two owners and contains a defined array at each queried index."),
  ["src/tax/wash-sale-holdings.ts|shareOfCents|if (part >= whole) return cents;|>=->>#1"]:
    mathEntry("At part equal to whole, integer division of magnitude times whole plus half a unit returns the original magnitude."),
  ["src/tax/wash-sale-holdings.ts|shareOfCents|return cents < 0 ? -share : share;|<-><=#1"]:
    mathEntry("Only zero changes sign and its allocated share is zero, with identical integer-cent value."),
  ["src/tax/wash-sale-holdings.ts|shareOfCents|return cents < 0 ? -share : share;|0->1#1"]:
    mathEntry("Only zero changes sign and its allocated share is zero, with identical integer-cent value."),
  ["src/tax/wash-sale-holdings.ts|buildUndatedIndex|if (effSold > top.firstMaxSold) top.firstMaxSold = effSold;|>->>=#1"]:
    mathEntry("Equal sale dates give the same maximum. Tied accounts are interchangeable for the maximum outside any single excluded account."),
  ["src/tax/wash-sale-holdings.ts|buildUndatedIndex|if (effSold > top.secondMaxSold) {|>->>=#1"]:
    mathEntry("Equal sale dates give the same maximum. Tied accounts are interchangeable for the maximum outside any single excluded account."),
  ["src/tax/wash-sale-holdings.ts|buildUndatedIndex|if (top.secondMaxSold > top.firstMaxSold) {|>->>=#1"]:
    mathEntry("Equal sale dates give the same maximum. Tied accounts are interchangeable for the maximum outside any single excluded account."),
  ["src/tax/wash-sale-holdings.ts|buildUndatedIndex|} else if (effSold > top.firstMaxSold) {|>->>=#1"]:
    mathEntry("Equal sale dates give the same maximum. Tied accounts are interchangeable for the maximum outside any single excluded account."),
  ["src/tax/wash-sale-holdings.ts|buildUndatedIndex|} else if (top.secondAccount === undefined || effSold > top.secondMaxSold) {|>->>=#1"]:
    mathEntry("Equal sale dates give the same maximum. Tied accounts are interchangeable for the maximum outside any single excluded account."),
  ["src/tax/wash-sale-holdings.ts|buildReserveIndex|if (!holdings.some((h) => h.blocker && !h.ira && h.soldDay !== undefined && (h.reserves ?? 0) > 0)) return undefined;|h.reserves ?? 0->h.reserves#1"]:
    mathEntry("Both undefined and zero fail the positive reservation test."),
  ["src/tax/wash-sale-holdings.ts|buildReserveIndex|for (let i = 0; i <= list.length; i++) nextLive[i] = i;|0->1#1"]:
    mathEntry("Int32Array initializes slot zero to zero, so assigning its identity value is redundant."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|for (let i = len - 1; i >= 0; i--) {|-->+#1"]:
    mathEntry("Extra iterations above the last holding only attempt out-of-bounds typed-array writes, which have no effect."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|for (let i = len - 1; i >= 0; i--) {|1->0#1"]:
    mathEntry("Extra iterations above the last holding only attempt out-of-bounds typed-array writes, which have no effect."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|nextDiffAcct[i] = sameAccount ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|nextDiffAcct[i + 1] ?? i + 1->nextDiffAcct[i + 1]#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|nextDiffAcct[i] = sameAccount ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|+->-#2"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|nextDiffAcct[i] = sameAccount ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->0#2"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|nextDiffAcct[i] = sameAccount ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->2#2"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|buildSecurityGroup|for (let i = 0; i <= len; i++) nextLive[i] = i;|0->1#1"]:
    mathEntry("Int32Array initializes slot zero to zero, so assigning its identity value is redundant."),
  ["src/tax/wash-sale-holdings.ts|findLive|while (cur < len) {|<-><=#1"]:
    mathEntry("The end sentinel maps to itself, so the extra iteration immediately breaks."),
  ["src/tax/wash-sale-holdings.ts|findLive|const next = nextLive[ptr] ?? cur;|nextLive[ptr] ?? cur->nextLive[ptr]#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|let cur = findLive(nextLive, len, nextDiffAcct[start] ?? start + 1);|nextDiffAcct[start] ?? start + 1->nextDiffAcct[start]#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|let cur = findLive(nextLive, len, nextDiffAcct[start] ?? start + 1);|+->-#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|let cur = findLive(nextLive, len, nextDiffAcct[start] ?? start + 1);|1->0#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|let cur = findLive(nextLive, len, nextDiffAcct[start] ?? start + 1);|1->2#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|if (cur >= len || holdings[cur]?.account !== acct) {|>=->>#1"]:
    mathEntry("At the sentinel the account is undefined. At a different account the subsequent same-account loop runs zero times and caches the same cursor."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|if (cur >= len || holdings[cur]?.account !== acct) {|||->&&#1"]:
    mathEntry("At the sentinel the account is undefined. At a different account the subsequent same-account loop runs zero times and caches the same cursor."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|while (cur < len && holdings[cur]?.account === acct) {|<-><=#1"]:
    mathEntry("At the sentinel the optional account is undefined and cannot equal the starting holding account."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|cur = findLive(nextLive, len, nextDiffAcct[cur] ?? cur + 1);|nextDiffAcct[cur] ?? cur + 1->nextDiffAcct[cur]#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|cur = findLive(nextLive, len, nextDiffAcct[cur] ?? cur + 1);|+->-#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|cur = findLive(nextLive, len, nextDiffAcct[cur] ?? cur + 1);|1->0#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-holdings.ts|findNextDiffAcct|cur = findLive(nextLive, len, nextDiffAcct[cur] ?? cur + 1);|1->2#1"]:
    mathEntry("The index is in range of a dense Int32Array. Every slot is numeric, so the nullish fallback is unreachable."),
  ["src/tax/wash-sale-chains.ts|compareSales|return (a.soldDay ?? 0) - (b.soldDay ?? 0) || compareHoldings(a, b);|a.soldDay ?? 0->a.soldDay#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|compareSales|return (a.soldDay ?? 0) - (b.soldDay ?? 0) || compareHoldings(a, b);|0->1#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|compareSales|return (a.soldDay ?? 0) - (b.soldDay ?? 0) || compareHoldings(a, b);|b.soldDay ?? 0->b.soldDay#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|compareSales|return (a.soldDay ?? 0) - (b.soldDay ?? 0) || compareHoldings(a, b);|0->1#2"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|reserve|let left = loss.reserves ?? 0;|loss.reserves ?? 0->loss.reserves#1"]:
    mathEntry("Only blockers with truthy reserves enter the sales loop. Reserved units come from a positive parsed quantity."),
  ["src/tax/wash-sale-chains.ts|reserve|let left = loss.reserves ?? 0;|0->1#1"]:
    mathEntry("Only blockers with truthy reserves enter the sales loop. Reserved units come from a positive parsed quantity."),
  ["src/tax/wash-sale-chains.ts|reserve|if (left <= 0) return;|<=-><#1"]:
    mathEntry("Only blockers with truthy reserves enter the sales loop. Reserved units come from a positive parsed quantity."),
  ["src/tax/wash-sale-chains.ts|reserve|const soldDay = loss.soldDay ?? 0;|loss.soldDay ?? 0->loss.soldDay#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|reserve|const soldDay = loss.soldDay ?? 0;|0->1#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|reserve|for (let i = findLive(nextLive, len, windowStart(holdings, soldDay - WASH_SALE_WINDOW_DAYS)); i < len; ) {|<-><=#1"]:
    mathEntry("At the end sentinel the holding is undefined and the first guard exits without allocating anything."),
  ["src/tax/wash-sale-chains.ts|reserve|if (rep.unused <= 0 || (rep.soldDay !== undefined && rep.soldDay <= soldDay)) {|<=-><#1"]:
    mathEntry("Zero unused capacity contributes no units even if visited. Exhausted entries either have a successor or take a zero minimum."),
  ["src/tax/wash-sale-chains.ts|reserve|nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|reserve|i = findLive(nextLive, len, i + 1);|1->0#1"]:
    mathEntry("Before continuing the scan this holding is exhausted or already sold and its successor has been installed, so findLive(i) equals findLive(i+1)."),
  ["src/tax/wash-sale-chains.ts|reserve|if (rep.unused <= 0) nextLive[i] = i + 1;|<=-><#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|reserve|if (rep.unused <= 0) nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|reserve|i = findLive(nextLive, len, i + 1);|1->0#2"]:
    mathEntry("Before continuing the scan this holding is exhausted or already sold and its successor has been installed, so findLive(i) equals findLive(i+1)."),
  ["src/tax/wash-sale-chains.ts|takeReplacementUnits|for (let i = 0; i < holding.pieces.length && remaining > 0; i++) {|<-><=#1"]:
    mathEntry("Only the first piece can be unused. Each split appends a taken piece and leaves all remaining units first. The requested amount fits that first piece, so later iterations cannot take more."),
  ["src/tax/wash-sale-chains.ts|takeReplacementUnits|for (let i = 0; i < holding.pieces.length && remaining > 0; i++) {|&&->||#1"]:
    mathEntry("Only the first piece can be unused. Each split appends a taken piece and leaves all remaining units first. The requested amount fits that first piece, so later iterations cannot take more."),
  ["src/tax/wash-sale-chains.ts|takeReplacementUnits|for (let i = 0; i < holding.pieces.length && remaining > 0; i++) {|>->>=#1"]:
    mathEntry("Only the first piece can be unused. Each split appends a taken piece and leaves all remaining units first. The requested amount fits that first piece, so later iterations cannot take more."),
  ["src/tax/wash-sale-chains.ts|takeReplacementUnits|part.used = true;|true->false#1"]:
    mathEntry("Only the first piece can be unused. Each split appends a taken piece and leaves all remaining units first. The requested amount fits that first piece, so later iterations cannot take more."),
  ["src/tax/wash-sale-chains.ts|takeReplacementUnits|remaining -= units;|-=->+=#1"]:
    mathEntry("Only the first piece can be unused. Each split appends a taken piece and leaves all remaining units first. The requested amount fits that first piece, so later iterations cannot take more."),
  ["src/tax/wash-sale-chains.ts|washPiece|for (let i = findLive(nextLive, len, windowStart(holdings, soldDay - WASH_SALE_WINDOW_DAYS)); i < len; ) {|<-><=#1"]:
    mathEntry("At the end sentinel the holding is undefined and the first guard exits without allocating anything."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (rep.acquiredDay > maxDay || matched >= piece.units) break;|>=->>#1"]:
    mathEntry("The loop checks completion both before taking units and after the allocation. Equality stops at the other guard with no further allocation."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (rep.unused <= 0 || (rep.soldDay !== undefined && rep.soldDay <= soldDay)) {|<=-><#1"]:
    mathEntry("Zero unused capacity contributes no units even if visited. Exhausted entries either have a successor or take a zero minimum."),
  ["src/tax/wash-sale-chains.ts|washPiece|nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|washPiece|i = findLive(nextLive, len, i + 1);|1->0#1"]:
    mathEntry("Before continuing the scan this holding is exhausted or already sold and its successor has been installed, so findLive(i) equals findLive(i+1)."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (wanted > 0) {|>->>=#1"]:
    mathEntry("Both remaining demand and unused capacity are strictly positive after the preceding guards. Their minimum cannot be zero."),
  ["src/tax/wash-sale-chains.ts|washPiece|lossSoldDate: loss.lot?.dateSold ?? isoDay(soldDay),|loss.lot?.dateSold ?? isoDay(soldDay)->loss.lot?.dateSold#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (rep.unused <= 0) nextLive[i] = i + 1;|<=-><#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (rep.unused <= 0) nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Leaving an exhausted or already sold holding in the index only defers its removal. The next scan checks availability and sale date before taking units."),
  ["src/tax/wash-sale-chains.ts|washPiece|if (matched >= piece.units) break;|>=->>#1"]:
    mathEntry("The loop checks completion both before taking units and after the allocation. Equality stops at the other guard with no further allocation."),
  ["src/tax/wash-sale-chains.ts|washPiece|i = findLive(nextLive, len, i + 1);|1->0#2"]:
    mathEntry("Before continuing the scan this holding is exhausted or already sold and its successor has been installed, so findLive(i) equals findLive(i+1)."),
  ["src/tax/wash-sale-chains.ts|pieceLot|const soldDate = lot.dateSold ?? \"\";|lot.dateSold ?? \"\"->lot.dateSold#1"]:
    mathEntry("The sales filter and lot builder require a defined sale day from a dated lot before sorting, matching or emitting its pieces."),
  ["src/tax/wash-sale-chains.ts|pieceLot|const inferred = piece.tacked ? (inferHoldingPeriod(dateAcquired ?? \"\", soldDate) ?? lot.term) : lot.term;|inferHoldingPeriod(dateAcquired ?? \"\", soldDate) ?? lot.term->inferHoldingPeriod(dateAcquired ?? \"\", soldDate)#1"]:
    mathEntry("Tacking produces an ISO acquisition date no later than the replacement acquisition, and the dated replacement sells no earlier than acquisition. The inferred term is defined."),
  ["src/tax/wash-sale-chains.ts|pieceLot|const inferred = piece.tacked ? (inferHoldingPeriod(dateAcquired ?? \"\", soldDate) ?? lot.term) : lot.term;|dateAcquired ?? \"\"->dateAcquired#1"]:
    mathEntry("Tacking produces an ISO acquisition date no later than the replacement acquisition, and the dated replacement sells no earlier than acquisition. The inferred term is defined."),
  ["src/tax/wash-sale-chains.ts|applyWashSaleChainsWithContext|lossLotId: piece.washedBy ?? \"\",|piece.washedBy ?? \"\"->piece.washedBy#1"]:
    mathEntry("Acquisitions start with zero basis addition and only gain nonzero basis together with the matching loss ID."),
  ["src/tax/wash-sale-ledger.ts|isIraAccountType|return IRA_ACCOUNT.test(accountType ?? \"\");|accountType ?? \"\"->accountType#1"]:
    mathEntry("Both an empty string and the implicit string undefined fail the IRA and Roth word pattern."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|if (scaled < MAX_FAST_SCALED_QUANTITY) {|<-><=#1"]:
    mathEntry("At exactly 100 billion scaled units the share count is integral and has already taken the integer path."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|if (Math.abs(frac - 0.5) > 1e-3) {|Math.abs(frac - 0.5)->(frac - 0.5)#1"]:
    mathEntry("The fast path only rounds outside the floating-point error margin. Routing a below-half value to exact rational rounding or including the margin boundary preserves its nearest unit."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|if (Math.abs(frac - 0.5) > 1e-3) {|>->>=#1"]:
    mathEntry("The fast path only rounds outside the floating-point error margin. Routing a below-half value to exact rational rounding or including the margin boundary preserves its nearest unit."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|const units = frac > 0.5 ? floor + 1 : floor;|>->>=#1"]:
    mathEntry("The fast rounding branch requires a distance greater than 0.001 from half, so equality with half is impossible."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|const maxRoundingNum = quantityRate.den * (2n * BigInt(Number.MAX_SAFE_INTEGER) + 1n);|+->-#1"]:
    mathEntry("At the safe-integer limit the adjacent representable JS quantities stringify as 9007199254.74099 and 9007199254.740992. No decimal microshare value lies in the changed cutoff interval."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|const maxRoundingNum = quantityRate.den * (2n * BigInt(Number.MAX_SAFE_INTEGER) + 1n);|1n->0n#1"]:
    mathEntry("At the safe-integer limit the adjacent representable JS quantities stringify as 9007199254.74099 and 9007199254.740992. No decimal microshare value lies in the changed cutoff interval."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|const maxRoundingNum = quantityRate.den * (2n * BigInt(Number.MAX_SAFE_INTEGER) + 1n);|1n->2n#1"]:
    mathEntry("At the safe-integer limit the adjacent representable JS quantities stringify as 9007199254.74099 and 9007199254.740992. No decimal microshare value lies in the changed cutoff interval."),
  ["src/tax/wash-sale-ledger.ts|shareUnits|if (2n * scaledNum >= maxRoundingNum) return undefined;|>=->>#1"]:
    mathEntry("At the safe-integer limit the adjacent representable JS quantities stringify as 9007199254.74099 and 9007199254.740992. No decimal microshare value lies in the changed cutoff interval."),
  ["src/tax/wash-sale-ledger.ts|compareText|return a < b ? -1 : a > b ? 1 : 0;|1->2#1"]:
    mathEntry("The comparator is used only for sorting and tie breaking. Changing the magnitude of a nonzero result preserves both its sign and its truthiness."),
  ["src/tax/wash-sale-ledger.ts|compareText|return a < b ? -1 : a > b ? 1 : 0;|1->2#2"]:
    mathEntry("The comparator is used only for sorting and tie breaking. Changing the magnitude of a nonzero result preserves both its sign and its truthiness."),
  ["src/tax/wash-sale-ledger.ts|lotReplacement|dateAcquired: lot.dateAcquired ?? \"\",|lot.dateAcquired ?? \"\"->lot.dateAcquired#1"]:
    mathEntry("A parsed day is required for this entry and is constructed only from a defined date, so the empty date fallback cannot run."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (losses.length === 0 || replacements.length === 0) return [];|||->&&#1"]:
    mathEntry("Without losses the outer loop is empty and without replacements the inner loop is empty. Either case yields no matches."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const acctKeys = replacements.map((rep) => (rep.broker && rep.accountId ? `${rep.broker}\\0${rep.accountId}` : \"\"));|&&->||#1"]:
    mathEntry("Account keys only compress adjacent skips after sameAccount succeeds. Equal broker and account pairs can be skipped together or individually, and missing account IDs never pass sameAccount."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const acctKeys = replacements.map((rep) => (rep.broker && rep.accountId ? `${rep.broker}\\0${rep.accountId}` : \"\"));|`${rep.broker}\\0${rep.accountId}` : \"\"->\"\" : `${rep.broker}\\0${rep.accountId}`#1"]:
    mathEntry("Account keys only compress adjacent skips after sameAccount succeeds. Equal broker and account pairs can be skipped together or individually, and missing account IDs never pass sameAccount."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|for (let i = replacements.length - 1; i >= 0; i--) {|-->+#1"]:
    mathEntry("Extra iterations beyond the end only write outside the typed array, leaving every in-range index unchanged."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|for (let i = replacements.length - 1; i >= 0; i--) {|1->0#1"]:
    mathEntry("Extra iterations beyond the end only write outside the typed array, leaving every in-range index unchanged."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|!==->===#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|+->-#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->0#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->2#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|<-><=#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|nextDiffAcct[i + 1] ?? i + 1->nextDiffAcct[i + 1]#1"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|+->-#4"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->0#4"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|acctKeys[i] !== \"\" && i + 1 < replacements.length && acctKeys[i + 1] === acctKeys[i] ? (nextDiffAcct[i + 1] ?? i + 1) : i + 1;|1->2#4"]:
    mathEntry("The same-account branch requires a following replacement. Its typed-array slot is defined, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const nextLive = new Int32Array(replacements.length + 1);|1->0#1"]:
    mathEntry("Only indices below the replacement count are followed. The end sentinel either stops at the length guard or already points to itself."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const nextLive = new Int32Array(replacements.length + 1);|1->2#1"]:
    mathEntry("Only indices below the replacement count are followed. The end sentinel either stops at the length guard or already points to itself."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|for (let i = 0; i <= replacements.length; i++) nextLive[i] = i;|0->1#1"]:
    mathEntry("The typed array is zero initialized, so its first slot already holds its identity index."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|for (let i = 0; i <= replacements.length; i++) nextLive[i] = i;|<=-><#1"]:
    mathEntry("Only indices below the replacement count are followed. The end sentinel either stops at the length guard or already points to itself."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|while (cur < replacements.length && nextLive[cur] !== cur) cur = nextLive[cur] ?? cur;|<-><=#1"]:
    mathEntry("Only indices below the replacement count are followed. The end sentinel either stops at the length guard or already points to itself."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|while (cur < replacements.length && nextLive[cur] !== cur) cur = nextLive[cur] ?? cur;|nextLive[cur] ?? cur->nextLive[cur]#1"]:
    mathEntry("Only indices below the replacement count are followed. The end sentinel either stops at the length guard or already points to itself."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const next = nextLive[ptr] ?? ptr;|nextLive[ptr] ?? ptr->nextLive[ptr]#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const acct = acctKeys[start] ?? \"\";|acctKeys[start] ?? \"\"->acctKeys[start]#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|let cur = findLive(nextDiffAcct[start] ?? start + 1);|nextDiffAcct[start] ?? start + 1->nextDiffAcct[start]#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|let cur = findLive(nextDiffAcct[start] ?? start + 1);|+->-#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|let cur = findLive(nextDiffAcct[start] ?? start + 1);|1->0#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|let cur = findLive(nextDiffAcct[start] ?? start + 1);|1->2#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (cur >= len || acctKeys[cur] !== acct) {|if (cur >= len || acctKeys[cur] !== acct)->if (!(cur >= len || acctKeys[cur] !== acct))#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (cur >= len || acctKeys[cur] !== acct) {|>=->>#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (cur >= len || acctKeys[cur] !== acct) {|||->&&#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (cur >= len || acctKeys[cur] !== acct) {|!==->===#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|while (cur < len && acctKeys[cur] === acct) {|<-><=#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|while (cur < len && acctKeys[cur] === acct) {|===->!==#1"]:
    mathEntry("The shortcut skips only a run of the same account. Returning its first live index early repeats the same-account check in the outer loop. A different account or the sentinel terminates the scan."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|cur = findLive(nextDiffAcct[cur] ?? cur + 1);|nextDiffAcct[cur] ?? cur + 1->nextDiffAcct[cur]#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|cur = findLive(nextDiffAcct[cur] ?? cur + 1);|+->-#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|cur = findLive(nextDiffAcct[cur] ?? cur + 1);|1->0#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|cur = findLive(nextDiffAcct[cur] ?? cur + 1);|1->2#1"]:
    mathEntry("The cursor references a replacement in range. Its dense account or typed index array has a defined value, making the fallback unreachable."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|while (windowStart < replacements.length) {|<-><=#1"]:
    mathEntry("At the length sentinel the replacement is undefined and the next guard breaks before any match or capacity update."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (windowStart >= replacements.length) break;|>=->>#1"]:
    mathEntry("At the length sentinel the replacement is undefined and the next guard breaks before any match or capacity update."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (rep.acquiredDay < minDay || (capacity.get(rep.key) ?? 0) <= 0) {|capacity.get(rep.key) ?? 0->capacity.get(rep.key)#1"]:
    mathEntry("Every replacement key is inserted into capacity before matching. Updates replace its value and never delete the key."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (rep.acquiredDay < minDay || (capacity.get(rep.key) ?? 0) <= 0) {|0->1#1"]:
    mathEntry("Every replacement key is inserted into capacity before matching. Updates replace its value and never delete the key."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (rep.acquiredDay < minDay || (capacity.get(rep.key) ?? 0) <= 0) {|<=-><#1"]:
    mathEntry("Exhausting a replacement immediately advances its nextLive pointer. A later lookup cannot return that zero-capacity entry."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|nextLive[windowStart] = windowStart + 1;|+->-#1"]:
    mathEntry("windowStart advances monotonically past this expired entry. No subsequent traversal starts before it or follows a backward edge to it."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|nextLive[windowStart] = windowStart + 1;|1->0#1"]:
    mathEntry("windowStart advances monotonically past this expired entry. No subsequent traversal starts before it or follows a backward edge to it."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|nextLive[windowStart] = windowStart + 1;|1->2#1"]:
    mathEntry("windowStart advances monotonically past this expired entry. No subsequent traversal starts before it or follows a backward edge to it."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|windowStart += 1;|1->0#1"]:
    mathEntry("The expired position was just linked to its successor, so the next findLive advances even without the explicit increment."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const lossUnits = loss.units ?? WHOLE_LOT_UNITS;|loss.units ?? WHOLE_LOT_UNITS->loss.units#1"]:
    mathEntry("Without a measured loss quantity exact is false, so matching consumes all available capacity, allocates all remaining cents and sets leftover units to zero."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|for (let i = findLive(windowStart); i < replacements.length; ) {|<-><=#1"]:
    mathEntry("At the length sentinel the replacement is undefined and the next guard breaks before any match or capacity update."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const available = capacity.get(rep.key) ?? 0;|capacity.get(rep.key) ?? 0->capacity.get(rep.key)#1"]:
    mathEntry("Every replacement key is inserted into capacity before matching. Updates replace its value and never delete the key."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|const available = capacity.get(rep.key) ?? 0;|0->1#1"]:
    mathEntry("Every replacement key is inserted into capacity before matching. Updates replace its value and never delete the key."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (available <= 0 || (rep.soldDay !== undefined && rep.soldDay <= loss.soldDay)) {|<=-><#1"]:
    mathEntry("Exhausting a replacement immediately advances its nextLive pointer. A later lookup cannot return that zero-capacity entry."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Omitting the shortcut for an exhausted or sold replacement only revisits it at the explicit availability and sale-date guard, which advances to the following index."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|i = findLive(i + 1);|1->0#1"]:
    mathEntry("The current entry has already been linked to its successor. If demand remains after matching, the entire replacement was consumed."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|i = findLive(i + 1);|+->-#2"]:
    mathEntry("The loss lot has its own sale day equal to the current loss date. The preceding already-sold check removes it before this branch."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|i = findLive(i + 1);|1->0#2"]:
    mathEntry("The loss lot has its own sale day equal to the current loss date. The preceding already-sold check removes it before this branch."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|i = findLive(i + 1);|1->2#2"]:
    mathEntry("The loss lot has its own sale day equal to the current loss date. The preceding already-sold check removes it before this branch."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|exact && leftoverUnits > 0|&&->||#1"]:
    mathEntry("For an exact final match cumulative units equal the whole loss, so the pro rata amount less previous allocations equals the remaining cents. Inexact matches have no leftover units."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|exact && leftoverUnits > 0|>->>=#1"]:
    mathEntry("For an exact final match cumulative units equal the whole loss, so the pro rata amount less previous allocations equals the remaining cents. Inexact matches have no leftover units."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (updatedCapacity <= 0) nextLive[i] = i + 1;|<=-><#1"]:
    mathEntry("Omitting the shortcut for an exhausted or sold replacement only revisits it at the explicit availability and sale-date guard, which advances to the following index."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|if (updatedCapacity <= 0) nextLive[i] = i + 1;|1->0#1"]:
    mathEntry("Omitting the shortcut for an exhausted or sold replacement only revisits it at the explicit availability and sale-date guard, which advances to the following index."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|lossSoldDate: loss.lot.dateSold ?? \"\",|loss.lot.dateSold ?? \"\"->loss.lot.dateSold#1"]:
    mathEntry("A parsed day is required for this entry and is constructed only from a defined date, so the empty date fallback cannot run."),
  ["src/tax/wash-sale-ledger.ts|matchEntries|i = findLive(i + 1);|1->0#3"]:
    mathEntry("The current entry has already been linked to its successor. If demand remains after matching, the entire replacement was consumed."),
  ["src/tax/wash-sale-ledger.ts|matchParsedCrossAccountGroup|dateAcquired: lot.dateAcquired ?? \"\",|lot.dateAcquired ?? \"\"->lot.dateAcquired#1"]:
    mathEntry("A parsed day is required for this entry and is constructed only from a defined date, so the empty date fallback cannot run."),
  ["src/tax/wash-sale-ledger.ts|matchGroup|let singlePair = group.length + acquisitions.length > 0;|+->-#1"]:
    mathEntry("Disabling the single-account shortcut only runs the ordinary matching loop, whose sameAccount guard rejects every pair. An empty group has no matches."),
  ["src/tax/wash-sale-ledger.ts|matchGroup|let singlePair = group.length + acquisitions.length > 0;|>->>=#1"]:
    mathEntry("Disabling the single-account shortcut only runs the ordinary matching loop, whose sameAccount guard rejects every pair. An empty group has no matches."),
  ["src/tax/wash-sale-ledger.ts|matchGroup|let singlePair = group.length + acquisitions.length > 0;|0->1#1"]:
    mathEntry("Disabling the single-account shortcut only runs the ordinary matching loop, whose sameAccount guard rejects every pair. An empty group has no matches."),
  ["src/tax/wash-sale-ledger.ts|matchGroup|if (!entry.broker || !entry.accountId) singlePair = false;|!entry.broker->entry.broker#1"]:
    mathEntry("With no broker but a known account ID, a single common pair is still rejected by sameAccount. Otherwise the ordinary matching path checks each pair."),
  ["src/tax/wash-sale-ledger.ts|matchGroup|if (singlePair && pairs.size === 1) return [];|1->0#1"]:
    mathEntry("Disabling the single-account shortcut only runs the ordinary matching loop, whose sameAccount guard rejects every pair. An empty group has no matches."),
  ["src/tax/wash-sale-ledger.ts|WHOLE_LOT_UNITS|const WHOLE_LOT_UNITS = 1;|1->2#1"]:
    mathEntry("An unknown quantity consumes an entire replacement and ends the match. Its positive placeholder is never exposed as a measured quantity or used in pro rata allocation."),
};
