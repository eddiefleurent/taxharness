import { isNonNullObject } from "../tax/core/guards.js";
import { isSummaryRow, knownOwnerOf, normalizedRecipientOf } from "./multi-account-summary.js";
import type {
  RecordAccountIds,
  RecordDocIdSets,
  RecordDocIds,
  RecordIdentities,
  RecordLifecycleLike,
  RecordMergeLineage,
  RecordOwners,
  RecordSummaryFlags,
} from "./types.js";

export type AdditionalStateRow = { state: string; withheldCents: number; incomeCents?: number | undefined };
export type AdditionalStateTuple = readonly [state: string, withheldCents: number, incomeCents: number];

export interface StateLocalSnapshot {
  state: string;
  stateWages?: number;
  stateWithheld: number;
  additionalStates: readonly AdditionalStateTuple[];
  locals?: readonly number[];
  locality?: string;
}

export interface CopySupersessionWork {
  entriesIndexed: number;
  coveringChecks: number;
  disjointBucketChecks: number;
  disjointPeerChecks: number;
}

export interface CopySupersessionOptions<T extends object> {
  identities?: RecordIdentities;
  docIds?: RecordDocIds;
  docIdSets?: RecordDocIdSets;
  accountIds?: RecordAccountIds;
  recordOwners?: RecordOwners;
  lifecycles?: RecordLifecycleLike;
  summaryFlags?: RecordSummaryFlags;
  mergeLineage?: RecordMergeLineage;
  ownerOf?: (record: T) => string;
  work?: CopySupersessionWork;
}

export interface IndexedEntry<T extends object> {
  origIdx: number;
  slotIdx: number;
  record: T;
  docs: Set<string>;
  account: string;
  owner: string;
  metaOwner: string;
  federalKey: string;
  partitionKey: string;
  stateLocal: StateLocalSnapshot;
  isSummary: boolean;
  lifecycle: { lifecycle: string; recipient?: string | null } | undefined;
  recipient: string;
  isAmbiguous: boolean;
  stateListLen: number;
  uniqueStates: readonly string[];
  stateSig: string;
  inBuckets: boolean;
}

export function getOrSet<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

function textProp(record: object, keys: readonly string[]): string {
  if (!isNonNullObject(record)) return "";
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim().toLowerCase();
  }
  return "";
}

function docSetOf(record: object, docIds?: RecordDocIds, docIdSets?: RecordDocIdSets): Set<string> {
  const merged = docIdSets?.get(record);
  if (merged && merged.size > 0) return new Set([...merged].map((d) => d.trim().toLowerCase()).filter((d) => d !== ""));
  const single = docIds?.get(record)?.trim().toLowerCase() || textProp(record, ["sourceDocId", "docId", "documentId"]);
  return single ? new Set([single]) : new Set();
}

const accountOf = (record: object, accountIds?: RecordAccountIds): string =>
  accountIds?.get(record)?.trim().toLowerCase() || textProp(record, ["accountLast4"]);

export const compatibleText = (left: string, right: string): boolean => left === "" || right === "" || left === right;

export function lifecyclesCompatible(left: { lifecycle: string } | undefined, right: { lifecycle: string } | undefined): boolean {
  const lifeA = left?.lifecycle;
  const lifeB = right?.lifecycle;
  return (lifeA === "corrected") === (lifeB === "corrected") && (!lifeA || !lifeB || lifeA === lifeB);
}

function localsMergeable(left: StateLocalSnapshot, right: StateLocalSnapshot): boolean {
  const a = left.locals ?? [];
  const b = right.locals ?? [];
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const leftVal = a[i] ?? 0;
    const rightVal = b[i] ?? 0;
    if (leftVal !== 0 && rightVal !== 0 && leftVal !== rightVal) return false;
  }
  return true;
}

function stateStatsOf(snapshot: StateLocalSnapshot): { stateListLen: number; uniqueStates: string[]; stateSig: string } {
  let stateListLen = 0;
  const uniqueSet = new Set<string>();
  if (snapshot.state !== "") {
    stateListLen += 1;
    uniqueSet.add(snapshot.state);
  }
  for (const row of snapshot.additionalStates) {
    if (row[0] !== "") {
      stateListLen += 1;
      uniqueSet.add(row[0]);
    }
  }
  const uniqueStates = [...uniqueSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { stateListLen, uniqueStates, stateSig: uniqueStates.join("\0") };
}

export function buildIndexedEntry<T extends object>(
  record: T,
  origIdx: number,
  slotIdx: number,
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  options: CopySupersessionOptions<T>,
): IndexedEntry<T> {
  const { docIds, docIdSets, accountIds, recordOwners, lifecycles, summaryFlags, ownerOf } = options;
  const owner = ownerOf ? ownerOf(record) : knownOwnerOf(record, recordOwners);
  const metaOwner = knownOwnerOf(record, recordOwners);
  const federalKey = federalKeyOf(record);
  const stateLocal = stateLocalOf(record);
  const { stateListLen, uniqueStates, stateSig } = stateStatsOf(stateLocal);
  return {
    origIdx,
    slotIdx,
    record,
    docs: docSetOf(record, docIds, docIdSets),
    account: accountOf(record, accountIds),
    owner,
    metaOwner,
    federalKey,
    partitionKey: JSON.stringify([federalKey, owner, metaOwner]),
    stateLocal,
    isSummary: isSummaryRow(record, summaryFlags),
    lifecycle: lifecycles?.get(record),
    recipient: normalizedRecipientOf(record, lifecycles),
    isAmbiguous: false,
    stateListLen,
    uniqueStates,
    stateSig,
    inBuckets: false,
  };
}

export function partitionEntries<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  options: CopySupersessionOptions<T>,
): { entries: IndexedEntry<T>[]; partitions: Map<string, IndexedEntry<T>[]> } {
  const entries: IndexedEntry<T>[] = [];
  const partitions = new Map<string, IndexedEntry<T>[]>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (options.work) options.work.entriesIndexed += 1;
    const entry = buildIndexedEntry(record, i, 0, federalKeyOf, stateLocalOf, options);
    entries.push(entry);
    if (entry.docs.size === 0) continue;
    const bucket = getOrSet(partitions, entry.partitionKey, () => []);
    entry.slotIdx = bucket.length;
    bucket.push(entry);
  }
  return { entries, partitions };
}

interface SigBucket<T extends object> {
  states: readonly string[];
  all: IndexedEntry<T>[];
  byAccount: Map<string, IndexedEntry<T>[]>;
}

function lowerBound<T extends object>(arr: readonly IndexedEntry<T>[], minSlotIdx: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = arr[mid];
    if (item && item.slotIdx < minSlotIdx) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function insertSorted<T extends object>(arr: IndexedEntry<T>[], entry: IndexedEntry<T>): void {
  const pos = lowerBound(arr, entry.slotIdx);
  if (pos === arr.length) arr.push(entry);
  else arr.splice(pos, 0, entry);
}

function removeSorted<T extends object>(arr: IndexedEntry<T>[], slotIdx: number): void {
  const pos = lowerBound(arr, slotIdx);
  if (pos < arr.length && arr[pos]?.slotIdx === slotIdx) {
    if (pos === 0) arr.shift();
    else arr.splice(pos, 1);
  }
}

function statesDisjoint(left: readonly string[], right: readonly string[]): boolean {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i];
    const b = right[j];
    if (a === undefined || b === undefined) break;
    if (a === b) return false;
    if (a < b) i += 1;
    else j += 1;
  }
  return true;
}

export class DisjointStateBucketIndex<T extends object> {
  private readonly byDoc = new Map<string, Map<string, SigBucket<T>>>();

  constructor(private readonly work?: CopySupersessionWork) {}

  add(entry: IndexedEntry<T>): void {
    if (entry.inBuckets) return;
    entry.inBuckets = true;
    for (const docId of entry.docs) {
      const sigMap = getOrSet(this.byDoc, docId, () => new Map());
      const bucket = getOrSet(sigMap, entry.stateSig, () => ({ states: entry.uniqueStates, all: [], byAccount: new Map() }));
      insertSorted(bucket.all, entry);
      insertSorted(
        getOrSet(bucket.byAccount, entry.account, () => []),
        entry,
      );
    }
  }

  remove(entry: IndexedEntry<T>): void {
    if (!entry.inBuckets) return;
    entry.inBuckets = false;
    for (const docId of entry.docs) {
      const sigMap = this.byDoc.get(docId);
      const bucket = sigMap?.get(entry.stateSig);
      if (!sigMap || !bucket) continue;
      removeSorted(bucket.all, entry.slotIdx);
      const accList = bucket.byAccount.get(entry.account);
      if (accList) {
        removeSorted(accList, entry.slotIdx);
        if (accList.length === 0) bucket.byAccount.delete(entry.account);
      }
      if (bucket.all.length === 0) sigMap.delete(entry.stateSig);
      if (sigMap.size === 0) this.byDoc.delete(docId);
    }
  }

  findBestDisjointPeer(left: IndexedEntry<T>): IndexedEntry<T> | undefined {
    return this.findPeer(left, left.slotIdx + 1, Number.POSITIVE_INFINITY, (states) => left.stateListLen + states.length <= 5);
  }

  findEarliestLeftPeer(right: IndexedEntry<T>, beforeSlotIdx: number): IndexedEntry<T> | undefined {
    const limit = Math.min(beforeSlotIdx, right.slotIdx);
    return this.findPeer(right, 0, limit, (_, left) => left.stateListLen + right.uniqueStates.length <= 5);
  }

  private findPeer(
    probe: IndexedEntry<T>,
    fromSlotIdx: number,
    toSlotIdx: number,
    fits: (bucketStates: readonly string[], candidate: IndexedEntry<T>) => boolean,
  ): IndexedEntry<T> | undefined {
    let best: IndexedEntry<T> | undefined;
    const scanList = (states: readonly string[], list: readonly IndexedEntry<T>[] | undefined): void => {
      if (!list || list.length === 0) return;
      for (let i = lowerBound(list, fromSlotIdx); i < list.length; i++) {
        const other = list[i];
        if (!other) continue;
        if (this.work) this.work.disjointPeerChecks += 1;
        if (other.slotIdx >= (best?.slotIdx ?? toSlotIdx)) break;
        if (!fits(states, other) || !lifecyclesCompatible(probe.lifecycle, other.lifecycle)) continue;
        if (!compatibleText(probe.recipient, other.recipient) || !compatibleText(probe.account, other.account)) continue;
        if (!localsMergeable(probe.stateLocal, other.stateLocal)) continue;
        best = other;
        break;
      }
    };
    for (const docId of probe.docs) {
      const sigMap = this.byDoc.get(docId);
      if (!sigMap) continue;
      for (const bucket of sigMap.values()) {
        if (this.work) this.work.disjointBucketChecks += 1;
        if (!statesDisjoint(probe.uniqueStates, bucket.states)) continue;
        if (probe.account === "") {
          scanList(bucket.states, bucket.all);
        } else {
          scanList(bucket.states, bucket.byAccount.get(probe.account));
          scanList(bucket.states, bucket.byAccount.get(""));
        }
      }
    }
    return best;
  }
}
