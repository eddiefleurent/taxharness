import { type CarryoverMergeConflictPolicy, isFtcCarryKind, mergeDatedFtcLedgerRows } from "./carryover-vintage-merge.js";
import type { CarryKind, CarryoverLedger, CarryRow } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";

export const MAX_LEDGER_ENTRIES = 12_000;

export const CHARITY_AGGREGATE_CONFLICT_WARNING =
  "Imported charitable contribution carryover total differs from existing detailed ledger rows. Existing dated and categorized rows were kept for review.";
export const PASSIVE_AGGREGATE_CONFLICT_WARNING =
  "Imported passive activity loss carryover total differs from existing detailed ledger rows. Existing activity-level rows were kept for review.";
const LEDGER_KEY_CONFLICT_WARNING =
  "Conflicting carryover ledger entries were kept from the existing return. Verify which prior-year carryover ledger is correct.";
export const LEDGER_SCALAR_CONFLICT_WARNING =
  "Conflicting carryover ledger entries did not match the retained carryforward balance and were not added. Verify carryover balances before filing.";
export const LEDGER_ENTRY_LIMIT_WARNING =
  "Carryover ledger reached the maximum entry limit; some incoming rows were not added. Verify carryover balances before filing.";

const SCALAR_LEDGER_KINDS: ReadonlyArray<readonly [CarryKind, (draft: Partial<TaxReturnInputDraft>) => number | undefined]> = [
  ["shortTerm", (d) => d.priorShortTermLossCarryforwardCents],
  ["longTerm", (d) => d.priorLongTermLossCarryforwardCents],
  ["qbi", (d) => d.priorQbiLossCarryforwardCents],
  ["sstb", (d) => d.priorQbiSstbLossCarryforwardCents],
  ["amt", (d) => d.priorYearAmtCreditCents],
  ["ira", (d) => d.form8606?.priorBasisCents],
  ["spouseIra", (d) => d.spouseForm8606?.priorBasisCents],
  ["passive", (d) => d.priorYearNonActivePassiveLossCents],
];

const SINGLE_SCALAR_KINDS: ReadonlySet<CarryKind> = new Set(["shortTerm", "longTerm", "qbi", "sstb", "amt", "ira", "spouseIra"]);

function isCharityKind(kind: CarryKind): boolean {
  return kind === "charityCash" || kind === "charityNonCash" || kind === "charityConservation";
}

function isDetailedRow(row: CarryRow): boolean {
  return row.originYear !== undefined || row.source !== undefined;
}

function carryRowIdentity(row: CarryRow): string {
  return JSON.stringify([
    row.kind,
    row.originYear ?? null,
    row.source ?? null,
    row.lossCategory ?? null,
    row.kind === "wash" ? (row.wash?.acquisitionId ?? null) : null,
    row.kind === "wash" ? (row.wash?.lossLotId ?? null) : null,
  ]);
}

function carryRowsEqual(a: CarryRow, b: CarryRow): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function carryRowsListEqual(a: readonly CarryRow[], b: readonly CarryRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || !carryRowsEqual(left, right)) return false;
  }
  return true;
}

function sumRowCents(rows: readonly CarryRow[]): number {
  return sumSafeCents(rows.map((entry) => entry.amountCents));
}

export function pushUniqueWarning(list: string[], message: string): void {
  if (!list.includes(message)) list.push(message);
}

function replacePredicateRows(
  merged: CarryRow[],
  predicate: (entry: CarryRow) => boolean,
  replacement: readonly CarryRow[],
): { next: CarryRow[]; overflow: number } {
  const kept: CarryRow[] = [];
  let insertAt = -1;
  for (const row of merged) {
    if (predicate(row)) {
      if (insertAt < 0) insertAt = kept.length;
    } else {
      kept.push(row);
    }
  }
  if (insertAt < 0) insertAt = kept.length;
  const available = kept.length >= MAX_LEDGER_ENTRIES ? 0 : MAX_LEDGER_ENTRIES - kept.length;
  const inserted = replacement.slice(0, available).map((row) => structuredClone(row));
  kept.splice(insertAt, 0, ...inserted);
  return { next: kept, overflow: replacement.length - inserted.length };
}

function appendBounded(merged: CarryRow[], rows: readonly CarryRow[]): number {
  let overflow = 0;
  for (const row of rows) {
    if (merged.length < MAX_LEDGER_ENTRIES) merged.push(structuredClone(row));
    else overflow += 1;
  }
  return overflow;
}

function mergeKeyedSubset(
  existingRows: readonly CarryRow[],
  incomingRows: readonly CarryRow[],
): { added: CarryRow[]; keyConflicts: number } {
  const keys = existingRows.map(carryRowIdentity);
  const claimed = new Set<number>();
  const added: CarryRow[] = [];
  let keyConflicts = 0;
  for (const row of incomingRows) {
    const key = carryRowIdentity(row);
    let exactIndex = -1;
    for (let i = 0; i < keys.length; i++) {
      if (!claimed.has(i) && keys[i] === key) {
        exactIndex = i;
        break;
      }
    }
    if (exactIndex >= 0) {
      claimed.add(exactIndex);
      const current = existingRows[exactIndex];
      if (current && !carryRowsEqual(current, row)) keyConflicts += 1;
    } else {
      added.push(row);
    }
  }
  return { added, keyConflicts };
}

interface MergeLedgerEntriesOptions {
  policy: CarryoverMergeConflictPolicy;
  clearedKinds?: ReadonlySet<CarryKind>;
  reconcileAggregates?: boolean;
  retainedScalars?: Partial<TaxReturnInputDraft>;
}

interface MergeLedgerEntriesResult {
  entries: CarryRow[];
  warnings: string[];
  changed: boolean;
  conflicts: number;
  clearedFromIncoming: boolean;
  overflowed: boolean;
}

interface AggregateReconcileOutcome {
  handled: boolean;
  next: CarryRow[];
  conflicts: number;
  overflow: number;
}

function reconcileAggregateCategory(
  merged: CarryRow[],
  incoming: readonly CarryRow[],
  matches: (entry: CarryRow) => boolean,
  isCrossKindAggregate: boolean,
  policy: CarryoverMergeConflictPolicy,
  conflictWarning: string,
  warnings: string[],
): AggregateReconcileOutcome {
  const exRows = merged.filter(matches);
  const inRows = incoming.filter(matches);
  if (exRows.length === 0 || inRows.length === 0) return { handled: false, next: merged, conflicts: 0, overflow: 0 };
  const exDetailed = exRows.some(isDetailedRow);
  const inDetailed = inRows.some(isDetailedRow);
  const exTotal = sumRowCents(exRows);
  const inTotal = sumRowCents(inRows);

  if (
    (exDetailed && !inDetailed) ||
    (isCrossKindAggregate &&
      !exDetailed &&
      !inDetailed &&
      exRows.some((row) => row.kind !== "charityCash") &&
      inRows.every((row) => row.kind === "charityCash"))
  ) {
    if (exTotal !== inTotal) {
      pushUniqueWarning(warnings, conflictWarning);
      return { handled: true, next: merged, conflicts: policy === "keep_existing" ? 1 : 0, overflow: 0 };
    }
    return { handled: true, next: merged, conflicts: 0, overflow: 0 };
  }

  if (!exDetailed && inDetailed) {
    if (policy === "overwrite_incoming" || exTotal === inTotal) {
      const replaced = replacePredicateRows(merged, matches, inRows);
      return { handled: true, next: replaced.next, conflicts: replaced.overflow, overflow: replaced.overflow };
    }
    pushUniqueWarning(warnings, conflictWarning);
    return { handled: true, next: merged, conflicts: 1, overflow: 0 };
  }

  return { handled: false, next: merged, conflicts: 0, overflow: 0 };
}

export function mergeCarryoverLedgerEntries(
  existing: readonly CarryRow[],
  incoming: readonly CarryRow[],
  options: MergeLedgerEntriesOptions,
): MergeLedgerEntriesResult {
  const clearedKinds = options.clearedKinds ?? new Set<CarryKind>();
  let merged: CarryRow[] = existing.filter((entry) => !clearedKinds.has(entry.kind)).map((entry) => structuredClone(entry));
  const filteredIncoming = clearedKinds.size > 0 ? incoming.filter((entry) => !clearedKinds.has(entry.kind)) : incoming;
  const clearedFromIncoming = filteredIncoming.length !== incoming.length;
  const warnings: string[] = [];
  const handledKinds = new Set<CarryKind>();
  let keyConflicts = 0;
  let scalarConflicts = 0;
  let aggregateConflicts = 0;
  let overflowCount = 0;

  if (options.reconcileAggregates) {
    const charity = reconcileAggregateCategory(
      merged,
      filteredIncoming,
      (entry) => isCharityKind(entry.kind),
      true,
      options.policy,
      CHARITY_AGGREGATE_CONFLICT_WARNING,
      warnings,
    );
    if (charity.handled) {
      merged = charity.next;
      aggregateConflicts += charity.conflicts;
      overflowCount += charity.overflow;
      handledKinds.add("charityCash");
      handledKinds.add("charityNonCash");
      handledKinds.add("charityConservation");
    }
    const passive = reconcileAggregateCategory(
      merged,
      filteredIncoming,
      (entry) => entry.kind === "passive",
      false,
      options.policy,
      PASSIVE_AGGREGATE_CONFLICT_WARNING,
      warnings,
    );
    if (passive.handled) {
      merged = passive.next;
      aggregateConflicts += passive.conflicts;
      overflowCount += passive.overflow;
      handledKinds.add("passive");
    }
  }

  for (const [kind, readScalar] of SCALAR_LEDGER_KINDS) {
    if (handledKinds.has(kind)) continue;
    const inRows = filteredIncoming.filter((row) => row.kind === kind);
    if (inRows.length === 0) continue;
    const exRows = merged.filter((row) => row.kind === kind);
    const retainedAmount = options.retainedScalars ? readScalar(options.retainedScalars) : undefined;
    const hasRetained = retainedAmount !== undefined && retainedAmount > 0;
    const isSingleScalar = SINGLE_SCALAR_KINDS.has(kind);

    if (options.policy === "overwrite_incoming" && isSingleScalar) {
      const replaced = replacePredicateRows(merged, (row) => row.kind === kind, inRows);
      merged = replaced.next;
      overflowCount += replaced.overflow;
      handledKinds.add(kind);
      continue;
    }

    if (options.policy === "keep_existing" && hasRetained) {
      const exTotal = sumRowCents(exRows);
      const inTotal = sumRowCents(inRows);
      if (exRows.length === 0) {
        if (inTotal === retainedAmount) overflowCount += appendBounded(merged, inRows);
        else scalarConflicts += 1;
      } else {
        const subset = mergeKeyedSubset(exRows, inRows);
        if (subset.added.length === 0) {
          keyConflicts += subset.keyConflicts;
        } else {
          const combinedTotal = sumSafeCents([exTotal, sumRowCents(subset.added)]);
          if (subset.keyConflicts === 0 && combinedTotal === retainedAmount) {
            overflowCount += appendBounded(merged, subset.added);
          } else if (inTotal !== retainedAmount || exTotal !== retainedAmount || subset.keyConflicts > 0) {
            scalarConflicts += 1;
          }
        }
      }
      handledKinds.add(kind);
      continue;
    }

    if (options.policy === "keep_existing" && !hasRetained && isSingleScalar && exRows.length > 0) {
      if (exRows.some(isDetailedRow) !== inRows.some(isDetailedRow)) {
        if (sumRowCents(exRows) !== sumRowCents(inRows)) keyConflicts += 1;
        handledKinds.add(kind);
      }
    }
  }

  const ftcResult = mergeDatedFtcLedgerRows(merged, filteredIncoming, options.policy, appendBounded, replacePredicateRows);
  merged = ftcResult.next;
  keyConflicts += ftcResult.keyConflicts;
  overflowCount += ftcResult.overflow;

  const initialLength = merged.length;
  const existingKeys = merged.map(carryRowIdentity);
  const claimed = new Set<number>();
  for (const row of filteredIncoming) {
    if (handledKinds.has(row.kind)) continue;
    if (isFtcCarryKind(row.kind) && row.originYear !== undefined) continue;
    const key = carryRowIdentity(row);
    let exactIndex = -1;
    for (let i = 0; i < initialLength; i++) {
      if (!claimed.has(i) && existingKeys[i] === key) {
        exactIndex = i;
        break;
      }
    }
    if (exactIndex >= 0) {
      claimed.add(exactIndex);
      const current = merged[exactIndex];
      if (options.policy === "overwrite_incoming") {
        if (!current || !carryRowsEqual(current, row)) merged[exactIndex] = structuredClone(row);
      } else if (current && !carryRowsEqual(current, row)) {
        keyConflicts += 1;
      }
      continue;
    }
    if (merged.length < MAX_LEDGER_ENTRIES) merged.push(structuredClone(row));
    else overflowCount += 1;
  }

  if (keyConflicts > 0) pushUniqueWarning(warnings, LEDGER_KEY_CONFLICT_WARNING);
  if (scalarConflicts > 0) pushUniqueWarning(warnings, LEDGER_SCALAR_CONFLICT_WARNING);
  if (overflowCount > 0) pushUniqueWarning(warnings, LEDGER_ENTRY_LIMIT_WARNING);
  const conflicts = keyConflicts + scalarConflicts + aggregateConflicts + overflowCount;
  const changed = !carryRowsListEqual(existing, merged);
  return { entries: merged, warnings, changed, conflicts, clearedFromIncoming, overflowed: overflowCount > 0 };
}

interface ReconcileLedgerResult {
  ledger: CarryoverLedger;
  conflictingKinds: CarryKind[];
}

export function reconcileLedgerAgainstScalars(ledger: CarryoverLedger, retained: Partial<TaxReturnInputDraft>): ReconcileLedgerResult {
  const conflicting = new Set<CarryKind>();
  for (const [kind, readScalar] of SCALAR_LEDGER_KINDS) {
    const retainedAmount = readScalar(retained);
    if (retainedAmount === undefined || retainedAmount <= 0) continue;
    const rows = ledger.entries.filter((entry) => entry.kind === kind);
    if (rows.length === 0) continue;
    if (sumRowCents(rows) !== retainedAmount) conflicting.add(kind);
  }
  if (conflicting.size === 0) return { ledger, conflictingKinds: [] };
  return {
    ledger: { ...ledger, entries: ledger.entries.filter((entry) => !conflicting.has(entry.kind)) },
    conflictingKinds: [...conflicting],
  };
}
