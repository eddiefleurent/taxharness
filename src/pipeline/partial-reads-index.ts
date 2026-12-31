import { isNonNullObject } from "../tax/core/guards.js";
import { coversStateLocal, type StateLocalSnapshot, stateLocalWeight } from "./copy-supersession.js";
import { knownOwnerOf, normalizedRecipientOf } from "./multi-account-summary.js";
import type { RecordLifecycleLike } from "./types.js";

export type NativeRecordSet = { has(record: object): boolean };

export type AccountIds = WeakMap<object, string>;
export type DocIds = WeakMap<object, string>;
export type Owners = WeakMap<object, string>;

const UNKNOWN_PAYER = "unknown payer";
const PLACEHOLDER_ACCOUNTS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

const normalizeText = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase().replace(/\.$/, "");

function normalizeAccountLabel(raw: string | undefined): string {
  const normalized = raw?.trim().toLowerCase() ?? "";
  return PLACEHOLDER_ACCOUNTS.has(normalized) ? "" : normalized;
}

function textProp(record: object, keys: readonly string[]): string {
  if (!isNonNullObject(record)) return "";
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim().toLowerCase();
  }
  return "";
}

function knownDocId(record: object, docIds?: DocIds): string {
  return docIds?.get(record)?.trim().toLowerCase() || textProp(record, ["sourceDocId", "docId", "documentId"]);
}

function docsOf(record: object, docIds?: DocIds, docIdSets?: WeakMap<object, Set<string>>): Set<string> {
  const merged = docIdSets?.get(record);
  if (merged && merged.size > 0) return new Set([...merged].map((d) => d.trim().toLowerCase()).filter((d) => d !== ""));
  const single = knownDocId(record, docIds);
  return single ? new Set([single]) : new Set();
}

function identityProvenance(identity: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(identity);
  } catch {
    return identity;
  }
  if (!Array.isArray(parsed)) return identity;
  if (parsed.length === 2 && typeof parsed[0] === "string") {
    try {
      const inner: unknown = JSON.parse(parsed[0]);
      if (Array.isArray(inner)) return JSON.stringify([[inner[0]], parsed[1]]);
    } catch {
      return identity;
    }
  }
  return JSON.stringify([parsed[0]]);
}

export interface IndexedPartialRecord<T extends object> {
  record: T;
  index: number;
  rawPayer: string;
  normPayer: string;
  isUnknownPayer: boolean;
  isNamedPayer: boolean;
  anchor: number;
  amounts: readonly number[];
  stateLocal: StateLocalSnapshot;
  weight: number;
  hasCoverableSignal: boolean;
  account: string;
  owner: string;
  recipient: string;
  docs: Set<string>;
  docsList: readonly string[];
  firstDoc: string | undefined;
  lifecycle: string | undefined;
  isCorrected: boolean;
  provenance: string | undefined;
  ownerAmbiguous: boolean | undefined;
  recipientAmbiguous: boolean | undefined;
  payerAmbiguous: boolean | undefined;
  accountAmbiguous: boolean | undefined;
}

export interface PartialReadBucket<T extends object> {
  all: IndexedPartialRecord<T>[];
  byPayer: Map<string, IndexedPartialRecord<T>[]>;
  unknownPayer: IndexedPartialRecord<T>[];
  namedPayers: IndexedPartialRecord<T>[];
}

interface PartialReadIndex<T extends object> {
  entries: Array<IndexedPartialRecord<T> | undefined>;
  bucketByIndex: Array<PartialReadBucket<T> | undefined>;
}

export function buildPartialReadIndex<T extends object>(
  records: readonly T[],
  native: NativeRecordSet,
  accountIds: AccountIds | undefined,
  payer: (r: T) => string,
  anchor: (r: T) => number,
  amounts: (r: T) => readonly number[],
  stateLocal: (r: T) => StateLocalSnapshot,
  identities?: WeakMap<object, string>,
  docIds?: DocIds,
  owners?: Owners,
  docIdSets?: WeakMap<object, Set<string>>,
  lifecycles?: RecordLifecycleLike,
): PartialReadIndex<T> {
  const entries = new Array<IndexedPartialRecord<T> | undefined>(records.length);
  const bucketByIndex = new Array<PartialReadBucket<T> | undefined>(records.length);
  const buckets = new Map<string, PartialReadBucket<T>>();

  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record || !native.has(record)) continue;
    const rawPayer = payer(record);
    const normPayer = normalizeText(rawPayer);
    const isUnknownPayer = normPayer === UNKNOWN_PAYER;
    const isNamedPayer = !isUnknownPayer && normPayer !== "";
    const anchorValue = anchor(record);
    const amountValues = amounts(record);
    const stateLocalValue = stateLocal(record);
    const stateWeight = stateLocalWeight(stateLocalValue);
    let nonZeroAmounts = 0;
    for (let i = 0; i < amountValues.length; i++) {
      if (amountValues[i] !== 0) nonZeroAmounts += 1;
    }
    const docs = docsOf(record, docIds, docIdSets);
    const docsList = [...docs];
    const lifecycle = lifecycles?.get(record)?.lifecycle;
    const isCorrected = lifecycle === "corrected";
    const identity = identities?.get(record)?.trim() || undefined;
    const entry: IndexedPartialRecord<T> = {
      record,
      index,
      rawPayer,
      normPayer,
      isUnknownPayer,
      isNamedPayer,
      anchor: anchorValue,
      amounts: amountValues,
      stateLocal: stateLocalValue,
      weight: nonZeroAmounts + stateWeight,
      hasCoverableSignal: anchorValue !== 0 || nonZeroAmounts > 0 || stateWeight > 0,
      account: normalizeAccountLabel(accountIds?.get(record) || textProp(record, ["accountLast4"])),
      owner: knownOwnerOf(record, owners),
      recipient: normalizedRecipientOf(record, lifecycles),
      docs,
      docsList,
      firstDoc: docsList[0],
      lifecycle,
      isCorrected,
      provenance: identity !== undefined ? identityProvenance(identity) : undefined,
      ownerAmbiguous: undefined,
      recipientAmbiguous: undefined,
      payerAmbiguous: undefined,
      accountAmbiguous: undefined,
    };
    const bucketKey = `${anchorValue}:${isCorrected ? 1 : 0}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { all: [], byPayer: new Map(), unknownPayer: [], namedPayers: [] };
      buckets.set(bucketKey, bucket);
    }
    bucket.all.push(entry);
    if (isUnknownPayer) {
      bucket.unknownPayer.push(entry);
    } else {
      let payerList = bucket.byPayer.get(normPayer);
      if (!payerList) {
        payerList = [];
        bucket.byPayer.set(normPayer, payerList);
      }
      payerList.push(entry);
      if (isNamedPayer) bucket.namedPayers.push(entry);
    }
    entries[index] = entry;
    bucketByIndex[index] = bucket;
  }

  return { entries, bucketByIndex };
}

export function forEachCompatibleCandidate<T extends object>(
  bucket: PartialReadBucket<T>,
  entry: IndexedPartialRecord<T>,
  visitor: (candidate: IndexedPartialRecord<T>) => boolean,
): boolean {
  if (entry.isUnknownPayer) {
    for (const candidate of bucket.all) {
      if (visitor(candidate)) return true;
    }
    return false;
  }
  const samePayer = bucket.byPayer.get(entry.normPayer);
  const unknownPayer = bucket.unknownPayer;
  if (!samePayer || samePayer.length === 0) {
    for (const candidate of unknownPayer) {
      if (visitor(candidate)) return true;
    }
    return false;
  }
  if (unknownPayer.length === 0) {
    for (const candidate of samePayer) {
      if (visitor(candidate)) return true;
    }
    return false;
  }
  let i = 0;
  let j = 0;
  while (i < samePayer.length && j < unknownPayer.length) {
    const a = samePayer[i];
    const b = unknownPayer[j];
    if (!a || !b) break;
    if (a.index < b.index) {
      i += 1;
      if (visitor(a)) return true;
    } else {
      j += 1;
      if (visitor(b)) return true;
    }
  }
  while (i < samePayer.length) {
    const a = samePayer[i];
    i += 1;
    if (a && visitor(a)) return true;
  }
  while (j < unknownPayer.length) {
    const b = unknownPayer[j];
    j += 1;
    if (b && visitor(b)) return true;
  }
  return false;
}

export function hasProvenanceMismatch<T extends object>(a: IndexedPartialRecord<T>, b: IndexedPartialRecord<T>): boolean {
  return (
    a.isNamedPayer &&
    a.normPayer === b.normPayer &&
    a.provenance !== undefined &&
    b.provenance !== undefined &&
    a.provenance !== b.provenance
  );
}

export function coversEntries<T extends object>(rich: IndexedPartialRecord<T>, partial: IndexedPartialRecord<T>): boolean {
  if (rich.record === partial.record || !partial.hasCoverableSignal) return false;
  if (rich.isCorrected !== partial.isCorrected) return false;
  if (rich.lifecycle && partial.lifecycle && rich.lifecycle !== partial.lifecycle) return false;
  if (rich.recipient !== "" && partial.recipient !== "" && rich.recipient !== partial.recipient) return false;
  if (
    (!rich.account || !partial.account) &&
    rich.docsList.length > 0 &&
    partial.docs.size > 0 &&
    !rich.docsList.some((d) => partial.docs.has(d))
  )
    return false;
  if (rich.owner !== "" && partial.owner !== "" && rich.owner !== partial.owner) return false;
  if (rich.anchor !== partial.anchor) return false;
  if (rich.normPayer !== partial.normPayer && !rich.isUnknownPayer && !partial.isUnknownPayer) return false;
  if (rich.account !== "" && partial.account !== "" && rich.account !== partial.account) return false;
  for (let i = 0; i < partial.amounts.length; i++) {
    const value = partial.amounts[i];
    if (value !== 0 && value !== rich.amounts[i]) return false;
  }
  return coversStateLocal(rich.stateLocal, partial.stateLocal);
}
