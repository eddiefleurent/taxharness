import { isRecord } from "../tax/core/guards.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { normalizeLifecycleParty, type ScopeKey, scopesCompatible, scopesStronglyMatch } from "./statement-scope.js";

interface SameAmountEntry {
  data: object;
  signature: string;
  meta: RecordLifecycleMeta;
}

const PARTY_FIELDS = ["employer", "payer", "broker", "payerName", "lenderName", "corporation"];

function scopePair(original: RecordLifecycleMeta, corrected: RecordLifecycleMeta): [ScopeKey, ScopeKey] {
  const mixedTokens = isTokenizedAccountId(original.account ?? undefined) !== isTokenizedAccountId(corrected.account ?? undefined);
  const scope = (meta: RecordLifecycleMeta): ScopeKey => ({
    party: "same-signature",
    ownerHint: meta.ownerHint ?? null,
    recipient: meta.recipient,
    account: mixedTokens && isTokenizedAccountId(meta.account ?? undefined) ? null : meta.account,
  });
  return [scope(original), scope(corrected)];
}

function statementScope({ data, meta }: SameAmountEntry, defaultParty: string): ScopeKey {
  const fields = isRecord(data) ? data : {};
  const text = (key: string) => (typeof fields[key] === "string" ? fields[key] : "");
  const party = normalizeLifecycleParty(PARTY_FIELDS.map(text).find((value) => value !== "") ?? defaultParty);
  const owner = text("owner") || text("recipient");
  const form = fields.source === "crypto" ? "crypto" : "";
  return {
    party: party && `${form}:${party}`,
    ...(owner ? { owner } : {}),
    ownerHint: meta.ownerHint ?? null,
    recipient: meta.recipient,
    account: meta.account,
  };
}

type Matching = Map<SameAmountEntry, SameAmountEntry>;
type Compatible = (original: SameAmountEntry, corrected: SameAmountEntry) => boolean;

function maximumMatching(originals: readonly SameAmountEntry[], corrections: readonly SameAmountEntry[], compatible: Compatible): Matching {
  const matching: Matching = new Map();
  const assign = (corrected: SameAmountEntry, visited: Set<SameAmountEntry>): boolean => {
    for (const original of originals) {
      if (visited.has(original) || !compatible(original, corrected)) continue;
      visited.add(original);
      const holder = matching.get(original);
      if (holder === undefined || assign(holder, visited)) {
        matching.set(original, corrected);
        return true;
      }
    }
    return false;
  };
  for (const corrected of corrections) assign(corrected, new Set());
  return matching;
}

function replaceableOriginals(originals: readonly SameAmountEntry[], matching: Matching, compatible: Compatible): SameAmountEntry[] {
  const interchangeable = new Set(originals.filter((original) => !matching.has(original)));
  for (const spare of interchangeable) {
    for (const [original, corrected] of matching) {
      if (compatible(spare, corrected)) interchangeable.add(original);
    }
  }
  return originals.filter((original) => !interchangeable.has(original));
}

function bySpecificity(left: SameAmountEntry, right: SameAmountEntry): number {
  const rank = ({ meta }: SameAmountEntry) => (meta.account ? 4 : 0) + (meta.recipient ? 2 : 0) + (meta.ownerHint ? 1 : 0);
  return rank(right) - rank(left);
}

export function pairSameAmountCorrections(entries: readonly SameAmountEntry[], defaultParty = ""): Set<object> {
  const originals = entries.filter((entry) => entry.meta.lifecycle === "normal");
  const corrections = entries.filter((entry) => entry.meta.lifecycle === "corrected");
  const strongly: Compatible = (original, corrected) =>
    original.signature === corrected.signature
      ? scopesStronglyMatch(...scopePair(original.meta, corrected.meta))
      : scopesStronglyMatch(statementScope(original, defaultParty), statementScope(corrected, defaultParty));
  const compatible: Compatible = (original, corrected) =>
    original.signature === corrected.signature && scopesCompatible(...scopePair(original.meta, corrected.meta));
  const claims: Compatible = (original, corrected) => original.signature === corrected.signature && strongly(original, corrected);
  const claimed = originals.filter((original) => corrections.some((corrected) => claims(original, corrected)));
  const claimants = corrections.filter((corrected) => claimed.some((original) => claims(original, corrected)));
  const unclaimed = originals.filter((original) => !claimed.includes(original));
  const open = corrections
    .filter((corrected) => !claimants.includes(corrected) && !unclaimed.some((original) => strongly(original, corrected)))
    .sort(bySpecificity);
  const matching = maximumMatching(unclaimed, open, compatible);
  const paired = new Set<object>();
  for (const original of replaceableOriginals(unclaimed, matching, compatible)) {
    const corrected = matching.get(original);
    if (corrected === undefined) continue;
    original.meta.lifecycle = "superseded_original";
    paired.add(corrected.data);
    paired.add(original.data);
  }
  for (const { meta } of [...claimants, ...claimed]) meta.matched = true;
  for (const original of claimed) original.meta.lifecycle = "superseded_original";
  return paired;
}
