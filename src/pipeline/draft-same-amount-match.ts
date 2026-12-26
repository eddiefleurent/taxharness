import { isRecord } from "../tax/core/guards.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { ScopeIndex } from "./statement-lifecycle-index.js";
import { normalizeLifecycleParty, type ScopeKey, scopesCompatible } from "./statement-scope.js";

interface SameAmountEntry {
  data: object;
  signature: string;
  meta: RecordLifecycleMeta;
}

const PARTY_FIELDS = ["employer", "payer", "broker", "payerName", "lenderName", "corporation"];

function directSignatureScope(meta: RecordLifecycleMeta): ScopeKey {
  return { party: "same-signature", ownerHint: meta.ownerHint ?? null, recipient: meta.recipient, account: meta.account };
}

function strippedSignatureScope(meta: RecordLifecycleMeta): ScopeKey {
  return { party: "same-signature", ownerHint: meta.ownerHint ?? null, recipient: meta.recipient, account: null };
}

function scopePair(original: RecordLifecycleMeta, corrected: RecordLifecycleMeta): [ScopeKey, ScopeKey] {
  const mixedTokens = isTokenizedAccountId(original.account ?? undefined) !== isTokenizedAccountId(corrected.account ?? undefined);
  const scope = (meta: RecordLifecycleMeta): ScopeKey =>
    mixedTokens && isTokenizedAccountId(meta.account ?? undefined) ? strippedSignatureScope(meta) : directSignatureScope(meta);
  return [scope(original), scope(corrected)];
}

class SameSignatureStrongIndex {
  private readonly tokDirect = new ScopeIndex();
  private readonly tokStripped = new ScopeIndex();
  private readonly nonTokDirect = new ScopeIndex();

  add(meta: RecordLifecycleMeta): void {
    if (isTokenizedAccountId(meta.account ?? undefined)) {
      this.tokDirect.add(directSignatureScope(meta));
      this.tokStripped.add(strippedSignatureScope(meta));
    } else {
      this.nonTokDirect.add(directSignatureScope(meta));
    }
  }

  hasStrongMatch(meta: RecordLifecycleMeta): boolean {
    if (isTokenizedAccountId(meta.account ?? undefined)) {
      return this.tokDirect.hasStrongMatch(directSignatureScope(meta)) || this.nonTokDirect.hasStrongMatch(strippedSignatureScope(meta));
    }
    const direct = directSignatureScope(meta);
    return this.nonTokDirect.hasStrongMatch(direct) || this.tokStripped.hasStrongMatch(direct);
  }
}

function groupBySignature(entries: readonly SameAmountEntry[]): Map<string, SameAmountEntry[]> {
  const grouped = new Map<string, SameAmountEntry[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.signature);
    if (list) list.push(entry);
    else grouped.set(entry.signature, [entry]);
  }
  return grouped;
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
  const originalsBySig = groupBySignature(originals);
  const correctionsBySig = groupBySignature(corrections);
  const claimedSet = new Set<SameAmountEntry>();
  const claimantSet = new Set<SameAmountEntry>();

  for (const [sig, sigOriginals] of originalsBySig) {
    const sigCorrections = correctionsBySig.get(sig);
    if (!sigCorrections) continue;
    const corrIndex = new SameSignatureStrongIndex();
    for (const corrected of sigCorrections) corrIndex.add(corrected.meta);
    const claimedIndex = new SameSignatureStrongIndex();
    let anyClaimed = false;
    for (const original of sigOriginals) {
      if (corrIndex.hasStrongMatch(original.meta)) {
        claimedSet.add(original);
        claimedIndex.add(original.meta);
        anyClaimed = true;
      }
    }
    if (!anyClaimed) continue;
    for (const corrected of sigCorrections) {
      if (claimedIndex.hasStrongMatch(corrected.meta)) claimantSet.add(corrected);
    }
  }

  const unclaimed = originals.filter((original) => !claimedSet.has(original));
  const unclaimedScopeIndex = new ScopeIndex();
  for (const original of unclaimed) unclaimedScopeIndex.add(statementScope(original, defaultParty));

  const unclaimedBySig = groupBySignature(unclaimed);
  const openBySig = new Map<string, SameAmountEntry[]>();
  for (const corrected of corrections) {
    if (claimantSet.has(corrected)) continue;
    if (!unclaimedBySig.has(corrected.signature)) continue;
    if (unclaimedScopeIndex.hasStrongMatch(statementScope(corrected, defaultParty))) continue;
    const list = openBySig.get(corrected.signature);
    if (list) list.push(corrected);
    else openBySig.set(corrected.signature, [corrected]);
  }

  const compatible: Compatible = (original, corrected) => scopesCompatible(...scopePair(original.meta, corrected.meta));
  const paired = new Set<object>();
  for (const [sig, sigOpen] of openBySig) {
    const sigUnclaimed = unclaimedBySig.get(sig);
    if (!sigUnclaimed || sigUnclaimed.length === 0) continue;
    sigOpen.sort(bySpecificity);
    const matching = maximumMatching(sigUnclaimed, sigOpen, compatible);
    for (const original of replaceableOriginals(sigUnclaimed, matching, compatible)) {
      const corrected = matching.get(original);
      if (corrected === undefined) continue;
      original.meta.lifecycle = "superseded_original";
      paired.add(corrected.data);
      paired.add(original.data);
    }
  }
  for (const { meta } of claimantSet) meta.matched = true;
  for (const original of claimedSet) {
    original.meta.matched = true;
    original.meta.lifecycle = "superseded_original";
  }
  return paired;
}
