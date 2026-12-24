import { isTokenizedAccountId } from "./dedupe-lots.js";
import type { RecordLifecycleMeta } from "./statement-lifecycle.js";
import { type ScopeKey, scopesCompatible, scopesStronglyMatch } from "./statement-scope.js";

interface SameAmountEntry {
  data: object;
  signature: string;
  meta: RecordLifecycleMeta;
}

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

export function pairSameAmountCorrections(entries: readonly SameAmountEntry[]): Set<object> {
  const originals = entries.filter((entry) => entry.meta.lifecycle === "normal");
  const corrections = entries.filter((entry) => entry.meta.lifecycle === "corrected");
  const strongly = (original: SameAmountEntry, corrected: SameAmountEntry) =>
    scopesStronglyMatch(...scopePair(original.meta, corrected.meta));
  const compatible = (original: SameAmountEntry, corrected: SameAmountEntry) =>
    original.signature === corrected.signature && scopesCompatible(...scopePair(original.meta, corrected.meta));
  const claimed = originals.filter((original) =>
    corrections.some((corrected) => original.signature === corrected.signature && strongly(original, corrected)),
  );
  const unclaimed = originals.filter((original) => !claimed.includes(original));
  const open = corrections.filter(
    (corrected) =>
      !originals.some(
        (original) => strongly(original, corrected) && (original.meta.account !== null || original.signature === corrected.signature),
      ),
  );
  const paired = new Set<object>();
  for (const corrected of open) {
    const candidates = unclaimed.filter((original) => !paired.has(original.data) && compatible(original, corrected));
    const peers = open.filter((peer) => !paired.has(peer.data) && candidates.some((original) => compatible(original, peer)));
    const original = candidates[0];
    if (original === undefined || candidates.length > peers.length) continue;
    original.meta.lifecycle = "superseded_original";
    paired.add(corrected.data);
    paired.add(original.data);
  }
  for (const original of claimed) original.meta.lifecycle = "superseded_original";
  return paired;
}
