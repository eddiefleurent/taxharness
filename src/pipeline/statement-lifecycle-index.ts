import { compatibleDateKeys, eventDatePairsFromCanonical, indexedDateKeys } from "./statement-event-index.js";
import {
  canonicalIsoDate,
  canUnambiguouslySupersede,
  type EventDateKey,
  type ScopeKey,
  scopesCompatible,
  scopesStronglyMatch,
} from "./statement-scope.js";

const PII_ACCOUNT_TOKEN_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;
const RECIPIENT_TOKEN_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;

function recipientTokenKind(token: string): string | null {
  return RECIPIENT_TOKEN_RE.exec(token)?.[1] ?? null;
}

function accountLast4(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function isMaskedOrLast4(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 4 || (digits.length >= 4 && /[x*]/i.test(value));
}

function ownerHintTupleKey(scope: ScopeKey): string {
  return JSON.stringify([scope.owner === undefined ? null : scope.owner, scope.owner === undefined, scope.ownerHint || null]);
}

function scopeTupleKey(scope: ScopeKey): string {
  return JSON.stringify([
    scope.party,
    scope.owner === undefined ? null : scope.owner,
    scope.owner === undefined,
    scope.ownerHint || null,
    scope.account,
    scope.recipient,
  ]);
}

interface PartyStatementCounts {
  readonly total: number;
  readonly nullCount: number;
  countCompatible(ownerHint: string | null | undefined): number;
}

export function buildPartyStatementCounts(
  normalStatementsByParty: ReadonlyMap<string, ReadonlyMap<string, string | null>>,
): Map<string, PartyStatementCounts> {
  const result = new Map<string, PartyStatementCounts>();
  for (const [key, statements] of normalStatementsByParty) {
    let nullCount = 0;
    const byHint = new Map<string, number>();
    for (const hint of statements.values()) {
      if (!hint) nullCount += 1;
      else byHint.set(hint, (byHint.get(hint) ?? 0) + 1);
    }
    const total = statements.size;
    result.set(key, {
      total,
      nullCount,
      countCompatible(ownerHint: string | null | undefined): number {
        if (!ownerHint) return total;
        return nullCount + (byHint.get(ownerHint) ?? 0);
      },
    });
  }
  return result;
}

interface IndexedScope {
  readonly scope: ScopeKey;
  readonly statementKey?: string;
}

function recordSeenStatement(seen: Map<string, string | null>, key: string, statementKey: string | undefined): boolean {
  const existing = seen.get(key);
  if (existing === undefined) {
    seen.set(key, statementKey ?? null);
    return true;
  }
  if (existing === null || statementKey === existing) return false;
  seen.set(key, null);
  return true;
}

function statementAllowed(candidateKey: string | undefined, excludeStatementKey: string | undefined): boolean {
  return excludeStatementKey === undefined || candidateKey === undefined || candidateKey !== excludeStatementKey;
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

  some(queryOwner: string | undefined, predicate: (candidate: IndexedScope) => boolean): boolean {
    if (queryOwner === undefined) return someInList(this.anyEntries, predicate);
    return someInList(this.wildcardEntries, predicate) || someInList(this.byOwner.get(queryOwner), predicate);
  }
}

class OwnerHintBucket {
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

  some(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean, inspectHint = false): boolean {
    const hint = query.ownerHint;
    if (hint) {
      return this.wildcardHint.some(query.owner, predicate) || (this.byHint.get(hint)?.some(query.owner, predicate) ?? false);
    }
    if (!inspectHint) return this.anyHint.some(query.owner, predicate);
    if (query.owner === undefined) return someInList(this.allEntries, predicate);
    return someInList(this.allWildcardOwner, predicate) || someInList(this.allByOwner.get(query.owner), predicate);
  }
}

function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key);
  if (existing) return existing;
  const created = create();
  map.set(key, created);
  return created;
}

class MetaBucket {
  private readonly all = new OwnerHintBucket();
  private readonly wildcardRecipient = new OwnerHintBucket();
  private readonly byExactRecipient = new Map<string, OwnerHintBucket>();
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
    }
  }

  some(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean, inspectHint = false): boolean {
    if (query.recipient === null) return this.all.some(query, predicate, inspectHint);
    if (this.wildcardRecipient.some(query, predicate, inspectHint)) return true;
    if (this.byExactRecipient.get(query.recipient)?.some(query, predicate, inspectHint)) return true;
    const queryKind = recipientTokenKind(query.recipient);
    if (queryKind !== null) {
      for (const [kind, bucket] of this.byTokenKind) {
        if (kind === queryKind) continue;
        if (bucket.some(query, predicate, inspectHint)) return true;
      }
    }
    return false;
  }
}

class PartyBucket {
  readonly anyAccountMeta = new MetaBucket();
  readonly nullAccountMeta = new MetaBucket();
  readonly withAccountMeta = new MetaBucket();
  readonly nullAccountByRecipient = new Map<string, OwnerHintBucket>();
  readonly byExactAccount = new Map<string, MetaBucket>();
  readonly byLast4 = new Map<string, MetaBucket>();
  readonly maskedByLast4 = new Map<string, MetaBucket>();

  add(entry: IndexedScope): void {
    const { scope } = entry;
    this.anyAccountMeta.add(entry);
    if (scope.account === null) {
      this.nullAccountMeta.add(entry);
      if (scope.recipient !== null) {
        getOrCreate(this.nullAccountByRecipient, scope.recipient, () => new OwnerHintBucket()).add(entry);
      }
      return;
    }
    this.withAccountMeta.add(entry);
    const lower = scope.account.toLowerCase();
    getOrCreate(this.byExactAccount, lower, () => new MetaBucket()).add(entry);
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return;
    const last4 = accountLast4(scope.account);
    if (last4 === null) return;
    getOrCreate(this.byLast4, last4, () => new MetaBucket()).add(entry);
    if (isMaskedOrLast4(scope.account)) {
      getOrCreate(this.maskedByLast4, last4, () => new MetaBucket()).add(entry);
    }
  }

  someNonNullAccount(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean, inspectHint = false): boolean {
    const account = query.account;
    if (account === null) return false;
    const lower = account.toLowerCase();
    if (this.byExactAccount.get(lower)?.some(query, predicate, inspectHint)) return true;
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return false;
    const last4 = accountLast4(account);
    if (last4 === null) return false;
    const bucket = isMaskedOrLast4(account) ? this.byLast4.get(last4) : this.maskedByLast4.get(last4);
    return bucket?.some(query, predicate, inspectHint) ?? false;
  }
}

export class ScopeIndex {
  private readonly seen = new Map<string, string | null>();
  private readonly parties = new Map<string, PartyBucket>();

  isEmpty(): boolean {
    return this.parties.size === 0;
  }

  add(scope: ScopeKey, statementKey?: string): void {
    if (!scope.party) return;
    const key = scopeTupleKey(scope);
    if (!recordSeenStatement(this.seen, key, statementKey)) return;
    const bucket = getOrCreate(this.parties, scope.party, () => new PartyBucket());
    bucket.add(statementKey !== undefined ? { scope, statementKey } : { scope });
  }

  hasStrongMatch(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesStronglyMatch(candidate.scope, query);
    if (query.account === null) {
      if (query.recipient === null) return false;
      return bucket.nullAccountByRecipient.get(query.recipient)?.some(query, matches) ?? false;
    }
    return bucket.someNonNullAccount(query, matches);
  }

  hasCompatible(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(candidate.scope, query);
    if (query.account === null) return bucket.anyAccountMeta.some(query, matches);
    return bucket.nullAccountMeta.some(query, matches) || bucket.someNonNullAccount(query, matches);
  }

  hasCompatibleWithAccount(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(candidate.scope, query);
    if (query.account === null) return bucket.withAccountMeta.some(query, matches);
    return bucket.someNonNullAccount(query, matches);
  }

  hasUnambiguousSuperseder(original: ScopeKey, counts: PartyStatementCounts | undefined, excludeStatementKey?: string): boolean {
    if (!original.party || !counts || counts.total === 0 || counts.nullCount > 1) return false;
    const bucket = this.parties.get(original.party);
    if (!bucket) return false;
    const matches = (corrected: IndexedScope) =>
      statementAllowed(corrected.statementKey, excludeStatementKey) &&
      counts.countCompatible(corrected.scope.ownerHint) === 1 &&
      canUnambiguouslySupersede(original, corrected.scope);
    if (original.account === null) return bucket.nullAccountMeta.some(original, matches, true);
    return bucket.nullAccountMeta.some(original, matches, true) || bucket.someNonNullAccount(original, matches, true);
  }
}

export class EventScopeIndex {
  private readonly byDatePair = new Map<string, ScopeIndex>();

  add(scope: ScopeKey, dates: EventDateKey, statementKey?: string): void {
    if (!scope.party) return;
    const granted = canonicalIsoDate(dates.dateGranted);
    const exercised = canonicalIsoDate(dates.dateExercised);
    for (const pair of eventDatePairsFromCanonical(granted, exercised, indexedDateKeys)) {
      const index = getOrCreate(this.byDatePair, pair, () => new ScopeIndex());
      index.add(scope, statementKey);
    }
  }

  hasCompatible(scope: ScopeKey, dates: EventDateKey, excludeStatementKey?: string): boolean {
    if (!scope.party) return false;
    const granted = canonicalIsoDate(dates.dateGranted);
    const exercised = canonicalIsoDate(dates.dateExercised);
    return eventDatePairsFromCanonical(granted, exercised, compatibleDateKeys).some(
      (pair) => this.byDatePair.get(pair)?.hasCompatible(scope, excludeStatementKey) ?? false,
    );
  }
}
