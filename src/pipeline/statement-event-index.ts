interface EventScopeLike {
  party: string;
  owner?: string;
  ownerHint?: string | null;
  account: string | null;
  recipient: string | null;
}

interface EventCandidateLike {
  scope: EventScopeLike;
  matched: boolean;
  statementKey?: string;
}

const PII_ACCOUNT_TOKEN_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;
const RECIPIENT_TOKEN_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;
const MISSING_DATE = "missing";
const ANY_DATE = "any";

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

function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key);
  if (existing) return existing;
  const created = create();
  map.set(key, created);
  return created;
}

export function indexedDateKeys(date: string | undefined): readonly string[] {
  return [date === undefined ? MISSING_DATE : `on:${date}`, ANY_DATE];
}

export function compatibleDateKeys(date: string | undefined): readonly string[] {
  return date === undefined ? [ANY_DATE] : [`on:${date}`, MISSING_DATE];
}

export function eventDatePairsFromCanonical(
  granted: string | undefined,
  exercised: string | undefined,
  keysOf: (date: string | undefined) => readonly string[],
): string[] {
  const exercisedKeys = keysOf(exercised);
  return keysOf(granted).flatMap((g) => exercisedKeys.map((e) => JSON.stringify([g, e])));
}

class EventRecipientBucket<C extends EventCandidateLike> {
  private readonly all: C[] = [];
  private readonly wildcardRecipient: C[] = [];
  private readonly byExactRecipient = new Map<string, C[]>();
  private readonly byTokenKind = new Map<string, C[]>();

  add(candidate: C): void {
    this.all.push(candidate);
    const recipient = candidate.scope.recipient;
    if (recipient === null) {
      this.wildcardRecipient.push(candidate);
      return;
    }
    pushMap(this.byExactRecipient, recipient, candidate);
    const kind = recipientTokenKind(recipient);
    if (kind !== null) pushMap(this.byTokenKind, kind, candidate);
  }

  forEachCompatible(recipient: string | null, visit: (candidate: C) => void): void {
    if (recipient === null) {
      for (const candidate of this.all) visit(candidate);
      return;
    }
    for (const candidate of this.wildcardRecipient) visit(candidate);
    const exact = this.byExactRecipient.get(recipient);
    if (exact) {
      for (const candidate of exact) visit(candidate);
    }
    const queryKind = recipientTokenKind(recipient);
    if (queryKind !== null) {
      for (const [kind, list] of this.byTokenKind) {
        if (kind === queryKind) continue;
        for (const candidate of list) visit(candidate);
      }
    }
  }
}

class EventAccountBucket<C extends EventCandidateLike> {
  private readonly all = new EventRecipientBucket<C>();
  private readonly nullAccount = new EventRecipientBucket<C>();
  private readonly byExactAccount = new Map<string, EventRecipientBucket<C>>();
  private readonly byLast4 = new Map<string, EventRecipientBucket<C>>();
  private readonly maskedByLast4 = new Map<string, EventRecipientBucket<C>>();

  add(candidate: C): void {
    this.all.add(candidate);
    const account = candidate.scope.account;
    if (account === null) {
      this.nullAccount.add(candidate);
      return;
    }
    const lower = account.toLowerCase();
    getOrCreate(this.byExactAccount, lower, () => new EventRecipientBucket<C>()).add(candidate);
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return;
    const last4 = accountLast4(account);
    if (last4 === null) return;
    getOrCreate(this.byLast4, last4, () => new EventRecipientBucket<C>()).add(candidate);
    if (isMaskedOrLast4(account)) {
      getOrCreate(this.maskedByLast4, last4, () => new EventRecipientBucket<C>()).add(candidate);
    }
  }

  forEachCompatible(account: string | null, recipient: string | null, visit: (candidate: C) => void): void {
    if (account === null) {
      this.all.forEachCompatible(recipient, visit);
      return;
    }
    this.nullAccount.forEachCompatible(recipient, visit);
    const lower = account.toLowerCase();
    this.byExactAccount.get(lower)?.forEachCompatible(recipient, visit);
    if (PII_ACCOUNT_TOKEN_RE.test(lower)) return;
    const last4 = accountLast4(account);
    if (last4 === null) return;
    const bucket = isMaskedOrLast4(account) ? this.byLast4.get(last4) : this.maskedByLast4.get(last4);
    bucket?.forEachCompatible(recipient, (candidate) => {
      if (candidate.scope.account !== null && candidate.scope.account.toLowerCase() === lower) return;
      visit(candidate);
    });
  }
}

export class EventCandidateIndex<C extends EventCandidateLike> {
  private readonly byParty = new Map<string, Map<string, EventAccountBucket<C>>>();
  readonly statementKeys = new Set<string>();

  add(candidate: C, granted: string | undefined, exercised: string | undefined): void {
    if (!candidate.scope.party) return;
    if (candidate.statementKey !== undefined) this.statementKeys.add(candidate.statementKey);
    const partyMap = getOrCreate(this.byParty, candidate.scope.party, () => new Map<string, EventAccountBucket<C>>());
    for (const pair of eventDatePairsFromCanonical(granted, exercised, indexedDateKeys)) {
      getOrCreate(partyMap, pair, () => new EventAccountBucket<C>()).add(candidate);
    }
  }

  forEachCompatible(candidate: C, granted: string | undefined, exercised: string | undefined, visit: (orig: C) => void): void {
    if (!candidate.scope.party) return;
    const partyMap = this.byParty.get(candidate.scope.party);
    if (!partyMap) return;
    for (const pair of eventDatePairsFromCanonical(granted, exercised, compatibleDateKeys)) {
      partyMap.get(pair)?.forEachCompatible(candidate.scope.account, candidate.scope.recipient, visit);
    }
  }

  dedupKeyFor(candidate: C, granted: string | undefined, exercised: string | undefined): string {
    const effectiveStmtKey =
      candidate.statementKey !== undefined && this.statementKeys.has(candidate.statementKey) ? candidate.statementKey : null;
    return JSON.stringify([
      candidate.scope.party,
      candidate.scope.owner === undefined ? null : candidate.scope.owner,
      candidate.scope.owner === undefined,
      candidate.scope.ownerHint || null,
      candidate.scope.account,
      candidate.scope.recipient,
      granted ?? null,
      exercised ?? null,
      candidate.matched,
      effectiveStmtKey,
    ]);
  }
}
