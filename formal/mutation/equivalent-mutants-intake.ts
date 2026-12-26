import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

export const EQUIVALENT_MUTANTS_INTAKE: Readonly<Record<string, EquivalenceEntry>> = {
  ["src/ai/native-pdf/native-pdf-crossfoot.ts|printedInterval|const lower = value - (value > 0 ? 50 : 49);|0->1#1"]:
    mathEntry("Only multiples of 100 enter the rounded branch. The smallest positive multiple is 100, so thresholds zero and one agree."),
  ["src/ai/native-pdf/native-pdf-crossfoot.ts|crossfootSales|const diff = Math.abs(sumSafeCents([total ?? 0, ...values.map((v) => -(v ?? 0))]));|Math.abs(sumSafeCents([total ?? 0, ...values.map((v) => -(v ?? 0))]))->(sumSafeCents([total ?? 0, ...values.map((v) => -(v ?? 0))]))#1"]:
    mathEntry("Only the zero test observes the difference. A signed integer is zero exactly when its absolute value is zero."),
  ["src/ai/native-pdf/native-pdf-statement.ts|dateTerm|if (!acquired || !sold || !/^\\d{4}-\\d{2}-\\d{2}$/.test(acquired) || !/^\\d{4}-\\d{2}-\\d{2}$/.test(sold)) return \"unknown\";|||->&&#1"]:
    mathEntry("Both date patterns are required after the empty-date checks. An absent or empty date always fails its pattern."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|const headers = new Map(pages.map(({ pageIndex, page }) => [pageIndex, page.form1099BSummaries ?? []]));|page.form1099BSummaries ?? []->page.form1099BSummaries#1"]:
    mathEntry("The only header lookup independently defaults missing summaries to an empty array."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|account: value.accountLast4?.toUpperCase() ?? \"\",|value.accountLast4?.toUpperCase() ?? \"\"->value.accountLast4?.toUpperCase()#1"]:
    mathEntry("Payer planning uses a missing account only in truthiness guards and wildcard scope comparisons. Both empty string and undefined denote an absent account."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|.filter((row) => !deferredPageIndices.has(row.pageIndex))|!deferredPageIndices.has(row.pageIndex)->deferredPageIndices.has(row.pageIndex)#1"]:
    mathEntry("Deferred pages contribute no summaries to raw evidence, so filtering their summaries again cannot change the set."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|for (const header of headers.get(row.pageIndex) ?? []) {|headers.get(row.pageIndex) ?? []->headers.get(row.pageIndex)#1"]:
    mathEntry("Every detail originates from a page indexed in headers, whose value always defaults to an array."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|if (candidates.size === 1) row.account = [...candidates][0] ?? \"\";|[...candidates][0] ?? \"\"->[...candidates][0]#1"]:
    mathEntry("A singleton set of uppercased account strings has a defined first member."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|if (allowAccountInheritance && !row.account && summary.account) row.account = summary.account;|&&->||#2"]:
    mathEntry("Evidence requires equal accounts or an unassigned detail eligible for inheritance. Reassigning an equal account or copying an empty account onto an empty account is inert."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|if (counts.some((count) => count === undefined) || sumSafeCents(counts.map((count) => count ?? 0)) !== summary.summary.rowCount)|count ?? 0->count#1"]:
    mathEntry("The preceding some check short-circuits on any undefined count, so the sum only sees defined counts."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|if (counts.some((count) => count === undefined) || sumSafeCents(counts.map((count) => count ?? 0)) !== summary.summary.rowCount)|0->1#1"]:
    mathEntry("The preceding some check short-circuits on any undefined count, so the sum only sees defined counts."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: gain, sign: -1 },|1->0#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: gain, sign: -1 },|1->2#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|row.proceedsCents ?? 0->row.proceedsCents#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|0->1#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|row.basisCents ?? 0->row.basisCents#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|0->1#2"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|1->0#2"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|: [{ value: row.proceedsCents ?? 0, sign: 1 }, { value: row.basisCents ?? 0, sign: -1 }, ...washTerm(row.washSaleCents)],|1->2#2"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.proceedsCents ?? 0, sign: 1 },|summary.proceedsCents ?? 0->summary.proceedsCents#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.proceedsCents ?? 0, sign: 1 },|0->1#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.basisCents ?? 0, sign: -1 },|summary.basisCents ?? 0->summary.basisCents#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.basisCents ?? 0, sign: -1 },|0->1#1"]:
    mathEntry("A missing operand fails the complete-amount guard before interval evaluation. Defined operands bypass the fallback."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.basisCents ?? 0, sign: -1 },|1->0#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: summary.basisCents ?? 0, sign: -1 },|1->2#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: basisCents, sign: -1 },|1->0#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: basisCents, sign: -1 },|1->2#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: gainLossCents, sign: -1 },|1->0#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|{ value: gainLossCents, sign: -1 },|1->2#1"]:
    mathEntry("The sign is negative one. Changing its magnitude gives zero or negative two, both selecting the same subtraction branch as every sign other than positive one."),
  ["src/ai/native-pdf/native-pdf-statement.ts|verifyStatementTotals|(summary.summary.rowCount ?? 0) > 0 |||summary.summary.rowCount ?? 0->summary.summary.rowCount#1"]:
    mathEntry("An absent row count fails the positive comparison both as undefined and as zero."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2bUnrecap1250GainCents ?? 0) > 0 &&|row.box2bUnrecap1250GainCents ?? 0->row.box2bUnrecap1250GainCents#1"]:
    mathEntry("Missing or zero section 1250 gain cannot increase the sum beyond the already checked collectibles upper bound. Missing compares false to positive thresholds."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2bUnrecap1250GainCents ?? 0) > 0 &&|0->1#1"]:
    mathEntry("Missing or zero section 1250 gain cannot increase the sum beyond the already checked collectibles upper bound. Missing compares false to positive thresholds."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2bUnrecap1250GainCents ?? 0) > 0 &&|>->>=#1"]:
    mathEntry("Missing or zero section 1250 gain cannot increase the sum beyond the already checked collectibles upper bound. Missing compares false to positive thresholds."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2dCollectiblesGainCents ?? 0) > 0 &&|row.box2dCollectiblesGainCents ?? 0->row.box2dCollectiblesGainCents#1"]:
    mathEntry("Missing collectibles compare false to the positive threshold both as undefined and as zero."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2dCollectiblesGainCents ?? 0) <= row.box2aCapitalGainDistributionsCents|row.box2dCollectiblesGainCents ?? 0->row.box2dCollectiblesGainCents#1"]:
    mathEntry("The preceding positive collectibles test excludes absent amounts before this comparison."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|(row.box2dCollectiblesGainCents ?? 0) <= row.box2aCapitalGainDistributionsCents|0->1#1"]:
    mathEntry("The preceding positive collectibles test excludes absent amounts before this comparison."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|sumSafeCents([row.box2bUnrecap1250GainCents ?? 0, row.box2dCollectiblesGainCents ?? 0]),|row.box2bUnrecap1250GainCents ?? 0->row.box2bUnrecap1250GainCents#1"]:
    mathEntry("Both positive component guards have already succeeded, so neither component uses its fallback."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|sumSafeCents([row.box2bUnrecap1250GainCents ?? 0, row.box2dCollectiblesGainCents ?? 0]),|0->1#1"]:
    mathEntry("Both positive component guards have already succeeded, so neither component uses its fallback."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|sumSafeCents([row.box2bUnrecap1250GainCents ?? 0, row.box2dCollectiblesGainCents ?? 0]),|row.box2dCollectiblesGainCents ?? 0->row.box2dCollectiblesGainCents#1"]:
    mathEntry("Both positive component guards have already succeeded, so neither component uses its fallback."),
  ["src/pipeline/crossfoot.ts|crossfootBoxes|sumSafeCents([row.box2bUnrecap1250GainCents ?? 0, row.box2dCollectiblesGainCents ?? 0]),|0->1#2"]:
    mathEntry("Both positive component guards have already succeeded, so neither component uses its fallback."),
  ["src/pipeline/dedupe-info-returns.ts|form1099QDedupKey|f.beneficiaryIraContributionsCents ?? null,|f.beneficiaryIraContributionsCents ?? null->f.beneficiaryIraContributionsCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe-info-returns.ts|form1099SaDedupKey|f.box4FmvOnDateOfDeathCents ?? null,|f.box4FmvOnDateOfDeathCents ?? null->f.box4FmvOnDateOfDeathCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe-lots.ts|saleDateKey|return `${year}-${(month ?? \"\").padStart(2, \"0\")}-${(day ?? \"\").padStart(2, \"0\")}`;|month ?? \"\"->month#1"]:
    mathEntry("The successful date pattern requires both month and day captures to contain digits."),
  ["src/pipeline/dedupe-lots.ts|saleDateKey|return `${year}-${(month ?? \"\").padStart(2, \"0\")}-${(day ?? \"\").padStart(2, \"0\")}`;|day ?? \"\"->day#1"]:
    mathEntry("The successful date pattern requires both month and day captures to contain digits."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|for (let position = 0; position < pool.length; position++) {|<-><=#1"]:
    mathEntry("The additional iteration reads beyond the array and the missing-candidate guard skips it."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|if (!bucket) return -1;|1->2#1"]:
    mathEntry("All negative positions denote no match. Minimum selection ignores negative candidates and partitioning observes only their sign."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|if (!owners) return -1;|1->2#1"]:
    mathEntry("All negative positions denote no match. Minimum selection ignores negative candidates and partitioning observes only their sign."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|let best = -1;|1->2#1"]:
    mathEntry("All negative positions denote no match. Minimum selection ignores negative candidates and partitioning observes only their sign."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|owners.get(undefined)?.firstUnclaimed(account, claimed) ?? -1,|1->2#1"]:
    mathEntry("All negative positions denote no match. Minimum selection ignores negative candidates and partitioning observes only their sign."),
  ["src/pipeline/dedupe-lots.ts|dropMatchedByKey|owners.get(entry.owner)?.firstUnclaimed(account, claimed) ?? -1,|1->2#1"]:
    mathEntry("All negative positions denote no match. Minimum selection ignores negative candidates and partitioning observes only their sign."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|const structuredAccount = structuredAccounts?.get(lot) ?? lot.accountId;|structuredAccounts?.get(lot) ?? lot.accountId->structuredAccounts?.get(lot)#1"]:
    mathEntry("Without an override the original lot already contains its account. Copying that same field or retaining the lot gives identical keys and identity checks."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|accountless.set(bare, (accountless.get(bare) ?? 0) + 1);|0->1#1"]:
    mathEntry("Only positivity is queried. Both initial counts and both increments yield positive counts from the first insertion onward."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|accountless.set(bare, (accountless.get(bare) ?? 0) + 1);|1->2#1"]:
    mathEntry("Only positivity is queried. Both initial counts and both increments yield positive counts from the first insertion onward."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|const accountId = extractedAccounts?.get(lot) ?? lot.accountId;|extractedAccounts?.get(lot) ?? lot.accountId->extractedAccounts?.get(lot)#1"]:
    mathEntry("Without an override the original lot already contains its account. Copying that same field or retaining the lot gives identical keys and identity checks."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|if ((accountless.get(bare) ?? 0) > 0) ambiguous++;|accountless.get(bare) ?? 0->accountless.get(bare)#1"]:
    mathEntry("An absent key fails the positive comparison both as undefined and zero."),
  ["src/pipeline/dedupe-lots.ts|reconcileVerifiedExtractedLots|if ((accountless.get(bare) ?? 0) > 0) ambiguous++;|accountless.get(bare) ?? 0->accountless.get(bare)#2"]:
    mathEntry("An absent key fails the positive comparison both as undefined and zero."),
  ["src/pipeline/dedupe-lots.ts|reconcileTxfLots|if (occurrence < (lotKeyCounts.get(key) ?? 0)) dropped++;|lotKeyCounts.get(key) ?? 0->lotKeyCounts.get(key)#1"]:
    mathEntry("Nonnegative occurrence numbers are less than neither zero nor undefined. Present counts bypass the fallback."),
  ["src/pipeline/dedupe-lots.ts|reconcileTxfLots|for (const [key, count] of current) lotKeyCounts.set(key, Math.max(lotKeyCounts.get(key) ?? 0, count));|0->1#1"]:
    mathEntry("Every current entry records at least one occurrence. Taking its maximum with zero or one gives the same count."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.box2aTaxableAmountCents ?? null,|f.box2aTaxableAmountCents ?? null->f.box2aTaxableAmountCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.earlyDistributionExceptionCode ?? null,|f.earlyDistributionExceptionCode ?? null->f.earlyDistributionExceptionCode#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.isPublicSafetyEmployee ?? null,|f.isPublicSafetyEmployee ?? null->f.isPublicSafetyEmployee#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.publicSafetyYearsOfService ?? null,|f.publicSafetyYearsOfService ?? null->f.publicSafetyYearsOfService#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.retiredPublicSafetyOfficer ?? null,|f.retiredPublicSafetyOfficer ?? null->f.retiredPublicSafetyOfficer#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.publicSafetyHealthInsurancePremiumsCents ?? null,|f.publicSafetyHealthInsurancePremiumsCents ?? null->f.publicSafetyHealthInsurancePremiumsCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.priorHomebuyerExclusionUsedCents ?? null,|f.priorHomebuyerExclusionUsedCents ?? null->f.priorHomebuyerExclusionUsedCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.birthOrAdoptionChildCount ?? null,|f.birthOrAdoptionChildCount ?? null->f.birthOrAdoptionChildCount#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.qualifiedDisasterRecoveryDistribution ?? null,|f.qualifiedDisasterRecoveryDistribution ?? null->f.qualifiedDisasterRecoveryDistribution#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.disasterId?.trim() ?? null,|f.disasterId?.trim() ?? null->f.disasterId?.trim()#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.priorDisasterExclusionUsedCents ?? null,|f.priorDisasterExclusionUsedCents ?? null->f.priorDisasterExclusionUsedCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.electOutOfThreeYearDisasterSpread ?? null,|f.electOutOfThreeYearDisasterSpread ?? null->f.electOutOfThreeYearDisasterSpread#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.vestedPlanBalanceCents ?? null,|f.vestedPlanBalanceCents ?? null->f.vestedPlanBalanceCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.longTermCarePremiumsPaidCents ?? null,|f.longTermCarePremiumsPaidCents ?? null->f.longTermCarePremiumsPaidCents#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.recipientUnderAge59Half ?? null,|f.recipientUnderAge59Half ?? null->f.recipientUnderAge59Half#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099RFederalKey|f.disabilityBeforeMinimumRetirementAge ?? null,|f.disabilityBeforeMinimumRetirementAge ?? null->f.disabilityBeforeMinimumRetirementAge#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form1099MiscFederalKey|f.box6SubjectToSeTax ?? null,|f.box6SubjectToSeTax ?? null->f.box6SubjectToSeTax#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form3921DedupKey|canonicalIsoDate(f.dateGranted) ?? null,|canonicalIsoDate(f.dateGranted) ?? null->canonicalIsoDate(f.dateGranted)#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form3921DedupKey|canonicalIsoDate(f.dateExercised) ?? null,|canonicalIsoDate(f.dateExercised) ?? null->canonicalIsoDate(f.dateExercised)#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form3922DedupKey|f.dateGranted ?? null,|f.dateGranted ?? null->f.dateGranted#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form3922DedupKey|f.datePurchased ?? null,|f.datePurchased ?? null->f.datePurchased#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|form3922DedupKey|f.dateTitleTransferred ?? null,|f.dateTitleTransferred ?? null->f.dateTitleTransferred#1"]:
    mathEntry("JSON array serialization emits null for an undefined element as well as for explicit null. The key never observes the element before serialization."),
  ["src/pipeline/dedupe.ts|dedupeExtractedRecords|const sumLen = (lists: readonly (readonly unknown[])[]) => lists.reduce((n, list) => n + list.length, 0);|0->1#1"]:
    mathEntry("The same reduction computes input and output cardinalities. Adding one to both initial values cancels in their difference."),
  ["src/tax/core-engine.ts|calculateReturnWithState|niitAllocableStateTaxCents: ded.useItemized ? (ded.scheduleA?.niitAllocableStateTaxCents ?? 0) : 0,|ded.scheduleA?.niitAllocableStateTaxCents ?? 0->ded.scheduleA?.niitAllocableStateTaxCents#1"]:
    mathEntry("Net investment income normalizes an omitted allocable state tax to zero before applying the deduction limit."),
  ["src/tax/core-engine.ts|calculateReturnWithState|itemizedAfterSection68Cents: ded.useItemized ? (ded.scheduleA?.itemizedDeductionsCents ?? 0) : 0,|ded.scheduleA?.itemizedDeductionsCents ?? 0->ded.scheduleA?.itemizedDeductionsCents#1"]:
    mathEntry("The itemized total is defined for a computed Schedule A. With no Schedule A or standard deduction selection both allocable components are zero, so no cap can reduce them."),
  ["src/tax/core-engine.ts|calculateReturnWithState|itemizedAfterSection68Cents: ded.useItemized ? (ded.scheduleA?.itemizedDeductionsCents ?? 0) : 0,|0->1#1"]:
    mathEntry("The itemized total is defined for a computed Schedule A. With no Schedule A or standard deduction selection both allocable components are zero, so no cap can reduce them."),
  ["src/tax/core-engine.ts|calculateReturnWithState|itemizedAfterSection68Cents: ded.useItemized ? (ded.scheduleA?.itemizedDeductionsCents ?? 0) : 0,|0->1#2"]:
    mathEntry("The itemized total is defined for a computed Schedule A. With no Schedule A or standard deduction selection both allocable components are zero, so no cap can reduce them."),
  ["src/tax/core-engine.ts|calculateReturnWithState|otherAmtPreferencesCents: otherAmtPreferencesCentsFor(input, math, reconciledOilGas?.totalAmtPreferenceCents ?? 0),|reconciledOilGas?.totalAmtPreferenceCents ?? 0->reconciledOilGas?.totalAmtPreferenceCents#1"]:
    mathEntry("The oil and gas argument of otherAmtPreferencesCentsFor independently defaults to zero."),
  ["src/tax/core-engine.ts|calculateReturnWithState|independentProducerExcessIdcCents: reconciledOilGas?.independentProducerExcessIdcCents ?? 0,|reconciledOilGas?.independentProducerExcessIdcCents ?? 0->reconciledOilGas?.independentProducerExcessIdcCents#1"]:
    mathEntry("The independent producer preference cap normalizes missing excess drilling costs to zero before line rounding."),
  ["src/tax/core-engine.ts|calculateReturnWithState|otherTaxesCents: ded.scheduleA?.otherTaxesCents ?? 0,|ded.scheduleA?.otherTaxesCents ?? 0->ded.scheduleA?.otherTaxesCents#1"]:
    mathEntry("The itemized AMT add-back independently defaults other taxes to zero. The standard branch ignores this field."),
  ["src/tax/core-engine.ts|calculateReturnWithState|section68ReductionCents: ded.useItemized ? ded.section68ReductionCents : 0,|0->1#1"]:
    mathEntry("Only the standard deduction branch changes. It adds back the deduction directly without reading the section 68 reduction."),
  ["src/tax/core-engine.ts|calculateReturnWithState|childEarnedIncomeCents: form8615Eval?.earnedIncomeCents ?? 0,|form8615Eval?.earnedIncomeCents ?? 0->form8615Eval?.earnedIncomeCents#1"]:
    mathEntry("A Form 8615 evaluation always supplies earned income. Without that evaluation the child exemption cap is disabled, so no fallback is consumed."),
  ["src/tax/core-engine.ts|calculateReturnWithState|childEarnedIncomeCents: form8615Eval?.earnedIncomeCents ?? 0,|0->1#1"]:
    mathEntry("A Form 8615 evaluation always supplies earned income. Without that evaluation the child exemption cap is disabled, so no fallback is consumed."),
  ["src/tax/core-engine.ts|calculateReturnWithState|form2555StackingCents: calculateForm2555(input, params, math)?.stackingCents ?? 0,|calculateForm2555(input, params, math)?.stackingCents ?? 0->calculateForm2555(input, params, math)?.stackingCents#1"]:
    mathEntry("Tentative Form 6251 defaults an omitted foreign-income stack to zero before rounding."),
  ["src/tax/core-engine.ts|calculateReturnWithState|adj.form461?.excessBusinessLossCents ?? 0,|adj.form461?.excessBusinessLossCents ?? 0->adj.form461?.excessBusinessLossCents#1"]:
    mathEntry("Adjusted income always includes the mandatory Form 461 result with a numeric excess business loss, even when filing the worksheet is unnecessary."),
  ["src/tax/core-engine.ts|calculateReturnWithState|adj.form461?.excessBusinessLossCents ?? 0,|0->1#1"]:
    mathEntry("Adjusted income always includes the mandatory Form 461 result with a numeric excess business loss, even when filing the worksheet is unnecessary."),
};
