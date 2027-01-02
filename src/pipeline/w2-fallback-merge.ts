import type { W2 } from "../tax/core/schemas.js";
import { w2TwinKey } from "./dedupe-w2.js";
import { extractRecordIdentity, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";

const twinKey = withCorrectedDedupKey(w2TwinKey);
const isFallback = (row: W2) => row.owner === "primary" && row.ownerFallback === true && row.ownerUncertain === undefined;
type Identity = ReturnType<typeof extractRecordIdentity>;

function matchPriority(left: Identity, right: Identity): number {
  if (left.accountLast4 === right.accountLast4 && left.recipientName === right.recipientName) return 0;
  if (left.accountLast4 && left.accountLast4 === right.accountLast4) return 1;
  if (left.recipientName && left.recipientName === right.recipientName) return 2;
  return 3;
}

export function resolveW2FallbackCopies(existing: readonly W2[], incoming: readonly W2[]) {
  const original = new WeakMap<W2, W2>();
  if (existing.length === 0 || incoming.length === 0 || (!existing.some(isFallback) && !incoming.some(isFallback))) {
    return { existing, incoming, original };
  }
  const resolved = new Map<string, { row: W2; batch: "existing" | "incoming"; identity: Identity }[]>();
  const claimed = new Set<W2>();
  for (const [rows, batch] of [
    [existing, "existing"],
    [incoming, "incoming"],
  ] as const) {
    for (const row of rows) {
      if (isFallback(row) || row.ownerUncertain) continue;
      const key = twinKey(row);
      const candidates = resolved.get(key) ?? [];
      candidates.push({ row, batch, identity: extractRecordIdentity(row) });
      resolved.set(key, candidates);
    }
  }
  const attribute = (rows: readonly W2[], batch: "existing" | "incoming") => {
    const updated = [...rows];
    const choices = rows.flatMap((row, index) => {
      if (!isFallback(row)) return [];
      const identity = extractRecordIdentity(row);
      const { accountLast4, recipientName } = identity;
      const candidates = resolved
        .get(twinKey(row))
        ?.filter(
          ({ identity }) =>
            (!accountLast4 || !identity.accountLast4 || accountLast4 === identity.accountLast4) &&
            (!recipientName || !identity.recipientName || recipientName === identity.recipientName),
        );
      if (
        !candidates ||
        new Set(candidates.map(({ row }) => row.owner)).size > 1 ||
        new Set(candidates.flatMap(({ identity }) => identity.accountLast4 ?? [])).size > 1 ||
        new Set(candidates.flatMap(({ identity }) => identity.recipientName ?? [])).size > 1
      )
        return [];
      const donors = candidates.filter((candidate) => candidate.batch !== batch);
      return donors.length ? [{ row, index, identity, donors }] : [];
    });
    for (const priority of [0, 1, 2, 3]) {
      for (const { row, index, identity, donors } of choices) {
        if (updated[index] !== row) continue;
        const donor = donors.find((candidate) => !claimed.has(candidate.row) && matchPriority(identity, candidate.identity) === priority);
        if (!donor) continue;
        claimed.add(donor.row);
        const { ownerFallback: _fallback, ...rest } = row;
        const attributed = {
          ...rest,
          owner: donor.row.owner,
          ...(donor.row.ownerHint ? { ownerHint: donor.row.ownerHint } : {}),
          ...(donor.row.recipientName ? { recipientName: donor.row.recipientName } : {}),
          ...(donor.row.accountLast4 && !identity.accountLast4 ? { accountLast4: donor.row.accountLast4 } : {}),
        };
        original.set(attributed, row);
        updated[index] = attributed;
      }
    }
    return updated;
  };
  return { existing: attribute(existing, "existing"), incoming: attribute(incoming, "incoming"), original };
}
