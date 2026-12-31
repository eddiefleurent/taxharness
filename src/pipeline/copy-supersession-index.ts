import { isNonNullObject } from "../tax/core/guards.js";
import {
  type AdditionalStateRow,
  type AdditionalStateTuple,
  type CopySupersessionOptions,
  type CopySupersessionWork,
  getOrSet,
  type IndexedEntry,
  lifecycleInsertSlots,
  lifecycleQuerySlots,
  SlotOrderedList,
  type StateLocalSnapshot,
  textInsertSlots,
  textQuerySlots,
} from "./copy-supersession-buckets.js";
import { isSummaryRow, knownOwnerOf, normalizedRecipientOf } from "./multi-account-summary.js";
import type { RecordAccountIds, RecordDocIdSets, RecordDocIds } from "./types.js";

export {
  type AdditionalStateRow,
  type AdditionalStateTuple,
  type CopySupersessionOptions,
  type CopySupersessionWork,
  getOrSet,
  type IndexedEntry,
  type StateLocalSnapshot,
};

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

function nonZeroLocalIndices(locals: readonly number[] | undefined): number[] {
  const indices: number[] = [];
  if (!locals) return indices;
  for (let i = 0; i < locals.length; i++) {
    if ((locals[i] ?? 0) !== 0) indices.push(i);
  }
  return indices;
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
  const localIndices = nonZeroLocalIndices(stateLocal.locals);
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
    localIndices,
    localMask: localIndices.join(","),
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

interface LocalMaskBucket<T extends object> {
  indices: readonly number[];
  all: SlotOrderedList<T>;
  byIndexVal: Map<number, Map<number, SlotOrderedList<T>>>;
  byFullSig: Map<string, SlotOrderedList<T>>;
}

interface MetaBucket<T extends object> {
  byLocalMask: Map<string, LocalMaskBucket<T>>;
}

interface SigBucket<T extends object> {
  states: readonly string[];
  cappedLen: number;
  byMeta: Map<string, MetaBucket<T>>;
}

function localSigOf(locals: readonly number[] | undefined, indices: readonly number[]): string {
  const parts: number[] = [];
  for (const idx of indices) parts.push(locals?.[idx] ?? 0);
  return parts.join("\0");
}

function addToLocalBucket<T extends object>(meta: MetaBucket<T>, entry: IndexedEntry<T>): void {
  const bucket = getOrSet(meta.byLocalMask, entry.localMask, () => ({
    indices: entry.localIndices,
    all: new SlotOrderedList<T>(),
    byIndexVal: new Map(),
    byFullSig: new Map(),
  }));
  bucket.all.insert(entry);
  const locals = entry.stateLocal.locals;
  for (const idx of bucket.indices) {
    const val = locals?.[idx] ?? 0;
    const valMap = getOrSet(bucket.byIndexVal, idx, () => new Map());
    getOrSet(valMap, val, () => new SlotOrderedList<T>()).insert(entry);
  }
  if (bucket.indices.length >= 2) {
    getOrSet(bucket.byFullSig, localSigOf(locals, bucket.indices), () => new SlotOrderedList<T>()).insert(entry);
  }
}

function removeFromLocalBucket<T extends object>(meta: MetaBucket<T>, entry: IndexedEntry<T>): void {
  const bucket = meta.byLocalMask.get(entry.localMask);
  if (!bucket) return;
  bucket.all.remove(entry.slotIdx);
  const locals = entry.stateLocal.locals;
  for (const idx of bucket.indices) {
    const val = locals?.[idx] ?? 0;
    const valMap = bucket.byIndexVal.get(idx);
    const list = valMap?.get(val);
    if (list) {
      list.remove(entry.slotIdx);
      if (list.size === 0) valMap?.delete(val);
    }
    if (valMap && valMap.size === 0) bucket.byIndexVal.delete(idx);
  }
  if (bucket.indices.length >= 2) {
    const sig = localSigOf(locals, bucket.indices);
    const list = bucket.byFullSig.get(sig);
    if (list) {
      list.remove(entry.slotIdx);
      if (list.size === 0) bucket.byFullSig.delete(sig);
    }
  }
  if (bucket.all.size === 0) meta.byLocalMask.delete(entry.localMask);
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
    const cappedLen = Math.min(entry.stateListLen, 5);
    const sigKey = `${entry.stateSig}\0${cappedLen}`;
    const lifeSlots = lifecycleInsertSlots(entry.lifecycle);
    const accSlots = textInsertSlots(entry.account);
    const recSlots = textInsertSlots(entry.recipient);
    for (const docId of entry.docs) {
      const sigMap = getOrSet(this.byDoc, docId, () => new Map());
      const sigBucket = getOrSet(sigMap, sigKey, () => ({ states: entry.uniqueStates, cappedLen, byMeta: new Map() }));
      for (const ls of lifeSlots) {
        for (const as of accSlots) {
          for (const rs of recSlots) {
            const meta = getOrSet(sigBucket.byMeta, `${ls}\0${as}\0${rs}`, () => ({ byLocalMask: new Map() }));
            addToLocalBucket(meta, entry);
          }
        }
      }
    }
  }

  remove(entry: IndexedEntry<T>): void {
    if (!entry.inBuckets) return;
    entry.inBuckets = false;
    const sigKey = `${entry.stateSig}\0${Math.min(entry.stateListLen, 5)}`;
    const lifeSlots = lifecycleInsertSlots(entry.lifecycle);
    const accSlots = textInsertSlots(entry.account);
    const recSlots = textInsertSlots(entry.recipient);
    for (const docId of entry.docs) {
      const sigMap = this.byDoc.get(docId);
      const sigBucket = sigMap?.get(sigKey);
      if (!sigMap || !sigBucket) continue;
      for (const ls of lifeSlots) {
        for (const as of accSlots) {
          for (const rs of recSlots) {
            const metaKey = `${ls}\0${as}\0${rs}`;
            const meta = sigBucket.byMeta.get(metaKey);
            if (!meta) continue;
            removeFromLocalBucket(meta, entry);
            if (meta.byLocalMask.size === 0) sigBucket.byMeta.delete(metaKey);
          }
        }
      }
      if (sigBucket.byMeta.size === 0) sigMap.delete(sigKey);
      if (sigMap.size === 0) this.byDoc.delete(docId);
    }
  }

  findBestDisjointPeer(left: IndexedEntry<T>): IndexedEntry<T> | undefined {
    return this.findPeer(left, left.slotIdx + 1, Number.POSITIVE_INFINITY, (bucket) => left.stateListLen + bucket.states.length <= 5);
  }

  findEarliestLeftPeer(right: IndexedEntry<T>, beforeSlotIdx: number): IndexedEntry<T> | undefined {
    const limit = Math.min(beforeSlotIdx, right.slotIdx);
    return this.findPeer(right, 0, limit, (bucket) => bucket.cappedLen + right.uniqueStates.length <= 5);
  }

  private findPeer(
    probe: IndexedEntry<T>,
    fromSlotIdx: number,
    toSlotIdx: number,
    fitsBucket: (bucket: SigBucket<T>) => boolean,
  ): IndexedEntry<T> | undefined {
    let best: IndexedEntry<T> | undefined;
    const probeLocals = probe.stateLocal.locals ?? [];
    const lifeSlots = lifecycleQuerySlots(probe.lifecycle);
    const accSlots = textQuerySlots(probe.account);
    const recSlots = textQuerySlots(probe.recipient);

    const checkListFirst = (list: SlotOrderedList<T> | undefined): void => {
      if (!list || list.size === 0) return;
      const cand = list.firstAtOrAfter(fromSlotIdx, best?.slotIdx ?? toSlotIdx);
      if (!cand) return;
      if (this.work) this.work.disjointPeerChecks += 1;
      best = cand;
    };

    const scanMeta = (meta: MetaBucket<T>): void => {
      for (const maskBucket of meta.byLocalMask.values()) {
        if (maskBucket.indices.length === 0 || probe.localIndices.length === 0) {
          checkListFirst(maskBucket.all);
          continue;
        }
        const overlap: number[] = [];
        for (const idx of maskBucket.indices) {
          if ((probeLocals[idx] ?? 0) !== 0) overlap.push(idx);
        }
        if (overlap.length === 0) {
          checkListFirst(maskBucket.all);
        } else if (overlap.length === 1) {
          const idx = overlap[0] ?? 0;
          checkListFirst(maskBucket.byIndexVal.get(idx)?.get(probeLocals[idx] ?? 0));
        } else if (overlap.length === maskBucket.indices.length) {
          checkListFirst(maskBucket.byFullSig.get(localSigOf(probeLocals, maskBucket.indices)));
        } else {
          let smallest: SlotOrderedList<T> | undefined;
          for (const idx of overlap) {
            const list = maskBucket.byIndexVal.get(idx)?.get(probeLocals[idx] ?? 0);
            if (!list || list.size === 0) {
              smallest = undefined;
              break;
            }
            if (!smallest || list.size < smallest.size) smallest = list;
          }
          if (!smallest) continue;
          smallest.forEachFrom(fromSlotIdx, best?.slotIdx ?? toSlotIdx, (other) => {
            if (this.work) this.work.disjointPeerChecks += 1;
            if (!localsMergeable(probe.stateLocal, other.stateLocal)) return false;
            best = other;
            return true;
          });
        }
      }
    };

    for (const docId of probe.docs) {
      const sigMap = this.byDoc.get(docId);
      if (!sigMap) continue;
      for (const sigBucket of sigMap.values()) {
        if (this.work) this.work.disjointBucketChecks += 1;
        if (!fitsBucket(sigBucket) || !statesDisjoint(probe.uniqueStates, sigBucket.states)) continue;
        for (const ls of lifeSlots) {
          for (const as of accSlots) {
            for (const rs of recSlots) {
              const meta = sigBucket.byMeta.get(`${ls}\0${as}\0${rs}`);
              if (meta) scanMeta(meta);
            }
          }
        }
      }
    }
    return best;
  }
}
