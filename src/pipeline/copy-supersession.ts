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

type AdditionalStateRow = { state: string; withheldCents: number; incomeCents?: number | undefined };

type AdditionalStateTuple = readonly [state: string, withheldCents: number, incomeCents: number];

export interface StateLocalSnapshot {
  state: string;
  stateWages?: number;
  stateWithheld: number;
  additionalStates: readonly AdditionalStateTuple[];
  locals?: readonly number[];
  locality?: string;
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
}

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
  if (merged && merged.size > 0) {
    return new Set([...merged].map((d) => d.trim().toLowerCase()).filter((d) => d !== ""));
  }
  const single = docIds?.get(record)?.trim().toLowerCase() || textProp(record, ["sourceDocId", "docId", "documentId"]);
  return single ? new Set([single]) : new Set();
}

function sharesDoc(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size === 0 || right.size === 0) return false;
  for (const doc of left) {
    if (right.has(doc)) return true;
  }
  return false;
}

function accountOf(record: object, accountIds?: RecordAccountIds): string {
  return accountIds?.get(record)?.trim().toLowerCase() || textProp(record, ["accountLast4"]);
}

function accountsCompatible(left: string, right: string): boolean {
  return left === "" || right === "" || left === right;
}

function recipientsCompatible(left: string, right: string): boolean {
  return left === "" || right === "" || left === right;
}

function lifecyclesCompatible(left: { lifecycle: string } | undefined, right: { lifecycle: string } | undefined): boolean {
  const lifeA = left?.lifecycle;
  const lifeB = right?.lifecycle;
  return (lifeA === "corrected") === (lifeB === "corrected") && (!lifeA || !lifeB || lifeA === lifeB);
}

function buildEntries<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  options: CopySupersessionOptions<T>,
) {
  const { docIds, docIdSets, accountIds, recordOwners, lifecycles, summaryFlags, ownerOf } = options;
  const entries = records.map((record) => ({
    record,
    docs: docSetOf(record, docIds, docIdSets),
    account: accountOf(record, accountIds),
    owner: ownerOf ? ownerOf(record) : knownOwnerOf(record, recordOwners),
    metaOwner: knownOwnerOf(record, recordOwners),
    federalKey: federalKeyOf(record),
    stateLocal: stateLocalOf(record),
    isSummary: isSummaryRow(record, summaryFlags),
    lifecycle: lifecycles?.get(record),
    recipient: normalizedRecipientOf(record, lifecycles),
  }));
  type Entry = (typeof entries)[number];
  const peers = (a: Entry, b: Entry): boolean =>
    sharesDoc(a.docs, b.docs) &&
    lifecyclesCompatible(a.lifecycle, b.lifecycle) &&
    a.owner === b.owner &&
    a.metaOwner === b.metaOwner &&
    recipientsCompatible(a.recipient, b.recipient) &&
    accountsCompatible(a.account, b.account) &&
    a.federalKey === b.federalKey;
  const ambiguous = (entry: Entry): boolean => {
    if (entry.account !== "") return false;
    const distinctAccounts = new Set<string>();
    for (const candidate of entries) {
      if (candidate === entry || candidate.account === "") continue;
      if (candidate.federalKey !== entry.federalKey || !sharesDoc(candidate.docs, entry.docs)) continue;
      if (candidate.owner !== entry.owner || candidate.metaOwner !== entry.metaOwner) continue;
      if (!lifecyclesCompatible(candidate.lifecycle, entry.lifecycle)) continue;
      if (!recipientsCompatible(candidate.recipient, entry.recipient)) continue;
      distinctAccounts.add(candidate.account);
      if (distinctAccounts.size >= 2) return true;
    }
    return false;
  };
  return { entries, peers, ambiguous };
}

export function supersedeSameDocCopies<T extends object>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  stateLocalOf: (record: T) => StateLocalSnapshot,
  options: CopySupersessionOptions<T> = {},
): T[] {
  if (records.length < 2) return [...records];
  const { entries, peers, ambiguous } = buildEntries(records, federalKeyOf, stateLocalOf, options);
  return entries
    .filter(
      (entry) =>
        !entries.some((other) => {
          if (other === entry || !peers(other, entry)) return false;
          if (other.isSummary && !entry.isSummary) return false;
          if (ambiguous(entry) || ambiguous(other)) return false;
          return coversStateLocal(other.stateLocal, entry.stateLocal) && !coversStateLocal(entry.stateLocal, other.stateLocal);
        }),
    )
    .map((entry) => entry.record);
}

const statesOf = (snapshot: StateLocalSnapshot): string[] =>
  [snapshot.state, ...snapshot.additionalStates.map((row) => row[0])].filter((state) => state !== "");

const disjointStates = (left: StateLocalSnapshot, right: StateLocalSnapshot): boolean => {
  const leftStates = statesOf(left);
  const rightStates = new Set(statesOf(right));
  return (
    leftStates.length > 0 &&
    rightStates.size > 0 &&
    leftStates.length + rightStates.size <= 5 &&
    leftStates.every((state) => !rightStates.has(state))
  );
};

const localsMergeable = (left: StateLocalSnapshot, right: StateLocalSnapshot): boolean => {
  const a = left.locals ?? [];
  const b = right.locals ?? [];
  const len = Math.max(a.length, b.length);
  for (let index = 0; index < len; index++) {
    const leftVal = a[index] ?? 0;
    const rightVal = b[index] ?? 0;
    if (leftVal !== 0 && rightVal !== 0 && leftVal !== rightVal) return false;
  }
  return true;
};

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
  let current = [...records];
  for (;;) {
    if (current.length < 2) return current;
    const { entries, peers, ambiguous } = buildEntries(current, federalKeyOf, stateLocalOf, options);
    let pair: readonly [number, number] | undefined;
    for (let i = 0; i < entries.length && !pair; i++) {
      for (let j = i + 1; j < entries.length && !pair; j++) {
        const left = entries[i];
        const right = entries[j];
        if (!left || !right || !peers(left, right) || left.isSummary || right.isSummary) continue;
        if (ambiguous(left) || ambiguous(right)) continue;
        if (!disjointStates(left.stateLocal, right.stateLocal) || !localsMergeable(left.stateLocal, right.stateLocal)) continue;
        pair = [i, j];
      }
    }
    if (!pair) return current;
    const [i, j] = pair;
    const left = current[i];
    const right = current[j];
    if (!left || !right) return current;
    const merged = merge(left, right);
    if (options.mergeLineage && merged !== left && merged !== right) {
      options.mergeLineage.set(merged, [left, right]);
    }
    transferRecordMetadata(merged, [left, right], options);
    current = current.flatMap((record, index) => (index === i ? [merged] : index === j ? [] : [record]));
  }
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
