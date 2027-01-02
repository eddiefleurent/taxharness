import {
  type CompatibleIdentity,
  enrichOwnerPatch,
  matchOwnerlessRecords,
  OwnerConflictIndex,
  type OwnerConflictMatch,
  type OwnerlessMatchConfig,
} from "./dedupe-record-owner.js";
import type { PdfSource } from "./types.js";

export type { CompatibleIdentity };

export interface KindMergeResult<T> {
  records: T[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  skipped: number;
  enriched: number;
  keptIncoming: T[];
  skippedRecords: T[];
  ownerConflicts: OwnerConflictMatch<T>[];
}

export function uniqueId(id: string, taken: Set<string>, nextSuffix?: Map<string, number>): string {
  if (!taken.has(id)) return id;
  let suffix = nextSuffix?.get(id) ?? 2;
  while (taken.has(`${id}~${suffix}`)) suffix += 1;
  nextSuffix?.set(id, suffix + 1);
  return `${id}~${suffix}`;
}

function recordIdOf(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null || !("id" in record)) return undefined;
  return typeof record.id === "string" && record.id.length > 0 ? record.id : undefined;
}

function pushIndex(map: Map<string, number[]>, key: string, index: number): void {
  const list = map.get(key);
  if (list) list.push(index);
  else map.set(key, [index]);
}

function popUnclaimed(map: Map<string, number[]>, key: string, claimed: Uint8Array): number | undefined {
  const list = map.get(key);
  if (!list) return undefined;
  while (list.length > 0) {
    const index = list.pop();
    if (index !== undefined && !claimed[index]) return index;
  }
  return undefined;
}

function exactIdentityKey(baseKey: string, identity: CompatibleIdentity): string {
  return JSON.stringify([baseKey, identity.accountLast4 ?? "", identity.recipientName ?? ""]);
}

function matchCompatibleIncoming<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (record: T) => string,
  identityOf: (record: T) => CompatibleIdentity,
  ownerlessMatch?: OwnerlessMatchConfig<T>,
): Map<number, number> {
  const exact = new Map<string, number[]>();
  const acctOnly = new Map<string, number[]>();
  const recipOnly = new Map<string, number[]>();
  const acctWithRecip = new Map<string, number[]>();
  const recipWithAcct = new Map<string, number[]>();
  const noAcct = new Map<string, number[]>();
  const noRecip = new Map<string, number[]>();
  const byBase = new Map<string, number[]>();
  existing.forEach((record, index) => {
    const base = keyOf(record);
    const id = identityOf(record);
    pushIndex(byBase, base, index);
    pushIndex(exact, exactIdentityKey(base, id), index);
    if (id.accountLast4 === undefined) pushIndex(noAcct, base, index);
    if (id.recipientName === undefined) pushIndex(noRecip, base, index);
    if (id.accountLast4 !== undefined && id.recipientName === undefined)
      pushIndex(acctOnly, JSON.stringify([base, id.accountLast4]), index);
    if (id.accountLast4 === undefined && id.recipientName !== undefined)
      pushIndex(recipOnly, JSON.stringify([base, id.recipientName]), index);
    if (id.accountLast4 !== undefined && id.recipientName !== undefined) {
      pushIndex(acctWithRecip, JSON.stringify([base, id.accountLast4]), index);
      pushIndex(recipWithAcct, JSON.stringify([base, id.recipientName]), index);
    }
  });
  const claimed = new Uint8Array(existing.length);
  const incomingMeta = incoming.map((record) => ({ base: keyOf(record), id: identityOf(record) }));
  const matched = new Map<number, number>();
  const claim = (i: number, index: number | undefined): void => {
    if (index === undefined) return;
    claimed[index] = 1;
    matched.set(i, index);
  };
  incomingMeta.forEach(({ base, id }, i) => {
    claim(i, popUnclaimed(exact, exactIdentityKey(base, id), claimed));
  });
  incomingMeta.forEach(({ base, id }, i) => {
    if (matched.has(i)) return;
    if (id.accountLast4 !== undefined && id.recipientName !== undefined) {
      const idx =
        popUnclaimed(acctOnly, JSON.stringify([base, id.accountLast4]), claimed) ??
        popUnclaimed(recipOnly, JSON.stringify([base, id.recipientName]), claimed);
      claim(i, idx);
    } else if (id.accountLast4 !== undefined) {
      claim(i, popUnclaimed(acctWithRecip, JSON.stringify([base, id.accountLast4]), claimed));
    } else if (id.recipientName !== undefined) {
      claim(i, popUnclaimed(recipWithAcct, JSON.stringify([base, id.recipientName]), claimed));
    }
  });
  incomingMeta.forEach(({ base, id }, i) => {
    if (matched.has(i)) return;
    if (id.accountLast4 === undefined && id.recipientName === undefined) {
      claim(i, popUnclaimed(byBase, base, claimed));
    } else if (id.accountLast4 !== undefined && id.recipientName === undefined) {
      claim(i, popUnclaimed(noAcct, base, claimed));
    } else if (id.accountLast4 === undefined && id.recipientName !== undefined) {
      claim(i, popUnclaimed(noRecip, base, claimed));
    } else {
      claim(i, popUnclaimed(exact, JSON.stringify([base, "", ""]), claimed));
    }
  });
  if (ownerlessMatch) matchOwnerlessRecords(existing, incoming, identityOf, ownerlessMatch, matched, claimed);
  return matched;
}

function stringIdentityProp(record: unknown, key: "accountLast4" | "recipientName"): string | undefined {
  if (typeof record !== "object" || record === null || !(key in record)) return undefined;
  const value: unknown = Reflect.get(record, key);
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function enrichMatchedRecord<T>(
  existing: T,
  incoming: T,
  identityOf: (record: T) => CompatibleIdentity,
  ownerlessMatch?: OwnerlessMatchConfig<T>,
): T | undefined {
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) return undefined;
  const existingId = identityOf(existing);
  const incomingId = identityOf(incoming);
  const patch: Record<string, string | boolean> = {};
  if (existingId.accountLast4 === undefined && incomingId.accountLast4 !== undefined) {
    const raw = stringIdentityProp(incoming, "accountLast4");
    if (raw) {
      patch.accountLast4 = raw;
      patch.accountLast4Inferred = true;
    }
  }
  if (existingId.recipientName === undefined && incomingId.recipientName !== undefined) {
    const raw = stringIdentityProp(incoming, "recipientName");
    if (raw) patch.recipientName = raw;
  }
  if (ownerlessMatch) Object.assign(patch, enrichOwnerPatch(existing, incoming, ownerlessMatch.ownerField));
  return Object.keys(patch).length > 0 ? Object.assign({ ...existing }, patch) : undefined;
}

export function mergeRecordsWithUniqueIds<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (record: T) => string,
  options?: {
    fallbackPrefix?: string;
    preserveIds?: boolean;
    retainDuplicate?: (record: T) => boolean;
    identityOf?: (record: T) => CompatibleIdentity;
    mergeDuplicate?: (existing: T, incoming: T) => T;
    ownerlessMatch?: OwnerlessMatchConfig<T>;
    existingSources?: Partial<Record<number, PdfSource>>;
    incomingSources?: Partial<Record<number, PdfSource>>;
    remap?: (source: PdfSource) => PdfSource;
  },
): KindMergeResult<T> {
  const available = options?.identityOf ? undefined : new Map<string, number>();
  if (available) {
    for (const record of existing) {
      const key = keyOf(record);
      available.set(key, (available.get(key) ?? 0) + 1);
    }
  }
  const compatibleMatched = options?.identityOf
    ? matchCompatibleIncoming(existing, incoming, keyOf, options.identityOf, options.ownerlessMatch)
    : undefined;
  const conflictIndex =
    options?.identityOf && options?.ownerlessMatch ? new OwnerConflictIndex(options.identityOf, options.ownerlessMatch) : undefined;
  if (conflictIndex) {
    existing.forEach((record, index) => {
      conflictIndex.set(index, record);
    });
  }
  const taken = new Set(existing.flatMap((record) => recordIdOf(record) ?? []));
  const nextSuffix = new Map<string, number>();
  const records: T[] = [...existing];
  const sources: Partial<Record<number, PdfSource>> = { ...options?.existingSources };
  const remap = options?.remap;
  const prefix = options?.fallbackPrefix ?? "record";
  let skipped = 0;
  let enriched = 0;
  const keptIncoming: T[] = [];
  const skippedRecords: T[] = [];
  const ownerConflicts: OwnerConflictMatch<T>[] = [];
  const identityOf = options?.identityOf;
  if (compatibleMatched && identityOf) {
    incoming.forEach((record, index) => {
      const matchedExistingIndex = compatibleMatched.get(index);
      if (matchedExistingIndex === undefined || options?.retainDuplicate?.(record)) return;
      const current = records[matchedExistingIndex];
      if (current === undefined) return;
      const enrichedRec = enrichMatchedRecord(current, record, identityOf, options?.ownerlessMatch) ?? current;
      const updated = options?.mergeDuplicate ? options.mergeDuplicate(enrichedRec, record) : enrichedRec;
      if (updated !== current) {
        records[matchedExistingIndex] = updated;
        conflictIndex?.set(matchedExistingIndex, updated);
        enriched += 1;
      }
    });
  }
  incoming.forEach((record, index) => {
    let isMatch = false;
    if (compatibleMatched) {
      isMatch = compatibleMatched.has(index);
    } else if (available) {
      const key = keyOf(record);
      const remaining = available.get(key) ?? 0;
      if (remaining > 0) {
        available.set(key, remaining - 1);
        isMatch = true;
      }
    }
    if (isMatch && !options?.retainDuplicate?.(record)) {
      skipped += 1;
      skippedRecords.push(record);
      return;
    }
    const conflict = conflictIndex?.findConflict(record);
    if (conflict) ownerConflicts.push(conflict);
    conflictIndex?.set(records.length, record);
    const recordId = recordIdOf(record);
    const id = uniqueId(recordId ?? `${prefix}-${records.length}`, taken, nextSuffix);
    taken.add(id);
    const source = options?.incomingSources?.[index];
    if (source) sources[records.length] = remap ? remap(source) : source;
    keptIncoming.push(record);
    records.push(
      !options?.preserveIds && id !== recordId && typeof record === "object" && record !== null && !Array.isArray(record)
        ? { ...record, id }
        : record,
    );
  });
  const hasSources = options?.existingSources !== undefined || Object.keys(sources).length > 0;
  return {
    records,
    sources: hasSources ? sources : undefined,
    added: records.length - existing.length,
    skipped,
    enriched,
    keptIncoming,
    skippedRecords,
    ownerConflicts,
  };
}
