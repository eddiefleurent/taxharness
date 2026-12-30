import { computePartitionAmbiguity, MutableAmbiguityIndex } from "./copy-supersession-ambiguity.js";
import {
  type AdditionalStateRow,
  type AdditionalStateTuple,
  buildIndexedEntry,
  type CopySupersessionOptions,
  type CopySupersessionWork,
  compatibleText,
  DisjointStateBucketIndex,
  getOrSet,
  type IndexedEntry,
  lifecyclesCompatible,
  partitionEntries,
  type StateLocalSnapshot,
} from "./copy-supersession-index.js";
import type { RecordMergeLineage } from "./types.js";

export type { CopySupersessionOptions, CopySupersessionWork, StateLocalSnapshot };

export const normState = (state?: string): string => (state ?? "").trim().toUpperCase();

const byState = (a: AdditionalStateTuple, b: AdditionalStateTuple): number =>
  a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2];

export const sortedAdditionalStates = (rows?: readonly AdditionalStateRow[]): AdditionalStateTuple[] =>
  (rows ?? []).map((entry) => [normState(entry.state), entry.withheldCents, entry.incomeCents ?? 0] as const).sort(byState);

function additionalStateRowCovers(rich: AdditionalStateTuple, sub: AdditionalStateTuple): boolean {
  return rich[0] === sub[0] && (sub[1] === 0 || sub[1] === rich[1]) && (sub[2] === 0 || sub[2] === rich[2]);
}

function coversAdditionalStates(rich: readonly AdditionalStateTuple[], sub: readonly AdditionalStateTuple[]): boolean {
  if (sub.length === 0) return true;
  if (sub.length > rich.length) return false;
  const used = new Array<boolean>(rich.length).fill(false);
  const match = (subIndex: number): boolean => {
    if (subIndex === sub.length) return true;
    const target = sub[subIndex];
    if (!target) return true;
    for (let richIndex = 0; richIndex < rich.length; richIndex++) {
      if (used[richIndex]) continue;
      const candidate = rich[richIndex];
      if (!candidate || !additionalStateRowCovers(candidate, target)) continue;
      used[richIndex] = true;
      if (match(subIndex + 1)) return true;
      used[richIndex] = false;
    }
    return false;
  };
  return match(0);
}

export function coversStateLocal(rich: StateLocalSnapshot, sub: StateLocalSnapshot): boolean {
  if (sub.state !== "" && sub.state !== rich.state) return false;
  if ((sub.stateWages ?? 0) !== 0 && (sub.stateWages ?? 0) !== (rich.stateWages ?? 0)) return false;
  if (sub.stateWithheld !== 0 && sub.stateWithheld !== rich.stateWithheld) return false;
  if (!coversAdditionalStates(rich.additionalStates, sub.additionalStates)) return false;
  const subLocals = sub.locals ?? [];
  const richLocals = rich.locals ?? [];
  if (!subLocals.every((value, index) => value === 0 || value === (richLocals[index] ?? 0))) return false;
  return (sub.locality ?? "") === "" || sub.locality === (rich.locality ?? "");
}

export function stateLocalWeight(snapshot: StateLocalSnapshot): number {
  let score = 0;
  if (snapshot.state !== "") score += 1;
  if ((snapshot.stateWages ?? 0) !== 0) score += 1;
  if (snapshot.stateWithheld !== 0) score += 1;
  for (const row of snapshot.additionalStates) {
    score += 1;
    if (row[1] !== 0) score += 1;
    if (row[2] !== 0) score += 1;
  }
  for (const local of snapshot.locals ?? []) {
    if (local !== 0) score += 1;
  }
  if ((snapshot.locality ?? "") !== "") score += 1;
  return score;
}

interface DocSupersessionBuckets<T extends object> {
  all: IndexedEntry<T>[];
  byState: Map<string, IndexedEntry<T>[]>;
  byWithheld: Map<number, IndexedEntry<T>[]>;
  byExact: Map<string, IndexedEntry<T>[]>;
}

class SupersessionIndex<T extends object> {
  private readonly byDoc = new Map<string, DocSupersessionBuckets<T>>();

  constructor(private readonly work?: CopySupersessionWork) {}

  insert(entry: IndexedEntry<T>): void {
    const { state, stateWithheld } = entry.stateLocal;
    for (const docId of entry.docs) {
      const bucket = getOrSet(this.byDoc, docId, () => ({ all: [], byState: new Map(), byWithheld: new Map(), byExact: new Map() }));
      bucket.all.push(entry);
      if (state !== "") getOrSet(bucket.byState, state, () => []).push(entry);
      if (stateWithheld !== 0) getOrSet(bucket.byWithheld, stateWithheld, () => []).push(entry);
      if (state !== "" && stateWithheld !== 0) getOrSet(bucket.byExact, `${state}\0${stateWithheld}`, () => []).push(entry);
    }
  }

  hasCoveringPeer(entry: IndexedEntry<T>): boolean {
    const { state, stateWithheld } = entry.stateLocal;
    for (const docId of entry.docs) {
      const bucket = this.byDoc.get(docId);
      if (!bucket) continue;
      const candidates =
        state !== "" && stateWithheld !== 0
          ? bucket.byExact.get(`${state}\0${stateWithheld}`)
          : state !== ""
            ? bucket.byState.get(state)
            : stateWithheld !== 0
              ? bucket.byWithheld.get(stateWithheld)
              : bucket.all;
      if (!candidates) continue;
      for (const other of candidates) {
        if (this.work) this.work.coveringChecks += 1;
        if (other.isSummary && !entry.isSummary) continue;
        if (!lifecyclesCompatible(other.lifecycle, entry.lifecycle)) continue;
        if (!compatibleText(other.recipient, entry.recipient) || !compatibleText(other.account, entry.account)) continue;
        if (coversStateLocal(other.stateLocal, entry.stateLocal)) return true;
      }
    }
    return false;
  }
}

const isMergeableEntry = <T extends object>(entry: IndexedEntry<T>): boolean =>
  !entry.isSummary && !entry.isAmbiguous && entry.uniqueStates.length > 0 && entry.uniqueStates.length <= 4;

function isAtLeastAsRestrictive<T extends object>(prev: IndexedEntry<T>, next: IndexedEntry<T>): boolean {
  for (const docId of next.docs) {
    if (!prev.docs.has(docId)) return false;
  }
  if (prev.account !== "" && next.account !== prev.account) return false;
  if (prev.recipient !== "" && next.recipient !== prev.recipient) return false;
  const prevLife = prev.lifecycle?.lifecycle || "";
  const nextLife = next.lifecycle?.lifecycle || "";
  if (prevLife !== "" && nextLife !== prevLife) return false;
  if (prevLife === "" && nextLife === "corrected") return false;
  const nextStates = new Set(next.uniqueStates);
  for (const state of prev.uniqueStates) {
    if (!nextStates.has(state)) return false;
  }
  const prevLocals = prev.stateLocal.locals ?? [];
  const nextLocals = next.stateLocal.locals ?? [];
  for (let i = 0; i < prevLocals.length; i++) {
    const val = prevLocals[i] ?? 0;
    if (val !== 0 && (nextLocals[i] ?? 0) !== val) return false;
  }
  return true;
}

export function supersedeSameDocCopies<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  options: CopySupersessionOptions<T> = {},
): T[] {
  if (records.length < 2) return [...records];
  const { entries, partitions } = partitionEntries(records, federalKeyOf, stateLocalOf, options);
  const dropped = new Array<boolean>(entries.length).fill(false);
  for (const partition of partitions.values()) {
    if (partition.length < 2) continue;
    computePartitionAmbiguity(partition);
    const byWeight = new Map<number, IndexedEntry<T>[]>();
    for (const entry of partition) {
      if (entry.isAmbiguous) continue;
      const weight = stateLocalWeight(entry.stateLocal);
      const group = byWeight.get(weight);
      if (group) group.push(entry);
      else byWeight.set(weight, [entry]);
    }
    if (byWeight.size < 2) continue;
    const weights = [...byWeight.keys()].sort((a, b) => b - a);
    const index = new SupersessionIndex<T>(options.work);
    for (const weight of weights) {
      const group = byWeight.get(weight);
      if (!group) continue;
      for (const entry of group) {
        if (index.hasCoveringPeer(entry)) dropped[entry.origIdx] = true;
      }
      for (const entry of group) index.insert(entry);
    }
  }
  const kept: T[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry && !dropped[i]) kept.push(entry.record);
  }
  return kept;
}

export function mergeLineageAncestors(record: object, mergeLineage?: RecordMergeLineage): object[] {
  if (!mergeLineage) return [record];
  const visited = new Set<object>();
  const ancestors: object[] = [];
  const visit = (node: object): void => {
    if (visited.has(node)) return;
    visited.add(node);
    const parents = mergeLineage.get(node);
    if (!parents || parents.length === 0) {
      ancestors.push(node);
      return;
    }
    for (const parent of parents) visit(parent);
  };
  visit(record);
  return ancestors;
}

function transferRecordMetadata<T extends object>(target: T, sources: readonly T[], options: CopySupersessionOptions<T>): void {
  const { identities, docIds, docIdSets, accountIds, recordOwners, lifecycles, summaryFlags } = options;
  const copyValue = <V>(map: WeakMap<object, V> | undefined): void => {
    if (!map || map.has(target)) return;
    for (const source of sources) {
      const value = map.get(source);
      if (value !== undefined) {
        map.set(target, value);
        return;
      }
    }
  };
  copyValue(identities);
  copyValue(docIds);
  copyValue(accountIds);
  copyValue(recordOwners);
  copyValue(lifecycles);
  copyValue(summaryFlags);
  if (docIdSets && !docIdSets.has(target)) {
    const merged = new Set<string>();
    for (const source of sources) {
      for (const docId of docIdSets.get(source) ?? []) merged.add(docId);
    }
    if (merged.size > 0) docIdSets.set(target, merged);
  }
}

export function mergeSameDocDisjointStates<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  merge: (primary: T, secondary: T) => T,
  options: CopySupersessionOptions<T> = {},
): T[] {
  if (records.length < 2) return [...records];
  const { partitions } = partitionEntries(records, federalKeyOf, stateLocalOf, options);
  const output: Array<T | undefined> = [...records];
  for (const [partitionKey, partition] of partitions) {
    if (partition.length < 2) continue;
    const ambIndex = new MutableAmbiguityIndex<T>();
    const bucketIndex = new DisjointStateBucketIndex<T>(options.work);
    const slots: Array<IndexedEntry<T> | undefined> = [...partition];
    for (const entry of partition) ambIndex.add(entry);
    for (const entry of partition) {
      entry.isAmbiguous = ambIndex.isAmbiguous(entry);
      if (isMergeableEntry(entry)) bucketIndex.add(entry);
    }
    let cursor = 0;
    while (cursor < slots.length) {
      const left = slots[cursor];
      if (!left?.inBuckets || left.stateListLen >= 5) {
        cursor += 1;
        continue;
      }
      const right = bucketIndex.findBestDisjointPeer(left);
      if (!right) {
        cursor += 1;
        continue;
      }
      const merged = merge(left.record, right.record);
      if (options.mergeLineage && merged !== left.record && merged !== right.record) {
        options.mergeLineage.set(merged, [left.record, right.record]);
      }
      transferRecordMetadata(merged, [left.record, right.record], options);
      bucketIndex.remove(left);
      bucketIndex.remove(right);
      ambIndex.remove(left);
      ambIndex.remove(right);
      slots[right.slotIdx] = undefined;
      output[right.origIdx] = undefined;
      const mergedEntry = buildIndexedEntry(merged, left.origIdx, left.slotIdx, federalKeyOf, stateLocalOf, options);
      slots[left.slotIdx] = mergedEntry;
      output[left.origIdx] = merged;
      const samePartition = mergedEntry.partitionKey === partitionKey && mergedEntry.docs.size > 0;
      if (samePartition) ambIndex.add(mergedEntry);
      const newlyEligible: IndexedEntry<T>[] = [];
      if (left.account !== "" || right.account !== "" || (samePartition && mergedEntry.account !== "")) {
        const touchedDocs = new Set<string>(left.docs);
        for (const docId of right.docs) touchedDocs.add(docId);
        if (samePartition) {
          for (const docId of mergedEntry.docs) touchedDocs.add(docId);
        }
        for (const affected of ambIndex.affectedEmptyEntries(touchedDocs)) {
          if (affected === mergedEntry) continue;
          const nowAmb = ambIndex.isAmbiguous(affected);
          if (affected.isAmbiguous === nowAmb) continue;
          affected.isAmbiguous = nowAmb;
          if (nowAmb) {
            bucketIndex.remove(affected);
          } else if (isMergeableEntry(affected)) {
            bucketIndex.add(affected);
            newlyEligible.push(affected);
          }
        }
      }
      if (samePartition) {
        mergedEntry.isAmbiguous = ambIndex.isAmbiguous(mergedEntry);
        if (isMergeableEntry(mergedEntry)) bucketIndex.add(mergedEntry);
      }
      if (mergedEntry.inBuckets && !isAtLeastAsRestrictive(left, mergedEntry)) newlyEligible.push(mergedEntry);
      for (const entry of newlyEligible) {
        cursor = Math.min(cursor, entry.slotIdx);
        cursor = bucketIndex.findEarliestLeftPeer(entry, cursor)?.slotIdx ?? cursor;
      }
    }
  }
  const kept: T[] = [];
  for (const record of output) {
    if (record !== undefined) kept.push(record);
  }
  return kept;
}

function mergeDisjointStateRecord<T extends object>(
  first: T,
  second: T,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  sourceOf: (record: T) => StateRowSource,
): T {
  const [primary, secondary] =
    stateLocalWeight(stateLocalOf(second)) > stateLocalWeight(stateLocalOf(first)) ? [second, first] : [first, second];
  return Object.assign({}, primary, { additionalStates: mergeAdditionalStates(sourceOf(primary), sourceOf(secondary)) });
}

export function reconcileSameDocCopies<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  sourceOf: (record: T) => StateRowSource,
  options: CopySupersessionOptions<T> = {},
): T[] {
  return mergeSameDocDisjointStates(
    supersedeSameDocCopies(records, federalKeyOf, stateLocalOf, options),
    federalKeyOf,
    stateLocalOf,
    (primary, secondary) => mergeDisjointStateRecord(primary, secondary, stateLocalOf, sourceOf),
    options,
  );
}

export const mergeAdditionalStates = (primary: StateRowSource, secondary: StateRowSource): AdditionalStateRow[] =>
  [
    ...(primary.additionalStates ?? []),
    ...(secondary.state.trim() === ""
      ? []
      : [{ state: secondary.state, withheldCents: secondary.withheldCents, incomeCents: secondary.incomeCents }]),
    ...(secondary.additionalStates ?? []),
  ].sort((a, b) =>
    byState([normState(a.state), a.withheldCents, a.incomeCents ?? 0], [normState(b.state), b.withheldCents, b.incomeCents ?? 0]),
  );

interface StateRowSource {
  state: string;
  withheldCents: number;
  incomeCents?: number | undefined;
  additionalStates?: readonly AdditionalStateRow[] | undefined;
}
