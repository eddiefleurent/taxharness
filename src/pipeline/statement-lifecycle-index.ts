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

class MetaBucket {
  private readonly allSeen = new Set<string>();
  private readonly allByOwnerHint: ScopeKey[] = [];
  private readonly wildcardSeen = new Set<string>();
  private readonly wildcardRecipient: ScopeKey[] = [];
  private readonly exactSeen = new Map<string, Set<string>>();
  private readonly byExactRecipient = new Map<string, ScopeKey[]>();
  private readonly kindSeen = new Map<string, Set<string>>();
  private readonly byTokenKind = new Map<string, ScopeKey[]>();

  add(scope: ScopeKey): void {
    const ohKey = ownerHintTupleKey(scope);
    if (!this.allSeen.has(ohKey)) {
      this.allSeen.add(ohKey);
      this.allByOwnerHint.push(scope);
    }
    if (scope.recipient === null) {
      if (!this.wildcardSeen.has(ohKey)) {
        this.wildcardSeen.add(ohKey);
        this.wildcardRecipient.push(scope);
      }
      return;
    }
    let exactSet = this.exactSeen.get(scope.recipient);
    if (!exactSet) {
      exactSet = new Set<string>();
      this.exactSeen.set(scope.recipient, exactSet);
    }
    if (!exactSet.has(ohKey)) {
      exactSet.add(ohKey);
      pushMap(this.byExactRecipient, scope.recipient, scope);
    }
    const kind = recipientTokenKind(scope.recipient);
    if (kind !== null) {
      let kindSet = this.kindSeen.get(kind);
      if (!kindSet) {
        kindSet = new Set<string>();
        this.kindSeen.set(kind, kindSet);
      }
      if (!kindSet.has(ohKey)) {
        kindSet.add(ohKey);
        pushMap(this.byTokenKind, kind, scope);
      }
    }
  }

  some(query: ScopeKey, predicate: (candidate: ScopeKey) => boolean): boolean {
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
  readonly nullAccountByRecipient = new Map<string, ScopeKey[]>();
  readonly byExactAccount = new Map<string, ScopeKey[]>();
  readonly byLast4 = new Map<string, ScopeKey[]>();
  readonly maskedByLast4 = new Map<string, ScopeKey[]>();

  add(scope: ScopeKey): void {
    this.anyAccountMeta.add(scope);
    if (scope.account === null) {
      this.nullAccountMeta.add(scope);
      if (scope.recipient !== null) pushMap(this.nullAccountByRecipient, scope.recipient, scope);
      return;
    }
    this.withAccountMeta.add(scope);
    const lower = scope.account.toLowerCase();
    pushMap(this.byExactAccount, lower, scope);
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return;
    const last4 = accountLast4(scope.account);
    if (last4 === null) return;
    pushMap(this.byLast4, last4, scope);
    if (isMaskedOrLast4(scope.account)) pushMap(this.maskedByLast4, last4, scope);
  }

  someNonNullAccount(account: string, predicate: (candidate: ScopeKey) => boolean): boolean {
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
  private readonly seen = new Set<string>();
  private readonly parties = new Map<string, PartyBucket>();

  add(scope: ScopeKey): void {
    if (!scope.party) return;
    const key = scopeTupleKey(scope);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    let bucket = this.parties.get(scope.party);
    if (!bucket) {
      bucket = new PartyBucket();
      this.parties.set(scope.party, bucket);
    }
    bucket.add(scope);
  }

  hasStrongMatch(query: ScopeKey): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    if (query.account === null) {
      if (query.recipient === null) return false;
      const list = bucket.nullAccountByRecipient.get(query.recipient);
      if (!list) return false;
      for (const candidate of list) {
        if (scopesStronglyMatch(candidate, query)) return true;
      }
      return false;
    }
    return bucket.someNonNullAccount(query.account, (candidate) => scopesStronglyMatch(candidate, query));
  }

  hasCompatible(query: ScopeKey): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: ScopeKey) => scopesCompatible(candidate, query);
    if (query.account === null) return bucket.anyAccountMeta.some(query, matches);
    return bucket.nullAccountMeta.some(query, matches) || bucket.someNonNullAccount(query.account, matches);
  }

  hasCompatibleWithAccount(query: ScopeKey): boolean {
    if (!query.party) return false;
    const bucket = this.parties.get(query.party);
    if (!bucket) return false;
    const matches = (candidate: ScopeKey) => scopesCompatible(candidate, query);
    if (query.account === null) return bucket.withAccountMeta.some(query, matches);
    return bucket.someNonNullAccount(query.account, matches);
  }

  hasUnambiguousSuperseder(original: ScopeKey, counts: PartyStatementCounts | undefined): boolean {
    if (!original.party || !counts || counts.total === 0 || counts.nullCount > 1) return false;
    const bucket = this.parties.get(original.party);
    if (!bucket) return false;
    const matches = (corrected: ScopeKey) =>
      counts.countCompatible(corrected.ownerHint) === 1 && canUnambiguouslySupersede(original, corrected);
    if (original.account === null) return bucket.nullAccountMeta.some(original, matches);
    return bucket.nullAccountMeta.some(original, matches) || bucket.someNonNullAccount(original.account, matches);
  }
}
