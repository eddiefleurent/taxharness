import { isRecord } from "../tax/core/guards.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { ScopeIndex } from "./statement-lifecycle-index.js";
import { canonicalIsoDate, type EventDateKey, normalizeLifecycleParty, type ScopeKey } from "./statement-scope.js";

export interface LifecycleDemotionEntry<T extends object = object> {
  data: T;
  meta: RecordLifecycleMeta;
}

const PARTY_FIELDS = [
  "employer",
  "payer",
  "creditor",
  "broker",
  "payerName",
  "lenderName",
  "lender",
  "marketplaceIdentifier",
  "entityName",
  "corporation",
];

function textField(data: object, key: string): string {
  if (!isRecord(data)) return "";
  const value = data[key];
  return typeof value === "string" ? value.trim() : "";
}

export function draftRecordParty(data: object, defaultParty = ""): string {
  return PARTY_FIELDS.map((key) => textField(data, key)).find((value) => value !== "") ?? defaultParty;
}

export function draftRecordScope(
  data: object,
  meta: Pick<RecordLifecycleMeta, "account" | "recipient" | "ownerHint">,
  defaultParty = "",
): ScopeKey {
  const party = normalizeLifecycleParty(draftRecordParty(data, defaultParty));
  const owner = textField(data, "owner") || textField(data, "recipient");
  const form = isRecord(data) && data.source === "crypto" ? "crypto" : "";
  return {
    party: party && `${form}:${party}`,
    ...(owner ? { owner } : {}),
    ownerHint: meta.ownerHint ?? null,
    recipient: meta.recipient,
    account: meta.account,
  };
}

interface CapitalLotScopeInput {
  broker?: string;
  source?: string;
  owner?: string;
  accountLast4?: string;
  accountId?: string;
  recipientName?: string;
  ownerHint?: string;
}

export function capitalLotSupersessionScope(lot: CapitalLotScopeInput): ScopeKey {
  return draftRecordScope(lot, {
    account: (lot.accountLast4 ?? lot.accountId)?.trim().replace(/^\*+(?=[<[])/, "") || null,
    recipient: lot.recipientName?.trim().replace(/\s+/g, " ").toLowerCase() || null,
    ownerHint: lot.ownerHint ?? null,
  });
}

export function hasCompatibleCorrectedScope(candidate: ScopeKey, incomingCorrectedScopes: ScopeIndex): boolean {
  return incomingCorrectedScopes.hasCompatible(candidate);
}

export function collectSupersedingCorrectedLotScopes<T, P extends CapitalLotScopeInput = CapitalLotScopeInput>(args: {
  existingCountByKey: ReadonlyMap<string, number>;
  incoming: readonly T[];
  keyOf: (record: T, index: number) => string;
  parsedOf: (record: T, index: number) => P | undefined;
  isCorrected: (record: T, index: number) => boolean;
  isExcluded?: (record: T, index: number) => boolean;
  countOf?: (record: T, index: number) => number;
  includeUnverified?: (parsed: P, record: T, index: number) => boolean;
}): ScopeIndex {
  const incomingCountByKey = new Map<string, number>();
  for (let index = 0; index < args.incoming.length; index++) {
    const record = args.incoming[index];
    if (record === undefined || args.isExcluded?.(record, index)) continue;
    const key = args.keyOf(record, index);
    const next = args.countOf
      ? Math.max(incomingCountByKey.get(key) ?? 0, args.countOf(record, index))
      : (incomingCountByKey.get(key) ?? 0) + 1;
    incomingCountByKey.set(key, next);
  }
  const scopes = new ScopeIndex();
  for (let index = 0; index < args.incoming.length; index++) {
    const record = args.incoming[index];
    if (record === undefined || args.isExcluded?.(record, index) || !args.isCorrected(record, index)) continue;
    const parsed = args.parsedOf(record, index);
    if (!parsed) continue;
    const key = args.keyOf(record, index);
    const excess = (incomingCountByKey.get(key) ?? 0) > (args.existingCountByKey.get(key) ?? 0);
    if (excess || args.includeUnverified?.(parsed, record, index)) {
      scopes.add(capitalLotSupersessionScope(parsed));
    }
  }
  return scopes;
}

const MISSING_DATE = "missing";
const ANY_DATE = "any";

function indexedDateKeys(date: string | undefined): readonly string[] {
  return [date === undefined ? MISSING_DATE : `on:${date}`, ANY_DATE];
}

function compatibleDateKeys(date: string | undefined): readonly string[] {
  return date === undefined ? [ANY_DATE] : [`on:${date}`, MISSING_DATE];
}

function eventDatePairs(dates: EventDateKey, keysOf: (date: string | undefined) => readonly string[]): string[] {
  const exercisedKeys = keysOf(canonicalIsoDate(dates.dateExercised));
  return keysOf(canonicalIsoDate(dates.dateGranted)).flatMap((granted) =>
    exercisedKeys.map((exercised) => JSON.stringify([granted, exercised])),
  );
}

class EventScopeIndex {
  private readonly byDatePair = new Map<string, ScopeIndex>();

  add(scope: ScopeKey, dates: EventDateKey): void {
    for (const pair of eventDatePairs(dates, indexedDateKeys)) {
      const index = this.byDatePair.get(pair) ?? new ScopeIndex();
      this.byDatePair.set(pair, index);
      index.add(scope);
    }
  }

  hasCompatible(scope: ScopeKey, dates: EventDateKey): boolean {
    return eventDatePairs(dates, compatibleDateKeys).some((pair) => this.byDatePair.get(pair)?.hasCompatible(scope) ?? false);
  }
}

function buildSupersessionMatcher<T extends object>(
  incomingCorrected: readonly LifecycleDemotionEntry<T>[],
  scopeOf: (entry: LifecycleDemotionEntry<T>) => ScopeKey,
  eventDatesOf?: (record: T) => EventDateKey,
): (prior: LifecycleDemotionEntry<T>) => boolean {
  if (eventDatesOf) {
    const eventIndex = new EventScopeIndex();
    for (const entry of incomingCorrected) eventIndex.add(scopeOf(entry), eventDatesOf(entry.data));
    return (prior) => eventIndex.hasCompatible(scopeOf(prior), eventDatesOf(prior.data));
  }
  const index = new ScopeIndex();
  for (const entry of incomingCorrected) index.add(scopeOf(entry));
  return (prior) => index.hasCompatible(scopeOf(prior));
}

export function demotePriorCorrectedLifecycles<T extends object>(
  existing: readonly LifecycleDemotionEntry<T>[],
  incoming: readonly LifecycleDemotionEntry<T>[],
  defaultParty = "",
  eventDatesOf?: (record: T) => EventDateKey,
): void {
  const incomingCorrected = incoming.filter((entry) => entry.meta.lifecycle === "corrected");
  if (incomingCorrected.length === 0) return;
  const isSuperseded = buildSupersessionMatcher(
    incomingCorrected,
    (entry) => draftRecordScope(entry.data, entry.meta, defaultParty),
    eventDatesOf,
  );
  for (const entry of existing) {
    if (entry.meta.lifecycle === "corrected" && isSuperseded(entry)) entry.meta.lifecycle = "normal";
  }
}
