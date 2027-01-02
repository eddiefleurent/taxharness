import { recipientNameBucketKeys } from "./owner.js";
import { compatibleDateKeys, eventDatePairsFromCanonical, indexedDateKeys } from "./statement-event-index.js";
import {
  extraOwnersFor,
  getOrCreate,
  type IndexedScope,
  MetaBucket,
  OwnerHintBucket,
  recipientTokenKind,
  recordSeenStatement,
} from "./statement-lifecycle-buckets.js";
import {
  canonicalIsoDate,
  canUnambiguouslySupersede,
  type EventDateKey,
  type ScopeKey,
  scopesCompatible,
  scopesStronglyMatch,
} from "./statement-scope.js";

const PII_ACCOUNT_TOKEN_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;

function accountLast4(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function isMaskedOrLast4(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 4 || (digits.length >= 4 && /[x*]/i.test(value));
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

function statementAllowed(candidateKey: string | undefined, excludeStatementKey: string | undefined): boolean {
  return excludeStatementKey === undefined || candidateKey === undefined || candidateKey !== excludeStatementKey;
}

class PartyBucket {
  readonly anyAccountMeta = new MetaBucket();
  readonly nullAccountMeta = new MetaBucket();
  readonly withAccountMeta = new MetaBucket();
  readonly nullAccountByRecipient = new Map<string, OwnerHintBucket>();
  readonly nullAccountByNameKey = new Map<string, OwnerHintBucket>();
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
        if (recipientTokenKind(scope.recipient) === null) {
          for (const key of recipientNameBucketKeys(scope.recipient)) {
            getOrCreate(this.nullAccountByNameKey, key, () => new OwnerHintBucket()).add(entry);
          }
        }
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

  someNonNullAccount(
    query: ScopeKey,
    predicate: (candidate: IndexedScope) => boolean,
    inspectHint = false,
    extraOwners?: readonly string[],
  ): boolean {
    const account = query.account;
    if (account === null) return false;
    const lower = account.toLowerCase();
    if (this.byExactAccount.get(lower)?.some(query, predicate, inspectHint, extraOwners)) return true;
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return false;
    const last4 = accountLast4(account);
    if (last4 === null) return false;
    const bucket = isMaskedOrLast4(account) ? this.byLast4.get(last4) : this.maskedByLast4.get(last4);
    return bucket?.some(query, predicate, inspectHint, extraOwners) ?? false;
  }
}

export class ScopeIndex {
  private readonly seen = new Map<string, string | null>();
  private readonly parties = new Map<string, PartyBucket>();

  constructor(private readonly role: "original" | "corrected" = "original") {}

  private pair(candidate: ScopeKey, query: ScopeKey): readonly [ScopeKey, ScopeKey] {
    return this.role === "corrected" ? [query, candidate] : [candidate, query];
  }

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
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesStronglyMatch(...this.pair(candidate.scope, query));
    if (query.account === null) {
      if (query.recipient === null) return false;
      if (bucket.nullAccountByRecipient.get(query.recipient)?.some(query, matches)) return true;
      if (recipientTokenKind(query.recipient) === null) {
        for (const key of recipientNameBucketKeys(query.recipient)) {
          if (bucket.nullAccountByNameKey.get(key)?.some(query, matches)) return true;
        }
      }
      return false;
    }
    return bucket.someNonNullAccount(query, matches, false, extraOwnersFor(query, this.role));
  }

  hasCompatible(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(...this.pair(candidate.scope, query));
    if (query.account === null) return bucket.anyAccountMeta.some(query, matches);
    return (
      bucket.nullAccountMeta.some(query, matches) || bucket.someNonNullAccount(query, matches, false, extraOwnersFor(query, this.role))
    );
  }

  hasCompatibleWithAccount(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(...this.pair(candidate.scope, query));
    if (query.account === null) return bucket.withAccountMeta.some(query, matches);
    return bucket.someNonNullAccount(query, matches, false, extraOwnersFor(query, this.role));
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
