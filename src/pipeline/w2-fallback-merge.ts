import { isRecord } from "../tax/core/guards.js";
import type { W2 } from "../tax/core/schemas.js";
import { w2TwinKey } from "./dedupe-w2.js";
import { extractRecordIdentity, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";

const twinKey = withCorrectedDedupKey(w2TwinKey);
const isFallback = (row: W2) => row.owner === "primary" && row.ownerFallback === true && row.ownerUncertain === undefined;

export function confirmMergedW2Owner<T>(existing: T, incoming: T): T {
  if (
    !isRecord(existing) ||
    !isRecord(incoming) ||
    existing.owner !== "primary" ||
    existing.ownerFallback !== true ||
    incoming.owner !== "primary" ||
    incoming.ownerFallback === true ||
    incoming.ownerUncertain === true
  )
    return existing;
  const { ownerFallback: _fallback, ...confirmed } = existing;
  return confirmed as T;
}

export function resolveW2FallbackCopies(existing: readonly W2[], incoming: readonly W2[]) {
  const original = new WeakMap<W2, W2>();
  if (existing.length === 0 || incoming.length === 0 || (!existing.some(isFallback) && !incoming.some(isFallback))) {
    return { existing, incoming, original };
  }
  const resolved = new Map<string, { row: W2; batch: "existing" | "incoming"; identity: ReturnType<typeof extractRecordIdentity> }[]>();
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
  const attribute = (row: W2, batch: "existing" | "incoming"): W2 => {
    if (!isFallback(row)) return row;
    const { accountLast4, recipientName } = extractRecordIdentity(row);
    const candidates = resolved
      .get(twinKey(row))
      ?.filter(
        ({ identity }) =>
          (!accountLast4 || !identity.accountLast4 || accountLast4 === identity.accountLast4) &&
          (!recipientName || !identity.recipientName || recipientName === identity.recipientName),
      );
    const donor = candidates?.find((candidate) => candidate.batch !== batch && !claimed.has(candidate.row));
    if (
      !donor ||
      !candidates ||
      candidates.some(({ row: candidate }) => candidate.owner !== donor.row.owner) ||
      new Set(candidates.flatMap(({ identity }) => identity.accountLast4 ?? [])).size > 1 ||
      new Set(candidates.flatMap(({ identity }) => identity.recipientName ?? [])).size > 1
    )
      return row;
    claimed.add(donor.row);
    const { ownerFallback: _fallback, ...rest } = row;
    const updated = {
      ...rest,
      owner: donor.row.owner,
      ...(donor.row.ownerHint ? { ownerHint: donor.row.ownerHint } : {}),
      ...(donor.row.recipientName ? { recipientName: donor.row.recipientName } : {}),
      ...(donor.row.accountLast4 && !accountLast4 ? { accountLast4: donor.row.accountLast4 } : {}),
    };
    original.set(updated, row);
    return updated;
  };
  return {
    existing: existing.map((row) => attribute(row, "existing")),
    incoming: incoming.map((row) => attribute(row, "incoming")),
    original,
  };
}
