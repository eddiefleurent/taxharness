import { canUnambiguouslySupersede, type ScopeKey, scopesCompatible, scopesStronglyMatch } from "./statement-scope.js";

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

function pushMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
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

class MetaBucket {
  private readonly allSeen = new Map<string, string | null>();
  private readonly allByOwnerHint: IndexedScope[] = [];
  private readonly wildcardSeen = new Map<string, string | null>();
  private readonly wildcardRecipient: IndexedScope[] = [];
  private readonly exactSeen = new Map<string, Map<string, string | null>>();
  private readonly byExactRecipient = new Map<string, IndexedScope[]>();
  private readonly kindSeen = new Map<string, Map<string, string | null>>();
  private readonly byTokenKind = new Map<string, IndexedScope[]>();

  add(entry: IndexedScope): void {
    const { scope, statementKey } = entry;
    const ohKey = ownerHintTupleKey(scope);
    if (recordSeenStatement(this.allSeen, ohKey, statementKey)) {
      this.allByOwnerHint.push(entry);
    }
    if (scope.recipient === null) {
      if (recordSeenStatement(this.wildcardSeen, ohKey, statementKey)) {
        this.wildcardRecipient.push(entry);
      }
      return;
    }
    let exactMap = this.exactSeen.get(scope.recipient);
    if (!exactMap) {
      exactMap = new Map<string, string | null>();
      this.exactSeen.set(scope.recipient, exactMap);
    }
    if (recordSeenStatement(exactMap, ohKey, statementKey)) {
      pushMap(this.byExactRecipient, scope.recipient, entry);
    }
    const kind = recipientTokenKind(scope.recipient);
    if (kind !== null) {
      let kindMap = this.kindSeen.get(kind);
      if (!kindMap) {
        kindMap = new Map<string, string | null>();
        this.kindSeen.set(kind, kindMap);
      }
      if (recordSeenStatement(kindMap, ohKey, statementKey)) {
        pushMap(this.byTokenKind, kind, entry);
      }
    }
  }

  some(query: ScopeKey, predicate: (candidate: IndexedScope) => boolean): boolean {
    if (query.recipient === null) {
      for (const candidate of this.allByOwnerHint) {
        if (predicate(candidate)) return true;
      }
      return false;
    }
    for (const candidate of this.wildcardRecipient) {
      if (predicate(candidate)) return true;
    }
    const exact = this.byExactRecipient.get(query.recipient);
    if (exact) {
      for (const candidate of exact) {
        if (predicate(candidate)) return true;
      }
    }
    const queryKind = recipientTokenKind(query.recipient);
    if (queryKind !== null) {
      for (const [kind, list] of this.byTokenKind) {
        if (kind === queryKind) continue;
        for (const candidate of list) {
          if (predicate(candidate)) return true;
        }
      }
    }
    return false;
  }
}

class PartyBucket {
  readonly anyAccountMeta = new MetaBucket();
  readonly nullAccountMeta = new MetaBucket();
  readonly withAccountMeta = new MetaBucket();
  readonly nullAccountByRecipient = new Map<string, IndexedScope[]>();
  readonly byExactAccount = new Map<string, IndexedScope[]>();
  readonly byLast4 = new Map<string, IndexedScope[]>();
  readonly maskedByLast4 = new Map<string, IndexedScope[]>();

  add(entry: IndexedScope): void {
    const { scope } = entry;
    this.anyAccountMeta.add(entry);
    if (scope.account === null) {
      this.nullAccountMeta.add(entry);
      if (scope.recipient !== null) pushMap(this.nullAccountByRecipient, scope.recipient, entry);
      return;
    }
    this.withAccountMeta.add(entry);
    const lower = scope.account.toLowerCase();
    pushMap(this.byExactAccount, lower, entry);
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return;
    const last4 = accountLast4(scope.account);
    if (last4 === null) return;
    pushMap(this.byLast4, last4, entry);
    if (isMaskedOrLast4(scope.account)) pushMap(this.maskedByLast4, last4, entry);
  }

  someNonNullAccount(account: string, predicate: (candidate: IndexedScope) => boolean): boolean {
    const lower = account.toLowerCase();
    const exact = this.byExactAccount.get(lower);
    if (exact) {
      for (const candidate of exact) {
        if (predicate(candidate)) return true;
      }
    }
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return false;
    const last4 = accountLast4(account);
    if (last4 === null) return false;
    const bucket = isMaskedOrLast4(account) ? this.byLast4.get(last4) : this.maskedByLast4.get(last4);
    if (bucket) {
      for (const candidate of bucket) {
        if (predicate(candidate)) return true;
      }
    }
    return false;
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
    let bucket = this.parties.get(scope.party);
    if (!bucket) {
      bucket = new PartyBucket();
      this.parties.set(scope.party, bucket);
    }
    bucket.add(statementKey !== undefined ? { scope, statementKey } : { scope });
  }

  hasStrongMatch(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    if (query.account === null) {
      if (query.recipient === null) return false;
      const list = bucket.nullAccountByRecipient.get(query.recipient);
      if (!list) return false;
      for (const candidate of list) {
        if (statementAllowed(candidate.statementKey, excludeStatementKey) && scopesStronglyMatch(candidate.scope, query)) return true;
      }
      return false;
    }
    return bucket.someNonNullAccount(
      query.account,
      (candidate) => statementAllowed(candidate.statementKey, excludeStatementKey) && scopesStronglyMatch(candidate.scope, query),
    );
  }

  hasCompatible(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(candidate.scope, query);
    if (query.account === null) return bucket.anyAccountMeta.some(query, matches);
    return bucket.nullAccountMeta.some(query, matches) || bucket.someNonNullAccount(query.account, matches);
  }

  hasCompatibleWithAccount(query: ScopeKey, excludeStatementKey?: string): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: IndexedScope) =>
      statementAllowed(candidate.statementKey, excludeStatementKey) && scopesCompatible(candidate.scope, query);
    if (query.account === null) return bucket.withAccountMeta.some(query, matches);
    return bucket.someNonNullAccount(query.account, matches);
  }

  hasUnambiguousSuperseder(original: ScopeKey, counts: PartyStatementCounts | undefined, excludeStatementKey?: string): boolean {
    if (!original.party || !counts || counts.total === 0 || counts.nullCount > 1) return false;
    const bucket = this.parties.get(original.party);
    if (!bucket) return false;
    const matches = (corrected: IndexedScope) =>
      statementAllowed(corrected.statementKey, excludeStatementKey) &&
      counts.countCompatible(corrected.scope.ownerHint) === 1 &&
      canUnambiguouslySupersede(original, corrected.scope);
    if (original.account === null) return bucket.nullAccountMeta.some(original, matches);
    return bucket.nullAccountMeta.some(original, matches) || bucket.someNonNullAccount(original.account, matches);
  }
}
