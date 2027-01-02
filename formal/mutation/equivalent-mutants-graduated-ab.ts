import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

const W2 = "src/tax/core/w2-local-withholding.ts";
const F1040 = "src/tax/form-1040-balance.ts";
const M8962 = "src/tax/form-8962-merge.ts";
const HC = "src/tax/household-credits.ts";
const HP = "src/tax/holding-period.ts";
const CVM = "src/tax/carryover-vintage-merge.ts";
const CLE = "src/tax/carryover-ledger-entries.ts";
const CL = "src/tax/carryover-ledger.ts";

const ISO_DIGITS = "if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0 || y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) {";
const DATE_RANGE = "if (year < 100 || month < 1 || month > 12 || day < 1 || day > maxDayInMonth(year, month)) {";
const FAST_ISO = "if (trimmed.length === 10 && trimmed.charCodeAt(4) === 45 && trimmed.charCodeAt(7) === 45) {";
const DATE_KEY = `${HP}|inferHoldingPeriod|const dateKey = (year: number, month: number, day: number) => year * 10_000 + month * 100 + day;`;
const VINT_EQ = `${CVM}|vintagesEqual|if (!left || !right || left.basket !== right.basket || left.taxYear !== right.taxYear || left.amountCents !== right.amountCents) {`;
const REC_EMPTY = `${CLE}|reconcileAggregateCategory|if (exRows.length === 0 || inRows.length === 0) return { handled: false, next: merged, conflicts: 0, overflow: 0 };`;
const REC_FALL = `${CLE}|reconcileAggregateCategory|return { handled: false, next: merged, conflicts: 0, overflow: 0 };`;

export const EQUIVALENT_MUTANTS_GRADUATED_AB: Readonly<Record<string, EquivalenceEntry>> = {
  [`${W2}|resolveW2NyLocalWithholding|const dedicated = w2[dedicatedField] ?? 0;|w2[dedicatedField] ?? 0->w2[dedicatedField]#1`]:
    mathEntry("dedicated is only read in `dedicated > 0` guards; in JS undefined > 0 is false, identical to 0 > 0"),
  [`${F1040}|form1040BalanceLines|const estimatedCents = f.form2210?.estimatedPenaltyCents ?? 0;|f.form2210?.estimatedPenaltyCents ?? 0->f.form2210?.estimatedPenaltyCents#1`]:
    mathEntry("estimatedCents is only read in `estimatedCents > 0`; in JS undefined > 0 is false, identical to 0 > 0"),
  [`${F1040}|form1040BalanceLines|const penaltyCents = estimatedCents > 0 && !letIrsCalculatePenalty ? whole(estimatedCents) : 0;|>->>=#1`]:
    mathEntry("when estimatedCents is 0, whole(0) === 0, matching the fallback branch"),

  [`${M8962}|mergeForm8962|const next = incoming.months[i] ?? ZERO_MONTH;|incoming.months[i] ?? ZERO_MONTH->incoming.months[i]#1`]:
    mathEntry("isZeroMonth(undefined) is true, so missing incoming months take the exact same push(existing) branch as ZERO_MONTH"),

  [`${HC}|evaluateForm8962Credits|input.form8962.months && input.form8962.months.length > 0|>->>=#1`]:
    mathEntry("Form8962Input schema forbids setting both months and annual; when months is empty, annual is undefined and both branches yield 0"),
  [`${HC}|evaluateForm8962Credits|: (input.form8962.annual?.aptcCents ?? 0);|input.form8962.annual?.aptcCents ?? 0->input.form8962.annual?.aptcCents#1`]:
    mathEntry("aptcCents is only tested with `aptcCents > 0`; in JS undefined > 0 is false, matching 0 > 0"),

  [`${HP}|DAYS_IN_MONTH|const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];|0->1#1`]:
    mathEntry("maxDayInMonth is only called after month < 1 || month > 12 rejects month 0"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|<-><=#1`]: mathEntry("every valid date has year >= 100 and month/day >= 1, so the bitwise OR of digits is strictly positive"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|0->1#1`]: mathEntry("every valid date has year >= 100 and month/day >= 1, so the bitwise OR of digits is at least 1"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|>->>=#5`]: mathEntry("m0 >= 2 already fails month > 12 in the subsequent range check"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|9->8#5`]: mathEntry("m0 >= 2 already fails month > 12 in the subsequent range check"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|9->10#5`]: mathEntry("m0 >= 2 already fails month > 12 in the subsequent range check"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|>->>=#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth in the subsequent range check"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|9->8#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth in the subsequent range check"),
  [`${HP}|parseIso10Parts|${ISO_DIGITS}|9->10#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth in the subsequent range check"),
  [`${HP}|parseIso10Parts|${DATE_RANGE}|1->0#1`]: mathEntry("month === 0 also fails day > maxDayInMonth(year, 0) since DAYS_IN_MONTH[0] === 0 and day >= 1"),
  [`${HP}|parseDateSlow|const usYear = us[3] ?? "";|us[3] ?? ""->us[3]#1`]: mathEntry("US_DATE regex unconditionally captures group 3"),
  [`${HP}|parseDateSlow|${DATE_RANGE}|1->0#1`]: mathEntry("month === 0 also fails day > maxDayInMonth(year, 0) for all day >= 1"),
  [`${HP}|parseDate|${FAST_ISO}|4->3#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow which parses the exact same ISO grammar; charCode 45 at index 3 fails digit check in parseIso10Parts"),
  [`${HP}|parseDate|${FAST_ISO}|4->5#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 5 fails digit check in parseIso10Parts"),
  [`${HP}|parseDate|${FAST_ISO}|7->6#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 6 fails digit check in parseIso10Parts"),
  [`${HP}|parseDate|${FAST_ISO}|7->8#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 8 fails digit check in parseIso10Parts"),
  [`${HP}|dayNumber|${FAST_ISO}|4->3#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 3 fails digit check"),
  [`${HP}|dayNumber|${FAST_ISO}|4->5#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 5 fails digit check"),
  [`${HP}|dayNumber|${FAST_ISO}|7->6#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 6 fails digit check"),
  [`${HP}|dayNumber|${FAST_ISO}|7->8#1`]: mathEntry("ISO-10 fast path falls back to parseDateSlow; charCode 45 at index 8 fails digit check"),
  [`${HP}|dayNumber|${ISO_DIGITS}|<-><=#1`]: mathEntry("every valid date has bitwise OR of digits >= 1"),
  [`${HP}|dayNumber|${ISO_DIGITS}|0->1#1`]: mathEntry("every valid date has bitwise OR of digits >= 1"),
  [`${HP}|dayNumber|${ISO_DIGITS}|>->>=#5`]: mathEntry("m0 >= 2 already fails month > 12"),
  [`${HP}|dayNumber|${ISO_DIGITS}|9->8#5`]: mathEntry("m0 >= 2 already fails month > 12"),
  [`${HP}|dayNumber|${ISO_DIGITS}|9->10#5`]: mathEntry("m0 >= 2 already fails month > 12"),
  [`${HP}|dayNumber|${ISO_DIGITS}|>->>=#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth"),
  [`${HP}|dayNumber|${ISO_DIGITS}|9->8#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth"),
  [`${HP}|dayNumber|${ISO_DIGITS}|9->10#7`]: mathEntry("d0 >= 4 already fails day > maxDayInMonth"),
  [`${HP}|dayNumber|${DATE_RANGE}|1->0#1`]: mathEntry("month === 0 also fails day > maxDayInMonth(year, 0) for all day >= 1"),
  [`${DATE_KEY}|10_000->9999#1`]: mathEntry("for month in 1..12 and day in 1..31, any year radix > 12*100+31 = 1231 preserves lexicographical order"),
  [`${DATE_KEY}|10_000->10001#1`]: mathEntry("for month in 1..12 and day in 1..31, any year radix > 1231 preserves lexicographical order"),
  [`${DATE_KEY}|100->99#1`]: mathEntry("for day in 1..31, any month radix > 31 (with year radix > 12*R_m+31) preserves lexicographical order"),
  [`${DATE_KEY}|100->101#1`]: mathEntry("for day in 1..31, any month radix > 31 (with year radix > 12*R_m+31) preserves lexicographical order"),

  [`${CVM}|basketScalarCents|if (basket === "passive") return scalars.priorForeignTaxCreditCarryforwardCents ?? 0;|scalars.priorForeignTaxCreditCarryforwardCents ?? 0->scalars.priorForeignTaxCreditCarryforwardCents#1`]:
    mathEntry("basketScalarCents is only tested with `> 0`; in JS undefined > 0 is false, matching 0 > 0"),
  [`${CVM}|basketScalarCents|if (basket === "general") return scalars.priorForeignGeneralTaxCreditCarryforwardCents ?? 0;|scalars.priorForeignGeneralTaxCreditCarryforwardCents ?? 0->scalars.priorForeignGeneralTaxCreditCarryforwardCents#1`]:
    mathEntry("basketScalarCents is only tested with `> 0`; in JS undefined > 0 is false, matching 0 > 0"),
  [`${CVM}|basketScalarCents|return scalars.priorForeignBranchTaxCreditCarryforwardCents ?? 0;|scalars.priorForeignBranchTaxCreditCarryforwardCents ?? 0->scalars.priorForeignBranchTaxCreditCarryforwardCents#1`]:
    mathEntry("basketScalarCents is only tested with `> 0`; in JS undefined > 0 is false, matching 0 > 0"),
  [`${VINT_EQ}|||->&&#1`]: mathEntry("a.length === b.length and i < a.length guarantees left and right are both defined objects"),
  [`${VINT_EQ}|||->&&#2`]: mathEntry("a.length === b.length and i < a.length guarantees left and right are both defined objects"),
  [`${VINT_EQ}|||->&&#3`]: mathEntry("!right is always false, and basket inequality is only observable when taxYear or amountCents differs in same-length merge output"),
  [`${CVM}|consolidateGroup|if (group.rows.length <= 1) return group;|<=-><#1`]:
    mathEntry("consolidating a 1-row group sums its single row and returns an identically valued group"),
  [`${CVM}|consolidateGroup|if (group.rows.length <= 1) return group;|1->0#1`]:
    mathEntry("consolidating a 1-row group sums its single row and returns an identically valued group"),
  [`${CVM}|pruneExpiredExistingGroups|.sort((a, b) => a.group.taxYear - b.group.taxYear || a.index - b.index);|-->+#2`]:
    mathEntry("expired is constructed in strictly ascending index order, so a positive tie-breaker preserves ascending index order identically"),
  [`${CVM}|mergeForeignTaxCreditVintages|if (overflowForActive > 0 && activeNew.length > 0) {|>->>=#1`]:
    mathEntry("when overflowForActive === 0, pruneExpiredExistingGroups breaks immediately on `freed >= neededSlots` (0 >= 0) and returns groups unchanged"),
  [`${CVM}|mergeDatedFtcLedgerRows|if (!sample || sample.originYear === undefined) continue;|||->&&#1`]:
    mathEntry("groupRows is always non-empty, so sample = groupRows[0] is always defined"),

  [`${CLE}|carryRowIdentity|row.originYear ?? null,|row.originYear ?? null->row.originYear#1`]:
    mathEntry("JSON.stringify serializes undefined array elements identically to null"),
  [`${CLE}|carryRowIdentity|row.source ?? null,|row.source ?? null->row.source#1`]:
    mathEntry("JSON.stringify serializes undefined array elements identically to null"),
  [`${CLE}|carryRowIdentity|row.lossCategory ?? null,|row.lossCategory ?? null->row.lossCategory#1`]:
    mathEntry("JSON.stringify serializes undefined array elements identically to null"),
  [`${CLE}|carryRowIdentity|row.kind === "wash" ? (row.wash?.acquisitionId ?? null) : null,|row.wash?.acquisitionId ?? null->row.wash?.acquisitionId#1`]:
    mathEntry("JSON.stringify serializes undefined array elements identically to null"),
  [`${CLE}|carryRowIdentity|row.kind === "wash" ? (row.wash?.lossLotId ?? null) : null,|row.wash?.lossLotId ?? null->row.wash?.lossLotId#1`]:
    mathEntry("JSON.stringify serializes undefined array elements identically to null"),
  [`${CLE}|carryRowsListEqual|if (!left || !right || !carryRowsEqual(left, right)) return false;|||->&&#1`]:
    mathEntry("a.length === b.length and i < a.length guarantees left and right are both defined CarryRow objects"),
  [`${CLE}|replacePredicateRows|let insertAt = -1;|1->2#1`]:
    mathEntry("insertAt is only tested with `insertAt < 0`, so -2 and -1 are identical sentinel values"),
  [`${CLE}|replacePredicateRows|const available = kept.length >= MAX_LEDGER_ENTRIES ? 0 : MAX_LEDGER_ENTRIES - kept.length;|>=->>#1`]:
    mathEntry("when kept.length === MAX_LEDGER_ENTRIES, MAX_LEDGER_ENTRIES - kept.length === 0, matching the true branch"),
  [`${CLE}|mergeKeyedSubset|let exactIndex = -1;|1->2#1`]:
    mathEntry("exactIndex is only tested with `exactIndex < 0` / `exactIndex >= 0`, so -2 and -1 are identical sentinels"),
  [`${CLE}|mergeKeyedSubset|for (let i = 0; i < keys.length; i++) {|<-><=#1`]:
    mathEntry("at i === keys.length, keys[i] is undefined which never equals the string key"),
  [`${REC_EMPTY}|0->1#3`]: mathEntry("when handled is false, callers ignore conflicts and overflow"),
  [`${REC_EMPTY}|0->1#4`]: mathEntry("when handled is false, callers ignore conflicts and overflow"),
  [`${REC_FALL}|0->1#1`]: mathEntry("when handled is false, callers ignore conflicts and overflow"),
  [`${REC_FALL}|0->1#2`]: mathEntry("when handled is false, callers ignore conflicts and overflow"),
  [`${CLE}|mergeCarryoverLedgerEntries|const filteredIncoming = clearedKinds.size > 0 ? incoming.filter((entry) => !clearedKinds.has(entry.kind)) : incoming;|>->>=#1`]:
    mathEntry("when clearedKinds is empty, filtering by !clearedKinds.has(entry.kind) returns an identical array"),
  [`${CLE}|mergeCarryoverLedgerEntries|false,|false->true#1`]:
    mathEntry("for passive rows, row.kind === 'passive' !== 'charityCash', so the cross-kind charityCash check is always false"),
  [`${CLE}|mergeCarryoverLedgerEntries|let exactIndex = -1;|1->2#1`]:
    mathEntry("exactIndex is only tested with `exactIndex < 0` / `exactIndex >= 0`, so -2 and -1 are identical sentinels"),
  [`${CLE}|mergeCarryoverLedgerEntries|for (let i = 0; i < initialLength; i++) {|<-><=#1`]:
    mathEntry("at i === initialLength, initialKeys[i] is undefined which never equals the string key"),
  [`${CLE}|mergeCarryoverLedgerEntries|if (!current || !carryRowsEqual(current, row)) merged[exactIndex] = structuredClone(row);|!current->current#1`]:
    mathEntry("overwriting an equal row with structuredClone(row) produces a value-identical merged array and unchanged `changed` flag"),

  [`${CL}|transferForeign|if (current > 0) keep({ basket, taxYear: input.taxYear, amountCents: current });|>->>=#1`]:
    mathEntry("keep() guards on `if (amountCents)`, so calling keep() with current === 0 is a no-op"),
};
