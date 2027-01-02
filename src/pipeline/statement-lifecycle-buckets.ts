import { recipientNameBucketKeys } from "./owner.js";
import type { ScopeKey } from "./statement-scope.js";

const RECIPIENT_TOKEN_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;
const INDIVIDUAL_OWNERS = ["primary", "spouse"] as const;
const JOINT_OWNER = ["joint"] as const;

export function recipientTokenKind(token: string): string | null {
  return RECIPIENT_TOKEN_RE.exec(token)?.[1] ?? null;
}

export function extraOwnersFor(query: ScopeKey, role: "original" | "corrected"): readonly string[] | undefined {
  if (query.account === null || query.recipient === null) return undefined;
  if (role === "original" && query.owner === "joint") return INDIVIDUAL_OWNERS;
  if (role === "corrected" && (query.owner === "primary" || query.owner === "spouse") && !query.ownerHint) return JOINT_OWNER;
  return undefined;
}

export interface IndexedScope {
  readonly scope: ScopeKey;
  readonly statementKey?: string;
}

export function recordSeenStatement(seen: Map<string, string | null>, key: string, statementKey: string | undefined): boolean {
  const existing = seen.get(key);
  if (existing === undefined) {
    seen.set(key, statementKey ?? null);
    return true;
  }
  if (existing === null || statementKey === existing) return false;
  seen.set(key, null);
  return true;
}

export function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key);
  if (existing) return existing;
  const created = create();
  map.set(key, created);
  return created;
}

function ownerHintTupleKey(scope: ScopeKey): string {
  return JSON.stringify([scope.owner === undefined ? null : scope.owner, scope.owner === undefined, scope.ownerHint || null]);
}

function someInList(list: readonly IndexedScope[] | undefined, predicate: (candidate: IndexedScope) => boolean): boolean {
  if (!list) return false;
  for (const candidate of list) {
    if (predicate(candidate)) return true;
  }
  return false;
}

function pushDeduped(seen: Map<string, string | null>, list: IndexedScope[], key: string, entry: IndexedScope): void {
  if (recordSeenStatement(seen, key, entry.statementKey)) list.push(entry);
}

function pushMapDeduped(
  seenMap: Map<string, Map<string, string | null>>,
  buckets: Map<string, IndexedScope[]>,
  bucketKey: string,
  dedupKey: string,
  entry: IndexedScope,
): void {
  let seen = seenMap.get(bucketKey);
  if (!seen) {
    seen = new Map<string, string | null>();
    seenMap.set(bucketKey, seen);
  }
  if (!recordSeenStatement(seen, dedupKey, entry.statementKey)) return;
  const list = buckets.get(bucketKey);
  if (list) list.push(entry);
  else buckets.set(bucketKey, [entry]);
}

class OwnerSlot {
  private readonly anySeen = new Map<string, string | null>();
  private readonly anyEntries: IndexedScope[] = [];
  private readonly wildcardSeen = new Map<string, string | null>();
  private readonly wildcardEntries: IndexedScope[] = [];
  private readonly byOwnerSeen = new Map<string, Map<string, string | null>>();
  private readonly byOwner = new Map<string, IndexedScope[]>();

  add(entry: IndexedScope): void {
    pushDeduped(this.anySeen, this.anyEntries, "", entry);
    const owner = entry.scope.owner;
    if (owner === undefined) {
      pushDeduped(this.wildcardSeen, this.wildcardEntries, "", entry);
      return;
    }
    pushMapDeduped(this.byOwnerSeen, this.byOwner, owner, "", entry);
  }

  some(queryOwner: string | undefined, predicate: (candidate: IndexedScope) => boolean, extraOwners?: readonly string[]): boolean {
    if (queryOwner === undefined) return someInList(this.anyEntries, predicate);
    if (someInList(this.wildcardEntries, predicate) || someInList(this.byOwner.get(queryOwner), predicate)) return true;
    if (extraOwners) {
      for (const owner of extraOwners) {
        if (someInList(this.byOwner.get(owner), predicate)) return true;
      }
    }
    return false;
  }
}

export class OwnerHintBucket {
  private readonly anyHint = new OwnerSlot();
  private readonly wildcardHint = new OwnerSlot();
  private readonly byHint = new Map<string, OwnerSlot>();
  private readonly allSeen = new Map<string, string | null>();
  private readonly allEntries: IndexedScope[] = [];
  private readonly allWildcardOwnerSeen = new Map<string, string | null>();
  private readonly allWildcardOwner: IndexedScope[] = [];
  private readonly allByOwnerSeen = new Map<string, Map<string, string | null>>();
  private readonly allByOwner = new Map<string, IndexedScope[]>();

  add(entry: IndexedScope): void {
    this.anyHint.add(entry);
    const hint = entry.scope.ownerHint;
    if (!hint) {
      this.wildcardHint.add(entry);
    } else {
      let slot = this.byHint.get(hint);
      if (!slot) {
        slot = new OwnerSlot();
        this.byHint.set(hint, slot);
      }
      slot.add(entry);
    }
    const ohKey = ownerHintTupleKey(entry.scope);
    pushDeduped(this.allSeen, this.allEntries, ohKey, entry);
    const owner = entry.scope.owner;
    if (owner === undefined) {
      pushDeduped(this.allWildcardOwnerSeen, this.allWildcardOwner, ohKey, entry);
    } else {
      pushMapDeduped(this.allByOwnerSeen, this.allByOwner, owner, ohKey, entry);
    }
  }

  some(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean, inspectHint = false, extraOwners?: readonly string[]): boolean {
    const hint = query.ownerHint;
    if (hint) {
      return this.wildcardHint.some(query.owner, predicate, extraOwners) || (this.byHint.get(hint)?.some(query.owner, predicate) ?? false);
    }
    if (!inspectHint) return this.anyHint.some(query.owner, predicate, extraOwners);
    if (query.owner === undefined) return someInList(this.allEntries, predicate);
    if (someInList(this.allWildcardOwner, predicate) || someInList(this.allByOwner.get(query.owner), predicate)) return true;
    if (extraOwners) {
      for (const owner of extraOwners) {
        if (someInList(this.allByOwner.get(owner), predicate)) return true;
      }
    }
    return false;
  }
}

export class MetaBucket {
  private readonly all = new OwnerHintBucket();
  private readonly wildcardRecipient = new OwnerHintBucket();
  private readonly byExactRecipient = new Map<string, OwnerHintBucket>();
  private readonly byNameKey = new Map<string, OwnerHintBucket>();
  private readonly byTokenKind = new Map<string, OwnerHintBucket>();

  add(entry: IndexedScope): void {
    const { scope } = entry;
    this.all.add(entry);
    if (scope.recipient === null) {
      this.wildcardRecipient.add(entry);
      return;
    }
    getOrCreate(this.byExactRecipient, scope.recipient, () => new OwnerHintBucket()).add(entry);
    const kind = recipientTokenKind(scope.recipient);
    if (kind !== null) {
      getOrCreate(this.byTokenKind, kind, () => new OwnerHintBucket()).add(entry);
    } else {
      for (const key of recipientNameBucketKeys(scope.recipient)) {
        getOrCreate(this.byNameKey, key, () => new OwnerHintBucket()).add(entry);
      }
    }
  }

  some(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean, inspectHint = false, extraOwners?: readonly string[]): boolean {
    if (query.recipient === null) return this.all.some(query, predicate, inspectHint, extraOwners);
    if (this.wildcardRecipient.some(query, predicate, inspectHint, extraOwners)) return true;
    if (this.byExactRecipient.get(query.recipient)?.some(query, predicate, inspectHint, extraOwners)) return true;
    const queryKind = recipientTokenKind(query.recipient);
    if (queryKind !== null) {
      for (const [kind, bucket] of this.byTokenKind) {
        if (kind === queryKind) continue;
        if (bucket.some(query, predicate, inspectHint, extraOwners)) return true;
      }
    } else {
      for (const key of recipientNameBucketKeys(query.recipient)) {
        if (this.byNameKey.get(key)?.some(query, predicate, inspectHint, extraOwners)) return true;
      }
    }
    return false;
  }
}
