import { isRecord } from "../tax/core/guards.js";
import type { LifecycleDraftKind } from "./draft-lifecycle-merge.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { type EventDateKey, form3921DatesCompatible, normalizeLifecycleParty, type ScopeKey, scopesCompatible } from "./statement-scope.js";

const MASKED_TOKEN_PREFIX = /^\*+(?=[<[])/;

export interface LifecycleDemotionEntry<T extends object = object> {
  data: T;
  meta: RecordLifecycleMeta;
}

function textProp(record: object, key: string): string {
  if (!isRecord(record) || !(key in record)) return "";
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function optionalTextProp(record: object, key: string): string | undefined {
  const value = textProp(record, key);
  return value.length > 0 ? value : undefined;
}

function partyForDraftKind(kind: LifecycleDraftKind, record: object): string {
  switch (kind) {
    case "w2s":
      return normalizeLifecycleParty(textProp(record, "employer"));
    case "form1099Ints":
    case "form1099Divs":
    case "form1099Rs":
    case "form1099Necs":
    case "form1099Miscs":
      return normalizeLifecycleParty(textProp(record, "payer"));
    case "capitalLots": {
      const party = normalizeLifecycleParty(textProp(record, "broker"));
      if (!party) return "";
      const source = isRecord(record) && record.source === "crypto" ? "crypto" : "1099-b";
      return `${source}:${party}`;
    }
    case "form1099Gs":
    case "form1099Ks":
    case "formW2Gs":
    case "form1099Qs":
    case "form1099SAs":
      return normalizeLifecycleParty(textProp(record, "payerName"));
    case "form1098Es":
      return normalizeLifecycleParty(textProp(record, "lenderName"));
    case "form1098s":
      return normalizeLifecycleParty(textProp(record, "lender"));
    case "form1095As":
      return normalizeLifecycleParty(textProp(record, "marketplaceIdentifier") || "Marketplace");
    case "ssa1099s":
      return normalizeLifecycleParty("SSA");
    case "scheduleK1s":
      return normalizeLifecycleParty(textProp(record, "entityName"));
    case "isoExercises":
      return normalizeLifecycleParty(textProp(record, "corporation"));
  }
}

function ownerForDraftKind(kind: LifecycleDraftKind, record: object): string | undefined {
  if (kind === "ssa1099s") return optionalTextProp(record, "recipient");
  if (kind === "form1098s" || kind === "form1095As" || kind === "isoExercises") return undefined;
  return optionalTextProp(record, "owner");
}

function scopeForDraftKind(kind: LifecycleDraftKind, record: object, meta: RecordLifecycleMeta): ScopeKey {
  const owner = ownerForDraftKind(kind, record);
  return {
    party: partyForDraftKind(kind, record),
    ...(owner !== undefined ? { owner } : {}),
    ...(meta.ownerHint ? { ownerHint: meta.ownerHint } : {}),
    account: meta.account,
    recipient: meta.recipient,
  };
}

function isoEventDates(record: object): EventDateKey {
  return { dateGranted: optionalTextProp(record, "dateGranted"), dateExercised: optionalTextProp(record, "dateExercised") };
}

export function capitalLotSupersessionScope(record: object): ScopeKey {
  const account =
    (optionalTextProp(record, "accountLast4") ?? optionalTextProp(record, "accountId"))?.replace(MASKED_TOKEN_PREFIX, "") ?? null;
  const recipient = optionalTextProp(record, "recipientName")?.replace(/\s+/g, " ").toLowerCase() ?? null;
  const rawHint = optionalTextProp(record, "ownerHint")?.toLowerCase();
  const ownerHint = rawHint === "primary" || rawHint === "spouse" || rawHint === "joint" ? rawHint : undefined;
  const owner = optionalTextProp(record, "owner");
  return {
    party: partyForDraftKind("capitalLots", record),
    ...(owner !== undefined ? { owner } : {}),
    ...(ownerHint !== undefined ? { ownerHint } : {}),
    account,
    recipient,
  };
}

export function hasCompatibleCorrectedScope(candidate: ScopeKey, incomingCorrectedScopes: readonly ScopeKey[]): boolean {
  return incomingCorrectedScopes.some((incoming) => scopesCompatible(candidate, incoming));
}

export function demotePriorCorrectedLifecycles<T extends object>(
  existing: readonly LifecycleDemotionEntry<T>[],
  incoming: readonly LifecycleDemotionEntry<T>[],
  options: { scopeOf: (record: T, meta: RecordLifecycleMeta) => ScopeKey; eventDatesOf?: (record: T) => EventDateKey },
): void {
  const incomingCorrected: Array<{ scope: ScopeKey; dates?: EventDateKey }> = [];
  for (const entry of incoming) {
    if (entry.meta.lifecycle !== "corrected") continue;
    incomingCorrected.push({
      scope: options.scopeOf(entry.data, entry.meta),
      ...(options.eventDatesOf ? { dates: options.eventDatesOf(entry.data) } : {}),
    });
  }
  if (incomingCorrected.length === 0) return;
  for (const entry of existing) {
    if (entry.meta.lifecycle !== "corrected") continue;
    const priorScope = options.scopeOf(entry.data, entry.meta);
    const priorDates = options.eventDatesOf?.(entry.data);
    const matched = incomingCorrected.some(
      (inc) =>
        scopesCompatible(priorScope, inc.scope) &&
        (!options.eventDatesOf || (priorDates !== undefined && inc.dates !== undefined && form3921DatesCompatible(priorDates, inc.dates))),
    );
    if (matched) entry.meta.lifecycle = "normal";
  }
}

export function demotePriorCorrectedDraftEntries(
  kind: LifecycleDraftKind,
  entries: readonly (LifecycleDemotionEntry & { batch: "existing" | "incoming" })[],
): void {
  const existing = entries.filter((entry) => entry.batch === "existing");
  const incoming = entries.filter((entry) => entry.batch === "incoming");
  demotePriorCorrectedLifecycles(existing, incoming, {
    scopeOf: (record, meta) => scopeForDraftKind(kind, record, meta),
    ...(kind === "isoExercises" ? { eventDatesOf: isoEventDates } : {}),
  });
}
