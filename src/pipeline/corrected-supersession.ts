import { isRecord } from "../tax/core/guards.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { type EventDateKey, form3921DatesCompatible, normalizeLifecycleParty, type ScopeKey, scopesCompatible } from "./statement-scope.js";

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

export function hasCompatibleCorrectedScope(candidate: ScopeKey, incomingCorrectedScopes: readonly ScopeKey[]): boolean {
  return incomingCorrectedScopes.some((incoming) => scopesCompatible(candidate, incoming));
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
}): ScopeKey[] {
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
  const scopes: ScopeKey[] = [];
  for (let index = 0; index < args.incoming.length; index++) {
    const record = args.incoming[index];
    if (record === undefined || args.isExcluded?.(record, index) || !args.isCorrected(record, index)) continue;
    const parsed = args.parsedOf(record, index);
    if (!parsed) continue;
    const key = args.keyOf(record, index);
    const excess = (incomingCountByKey.get(key) ?? 0) > (args.existingCountByKey.get(key) ?? 0);
    if (excess || args.includeUnverified?.(parsed, record, index)) {
      scopes.push(capitalLotSupersessionScope(parsed));
    }
  }
  return scopes;
}

export function demotePriorCorrectedLifecycles<T extends object>(
  existing: readonly LifecycleDemotionEntry<T>[],
  incoming: readonly LifecycleDemotionEntry<T>[],
  defaultParty = "",
  eventDatesOf?: (record: T) => EventDateKey,
): void {
  const incomingCorrected = incoming
    .filter((entry) => entry.meta.lifecycle === "corrected")
    .map((entry) => ({ scope: draftRecordScope(entry.data, entry.meta, defaultParty), dates: eventDatesOf?.(entry.data) }));
  if (incomingCorrected.length === 0) return;
  for (const entry of existing) {
    if (entry.meta.lifecycle !== "corrected") continue;
    const priorScope = draftRecordScope(entry.data, entry.meta, defaultParty);
    const priorDates = eventDatesOf?.(entry.data);
    if (
      incomingCorrected.some(
        (inc) =>
          scopesCompatible(priorScope, inc.scope) &&
          (!eventDatesOf || (priorDates !== undefined && inc.dates !== undefined && form3921DatesCompatible(priorDates, inc.dates))),
      )
    ) {
      entry.meta.lifecycle = "normal";
    }
  }
}
