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
  ambiguityChecks?: number;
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
  localIndices: readonly number[];
  localMask: string;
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

export function textInsertSlots(value: string): readonly string[] {
  return value === "" ? ["E:"] : ["W", `E:${value}`];
}

export function textQuerySlots(value: string): readonly string[] {
  return value === "" ? ["W", "E:"] : [`E:${value}`, "E:"];
}

export function lifecycleInsertSlots(lifecycle: { lifecycle: string } | undefined): readonly string[] {
  const life = lifecycle?.lifecycle || "";
  if (life === "corrected") return ["E:corrected"];
  return life === "" ? ["E:"] : ["W", `E:${life}`];
}

export function lifecycleQuerySlots(lifecycle: { lifecycle: string } | undefined): readonly string[] {
  const life = lifecycle?.lifecycle || "";
  if (life === "corrected") return ["E:corrected"];
  return life === "" ? ["W", "E:"] : [`E:${life}`, "E:"];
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

export class SlotOrderedList<T extends object> {
  private readonly chunks: IndexedEntry<T>[][] = [];
  private count = 0;

  get size(): number {
    return this.count;
  }

  insert(entry: IndexedEntry<T>): void {
    const slotIdx = entry.slotIdx;
    if (this.chunks.length === 0) {
      this.chunks.push([entry]);
      this.count = 1;
      return;
    }
    let ci = this.findChunk(slotIdx);
    if (ci === this.chunks.length) ci -= 1;
    const chunk = this.chunks[ci];
    if (!chunk) return;
    const pos = lowerBound(chunk, slotIdx);
    if (pos === chunk.length) chunk.push(entry);
    else chunk.splice(pos, 0, entry);
    this.count += 1;
    if (chunk.length > 128) {
      const right = chunk.splice(64);
      this.chunks.splice(ci + 1, 0, right);
    }
  }

  remove(slotIdx: number): void {
    const ci = this.findChunk(slotIdx);
    if (ci === this.chunks.length) return;
    const chunk = this.chunks[ci];
    if (!chunk) return;
    const pos = lowerBound(chunk, slotIdx);
    if (pos < chunk.length && chunk[pos]?.slotIdx === slotIdx) {
      chunk.splice(pos, 1);
      this.count -= 1;
      if (chunk.length === 0) this.chunks.splice(ci, 1);
    }
  }

  firstAtOrAfter(minSlotIdx: number, maxSlotIdx: number): IndexedEntry<T> | undefined {
    const ci = this.findChunk(minSlotIdx);
    if (ci === this.chunks.length) return undefined;
    const chunk = this.chunks[ci];
    if (!chunk) return undefined;
    const pos = lowerBound(chunk, minSlotIdx);
    const item = chunk[pos];
    return item && item.slotIdx < maxSlotIdx ? item : undefined;
  }

  forEachFrom(minSlotIdx: number, maxSlotIdx: number, visit: (entry: IndexedEntry<T>) => boolean): void {
    let ci = this.findChunk(minSlotIdx);
    if (ci === this.chunks.length) return;
    let chunk = this.chunks[ci];
    if (!chunk) return;
    let pos = lowerBound(chunk, minSlotIdx);
    for (;;) {
      while (pos < chunk.length) {
        const item = chunk[pos];
        if (!item || item.slotIdx >= maxSlotIdx) return;
        if (visit(item)) return;
        pos += 1;
      }
      ci += 1;
      if (ci >= this.chunks.length) return;
      chunk = this.chunks[ci];
      if (!chunk) return;
      pos = 0;
    }
  }

  private findChunk(slotIdx: number): number {
    let lo = 0;
    let hi = this.chunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const chunk = this.chunks[mid];
      const last = chunk?.[chunk.length - 1];
      if (last && last.slotIdx < slotIdx) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

interface SupersessionBucket<T extends object> {
  all: IndexedEntry<T>[];
  byState: Map<string, IndexedEntry<T>[]>;
  byStateWages: Map<number, IndexedEntry<T>[]>;
  byWithheld: Map<number, IndexedEntry<T>[]>;
  byExact: Map<string, IndexedEntry<T>[]>;
  byLocality: Map<string, IndexedEntry<T>[]>;
  byLocal: Map<string, IndexedEntry<T>[]>;
  byAddState: Map<string, IndexedEntry<T>[]>;
}

function createSupersessionBucket<T extends object>(): SupersessionBucket<T> {
  return {
    all: [],
    byState: new Map(),
    byStateWages: new Map(),
    byWithheld: new Map(),
    byExact: new Map(),
    byLocality: new Map(),
    byLocal: new Map(),
    byAddState: new Map(),
  };
}

function addStateInsertKeys(snapshot: StateLocalSnapshot): Set<string> {
  const keys = new Set<string>();
  for (const [st, wh, inc] of snapshot.additionalStates) {
    keys.add(`S:${st}`);
    if (wh !== 0) keys.add(`W:${st}\0${wh}`);
    if (inc !== 0) keys.add(`I:${st}\0${inc}`);
    if (wh !== 0 && inc !== 0) keys.add(`B:${st}\0${wh}\0${inc}`);
  }
  return keys;
}

function selectSmallestCandidates<T extends object>(
  bucket: SupersessionBucket<T>,
  snapshot: StateLocalSnapshot,
): readonly IndexedEntry<T>[] | undefined {
  let best: readonly IndexedEntry<T>[] = bucket.all;
  const narrow = (list: readonly IndexedEntry<T>[] | undefined): boolean => {
    if (!list || list.length === 0) return false;
    if (list.length < best.length) best = list;
    return true;
  };
  const { state, stateWithheld } = snapshot;
  if (state !== "" && stateWithheld !== 0) {
    if (!narrow(bucket.byExact.get(`${state}\0${stateWithheld}`))) return undefined;
  } else if (state !== "") {
    if (!narrow(bucket.byState.get(state))) return undefined;
  } else if (stateWithheld !== 0) {
    if (!narrow(bucket.byWithheld.get(stateWithheld))) return undefined;
  }
  const stateWages = snapshot.stateWages ?? 0;
  if (stateWages !== 0 && !narrow(bucket.byStateWages.get(stateWages))) return undefined;
  const locality = snapshot.locality ?? "";
  if (locality !== "" && !narrow(bucket.byLocality.get(locality))) return undefined;
  const locals = snapshot.locals ?? [];
  for (let i = 0; i < locals.length; i++) {
    const val = locals[i] ?? 0;
    if (val !== 0 && !narrow(bucket.byLocal.get(`${i}\0${val}`))) return undefined;
  }
  for (const [st, wh, inc] of snapshot.additionalStates) {
    const key = wh !== 0 && inc !== 0 ? `B:${st}\0${wh}\0${inc}` : wh !== 0 ? `W:${st}\0${wh}` : inc !== 0 ? `I:${st}\0${inc}` : `S:${st}`;
    if (!narrow(bucket.byAddState.get(key))) return undefined;
  }
  return best;
}

export class SupersessionIndex<T extends object> {
  private readonly byBucket = new Map<string, SupersessionBucket<T>>();

  constructor(
    private readonly covers: (rich: StateLocalSnapshot, sub: StateLocalSnapshot) => boolean,
    private readonly work?: CopySupersessionWork,
  ) {}

  insert(entry: IndexedEntry<T>): void {
    const snapshot = entry.stateLocal;
    const { state, stateWithheld } = snapshot;
    const stateWages = snapshot.stateWages ?? 0;
    const locality = snapshot.locality ?? "";
    const locals = snapshot.locals ?? [];
    const addKeys = snapshot.additionalStates.length > 0 ? addStateInsertKeys(snapshot) : undefined;
    const summaryBit = entry.isSummary ? "1" : "0";
    const lifeSlots = lifecycleInsertSlots(entry.lifecycle);
    const accSlots = textInsertSlots(entry.account);
    const recSlots = textInsertSlots(entry.recipient);
    for (const docId of entry.docs) {
      for (const ls of lifeSlots) {
        for (const as of accSlots) {
          for (const rs of recSlots) {
            const bucket = getOrSet(this.byBucket, `${docId}\0${summaryBit}\0${ls}\0${as}\0${rs}`, createSupersessionBucket);
            bucket.all.push(entry);
            if (state !== "") getOrSet(bucket.byState, state, () => []).push(entry);
            if (stateWages !== 0) getOrSet(bucket.byStateWages, stateWages, () => []).push(entry);
            if (stateWithheld !== 0) getOrSet(bucket.byWithheld, stateWithheld, () => []).push(entry);
            if (state !== "" && stateWithheld !== 0) getOrSet(bucket.byExact, `${state}\0${stateWithheld}`, () => []).push(entry);
            if (locality !== "") getOrSet(bucket.byLocality, locality, () => []).push(entry);
            for (let i = 0; i < locals.length; i++) {
              const val = locals[i] ?? 0;
              if (val !== 0) getOrSet(bucket.byLocal, `${i}\0${val}`, () => []).push(entry);
            }
            if (addKeys) {
              for (const key of addKeys) getOrSet(bucket.byAddState, key, () => []).push(entry);
            }
          }
        }
      }
    }
  }

  hasCoveringPeer(entry: IndexedEntry<T>): boolean {
    const summaryBits = entry.isSummary ? ["0", "1"] : ["0"];
    const lifeSlots = lifecycleQuerySlots(entry.lifecycle);
    const accSlots = textQuerySlots(entry.account);
    const recSlots = textQuerySlots(entry.recipient);
    for (const docId of entry.docs) {
      for (const sb of summaryBits) {
        for (const ls of lifeSlots) {
          for (const as of accSlots) {
            for (const rs of recSlots) {
              const bucket = this.byBucket.get(`${docId}\0${sb}\0${ls}\0${as}\0${rs}`);
              if (!bucket) continue;
              const candidates = selectSmallestCandidates(bucket, entry.stateLocal);
              if (!candidates) continue;
              for (const other of candidates) {
                if (this.work) this.work.coveringChecks += 1;
                if (this.covers(other.stateLocal, entry.stateLocal)) return true;
              }
            }
          }
        }
      }
    }
    return false;
  }
}
