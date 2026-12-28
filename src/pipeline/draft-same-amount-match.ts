import { draftRecordScope } from "./corrected-supersession.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import { type FlowWork, matchSameAmountSignature } from "./same-amount-flow-match.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { ScopeIndex } from "./statement-lifecycle-index.js";
import type { ScopeKey } from "./statement-scope.js";

interface SameAmountEntry {
  data: object;
  signature: string;
  meta: RecordLifecycleMeta;
}

function directSignatureScope(meta: RecordLifecycleMeta): ScopeKey {
  return { party: "same-signature", ownerHint: meta.ownerHint ?? null, recipient: meta.recipient, account: meta.account };
}

function strippedSignatureScope(meta: RecordLifecycleMeta): ScopeKey {
  return { party: "same-signature", ownerHint: meta.ownerHint ?? null, recipient: meta.recipient, account: null };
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

export function pairSameAmountCorrections(entries: readonly SameAmountEntry[], defaultParty = "", work?: FlowWork): Set<object> {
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
  for (const original of unclaimed) unclaimedScopeIndex.add(draftRecordScope(original.data, original.meta, defaultParty));

  const unclaimedBySig = groupBySignature(unclaimed);
  const openBySig = new Map<string, SameAmountEntry[]>();
  for (const corrected of corrections) {
    if (claimantSet.has(corrected)) continue;
    if (!unclaimedBySig.has(corrected.signature)) continue;
    if (unclaimedScopeIndex.hasStrongMatch(draftRecordScope(corrected.data, corrected.meta, defaultParty))) continue;
    const list = openBySig.get(corrected.signature);
    if (list) list.push(corrected);
    else openBySig.set(corrected.signature, [corrected]);
  }

  const paired = new Set<object>();
  for (const [sig, sigOpen] of openBySig) {
    const sigUnclaimed = unclaimedBySig.get(sig);
    if (!sigUnclaimed || sigUnclaimed.length === 0) continue;
    const { supersededOriginals, pairedCorrections } = matchSameAmountSignature(sigUnclaimed, sigOpen, work);
    for (const original of supersededOriginals) {
      original.meta.lifecycle = "superseded_original";
      paired.add(original.data);
    }
    for (const corrected of pairedCorrections) {
      paired.add(corrected.data);
    }
  }
  for (const { meta } of claimantSet) meta.matched = true;
  for (const original of claimedSet) {
    original.meta.matched = true;
    original.meta.lifecycle = "superseded_original";
  }
  return paired;
}
