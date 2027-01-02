export interface CompatibleIdentity {
  accountLast4?: string;
  recipientName?: string;
}

type OwnerField = "owner" | "recipient";

export interface OwnerlessMatchConfig<T> {
  twinKeyOf: (record: T) => string;
  ownerField: OwnerField;
}

export interface OwnerConflictMatch<T> {
  accountLast4: string;
  existingOwner: string;
  incomingOwner: string;
  record: T;
}

const CONFIRMED_OWNERS = new Set(["primary", "spouse", "joint"]);

const KIND_LABELS: Partial<Record<string, string>> = {
  form1099Ints: "Form 1099-INT",
  form1099Divs: "Form 1099-DIV",
  form1099Rs: "Form 1099-R",
  form1099Qs: "Form 1099-Q",
  form1098Es: "Form 1098-E",
  ssa1099s: "Form SSA-1099",
};

export function ownerConflictWarningMessage(
  kind: string,
  conflict: Pick<OwnerConflictMatch<unknown>, "accountLast4" | "existingOwner" | "incomingOwner">,
): string {
  const label = KIND_LABELS[kind] ?? kind;
  const [first, second] = [conflict.existingOwner, conflict.incomingOwner].sort();
  return `Possible duplicate ${label} for account ending in ${conflict.accountLast4} with conflicting owners (${first} vs ${second}). TaxHarness kept both statements to avoid dropping income or guessing ownership; remove the duplicate or confirm the owner before filing.`;
}

function recordOwnerState(
  record: unknown,
  ownerField: OwnerField = "owner",
): { explicit?: string; confirmed?: string; unattributed: boolean } {
  if (typeof record !== "object" || record === null) return { unattributed: false };
  const rawOwner: unknown = Reflect.get(record, ownerField);
  if (typeof rawOwner === "string" && CONFIRMED_OWNERS.has(rawOwner)) {
    return { explicit: rawOwner, confirmed: rawOwner, unattributed: false };
  }
  const rawHint: unknown = Reflect.get(record, "ownerHint");
  if (typeof rawHint === "string" && CONFIRMED_OWNERS.has(rawHint)) {
    return { confirmed: rawHint, unattributed: false };
  }
  return { unattributed: true };
}

function printedAccountOf(record: unknown, id: CompatibleIdentity): string | undefined {
  if (typeof record === "object" && record !== null && Reflect.get(record, "accountLast4Inferred") === true) return undefined;
  return id.accountLast4;
}

function pushIdx(map: Map<string, number[]>, key: string, index: number): void {
  const list = map.get(key);
  if (list) list.push(index);
  else map.set(key, [index]);
}

function popFree(map: Map<string, number[]>, key: string, claimed: Uint8Array): number | undefined {
  const list = map.get(key);
  if (!list) return undefined;
  while (list.length > 0) {
    const index = list.pop();
    if (index !== undefined && !claimed[index]) return index;
  }
  return undefined;
}

interface OwnerBucket {
  both: Map<string, number[]>;
  acctNoRecip: Map<string, number[]>;
  acctWithRecip: Map<string, number[]>;
  recipNoAcct: Map<string, number[]>;
  recipWithAcct: Map<string, number[]>;
}

function createOwnerBucket(): OwnerBucket {
  return { both: new Map(), acctNoRecip: new Map(), acctWithRecip: new Map(), recipNoAcct: new Map(), recipWithAcct: new Map() };
}

function indexOwnerCandidate(
  bucket: OwnerBucket,
  twinKey: string,
  knownAcct: string | undefined,
  printedAcct: string | undefined,
  recip: string | undefined,
  index: number,
): void {
  if (printedAcct !== undefined && recip !== undefined) {
    pushIdx(bucket.both, JSON.stringify([twinKey, printedAcct, recip]), index);
    pushIdx(bucket.acctWithRecip, JSON.stringify([twinKey, printedAcct]), index);
    pushIdx(bucket.recipWithAcct, JSON.stringify([twinKey, recip]), index);
  } else if (printedAcct !== undefined) {
    pushIdx(bucket.acctNoRecip, JSON.stringify([twinKey, printedAcct]), index);
  } else if (knownAcct !== undefined && recip !== undefined) {
    pushIdx(bucket.both, JSON.stringify([twinKey, knownAcct, recip]), index);
    pushIdx(bucket.recipWithAcct, JSON.stringify([twinKey, recip]), index);
  } else if (recip !== undefined) {
    pushIdx(bucket.recipNoAcct, JSON.stringify([twinKey, recip]), index);
  }
}

function claimOwnerCandidate(
  bucket: OwnerBucket,
  twinKey: string,
  knownAcct: string | undefined,
  printedAcct: string | undefined,
  recip: string | undefined,
  claimed: Uint8Array,
): number | undefined {
  if (printedAcct !== undefined && recip !== undefined) {
    return (
      popFree(bucket.both, JSON.stringify([twinKey, printedAcct, recip]), claimed) ??
      popFree(bucket.acctNoRecip, JSON.stringify([twinKey, printedAcct]), claimed) ??
      popFree(bucket.recipNoAcct, JSON.stringify([twinKey, recip]), claimed)
    );
  }
  if (printedAcct !== undefined) {
    return (
      popFree(bucket.acctNoRecip, JSON.stringify([twinKey, printedAcct]), claimed) ??
      popFree(bucket.acctWithRecip, JSON.stringify([twinKey, printedAcct]), claimed)
    );
  }
  if (knownAcct !== undefined && recip !== undefined) {
    return (
      popFree(bucket.both, JSON.stringify([twinKey, knownAcct, recip]), claimed) ??
      popFree(bucket.recipNoAcct, JSON.stringify([twinKey, recip]), claimed)
    );
  }
  if (recip !== undefined) {
    return (
      popFree(bucket.recipNoAcct, JSON.stringify([twinKey, recip]), claimed) ??
      popFree(bucket.recipWithAcct, JSON.stringify([twinKey, recip]), claimed)
    );
  }
  return undefined;
}

export function matchOwnerlessRecords<T>(
  existing: readonly T[],
  incoming: readonly T[],
  identityOf: (record: T) => CompatibleIdentity,
  config: OwnerlessMatchConfig<T>,
  matched: Map<number, number>,
  claimed: Uint8Array,
): void {
  const unattributed = createOwnerBucket();
  const confirmed = createOwnerBucket();
  existing.forEach((record, index) => {
    if (claimed[index]) return;
    const state = recordOwnerState(record, config.ownerField);
    const id = identityOf(record);
    const knownAcct = id.accountLast4;
    const printedAcct = printedAccountOf(record, id);
    const recip = id.recipientName;
    if (printedAcct === undefined && recip === undefined) return;
    const twinKey = config.twinKeyOf(record);
    if (state.unattributed) indexOwnerCandidate(unattributed, twinKey, knownAcct, printedAcct, recip, index);
    else if (state.confirmed !== undefined) indexOwnerCandidate(confirmed, twinKey, knownAcct, printedAcct, recip, index);
  });
  incoming.forEach((record, i) => {
    if (matched.has(i)) return;
    const state = recordOwnerState(record, config.ownerField);
    const id = identityOf(record);
    const knownAcct = id.accountLast4;
    const printedAcct = printedAccountOf(record, id);
    const recip = id.recipientName;
    if (printedAcct === undefined && recip === undefined) return;
    const twinKey = config.twinKeyOf(record);
    const target = state.unattributed ? confirmed : state.confirmed !== undefined ? unattributed : undefined;
    if (!target) return;
    const existingIndex = claimOwnerCandidate(target, twinKey, knownAcct, printedAcct, recip, claimed);
    if (existingIndex === undefined) return;
    claimed[existingIndex] = 1;
    matched.set(i, existingIndex);
  });
}

export function enrichOwnerPatch(existing: unknown, incoming: unknown, ownerField: OwnerField): Record<string, string> {
  const patch: Record<string, string> = {};
  if (typeof existing !== "object" || existing === null || typeof incoming !== "object" || incoming === null) return patch;
  const existingState = recordOwnerState(existing, ownerField);
  const incomingState = recordOwnerState(incoming, ownerField);
  if (existingState.unattributed && incomingState.confirmed !== undefined) {
    if (incomingState.explicit !== undefined) patch[ownerField] = incomingState.explicit;
    const rawIncomingHint: unknown = Reflect.get(incoming, "ownerHint");
    const rawExistingHint: unknown = Reflect.get(existing, "ownerHint");
    if (
      typeof rawIncomingHint === "string" &&
      CONFIRMED_OWNERS.has(rawIncomingHint) &&
      (rawExistingHint === undefined || rawExistingHint === "unknown")
    ) {
      patch.ownerHint = rawIncomingHint;
    }
  } else if (
    existingState.explicit === undefined &&
    existingState.confirmed !== undefined &&
    incomingState.explicit === existingState.confirmed
  ) {
    patch[ownerField] = incomingState.explicit;
  }
  return patch;
}

interface ConflictEntry {
  owner: string;
  recip: string | undefined;
}

export class OwnerConflictIndex<T> {
  private readonly entries = new Map<string, ConflictEntry[]>();
  private readonly bySlot = new Map<number, { key: string; entry: ConflictEntry }>();

  constructor(
    private readonly identityOf: (record: T) => CompatibleIdentity,
    private readonly config: OwnerlessMatchConfig<T>,
  ) {}

  set(slot: number, record: T): void {
    const prev = this.bySlot.get(slot);
    if (prev) {
      const list = this.entries.get(prev.key);
      if (list) {
        const idx = list.indexOf(prev.entry);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) this.entries.delete(prev.key);
      }
      this.bySlot.delete(slot);
    }
    const state = recordOwnerState(record, this.config.ownerField);
    if (!state.confirmed) return;
    const id = this.identityOf(record);
    const acct = printedAccountOf(record, id);
    if (!acct) return;
    const key = JSON.stringify([this.config.twinKeyOf(record), acct]);
    const entry: ConflictEntry = { owner: state.confirmed, recip: id.recipientName };
    const list = this.entries.get(key);
    if (list) list.push(entry);
    else this.entries.set(key, [entry]);
    this.bySlot.set(slot, { key, entry });
  }

  findConflict(record: T): OwnerConflictMatch<T> | undefined {
    const state = recordOwnerState(record, this.config.ownerField);
    if (!state.confirmed) return undefined;
    const id = this.identityOf(record);
    const acct = printedAccountOf(record, id);
    if (!acct) return undefined;
    const key = JSON.stringify([this.config.twinKeyOf(record), acct]);
    const list = this.entries.get(key);
    if (!list) return undefined;
    for (const prior of list) {
      if (prior.owner === state.confirmed) continue;
      if (prior.recip !== undefined && id.recipientName !== undefined && prior.recip !== id.recipientName) continue;
      return { accountLast4: acct, existingOwner: prior.owner, incomingOwner: state.confirmed, record };
    }
    return undefined;
  }
}
