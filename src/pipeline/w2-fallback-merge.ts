import { type W2, W2Schema } from "../tax/core/schemas.js";
import { w2TwinKey } from "./dedupe-w2.js";
import { extractRecordIdentity, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";

const twinKey = withCorrectedDedupKey(w2TwinKey);
const isFallback = (row: W2) => row.owner === "primary" && row.ownerFallback === true && row.ownerUncertain !== true;
type Identity = ReturnType<typeof extractRecordIdentity>;
type W2FallbackRow = {
  owner?: W2["owner"];
  ownerUncertain?: boolean;
  ownerFallback?: true;
  ownerHint?: W2["ownerHint"];
  recipientName?: string;
  accountLast4?: string;
  accountLast4Inferred?: boolean;
};

function matchPriority(left: Identity, right: Identity): number {
  if (left.accountLast4 === right.accountLast4 && left.recipientName === right.recipientName) return 0;
  if (left.accountLast4 && left.accountLast4 === right.accountLast4) return 1;
  if (left.recipientName && left.recipientName === right.recipientName) return 2;
  return 3;
}

export function resolveW2FallbackCopies<T extends W2FallbackRow>(existing: readonly T[], incoming: readonly T[]) {
  const original = new WeakMap<T, T>();
  if (existing.length === 0 || incoming.length === 0) return { existing, incoming, original };
  const parsedExisting = existing.map((row) => {
    const parsed = W2Schema.safeParse(row);
    return parsed.success ? parsed.data : undefined;
  });
  const parsedIncoming = incoming.map((row) => {
    const parsed = W2Schema.safeParse(row);
    return parsed.success ? parsed.data : undefined;
  });
  if (!parsedExisting.some((row) => row && isFallback(row)) && !parsedIncoming.some((row) => row && isFallback(row))) {
    return { existing, incoming, original };
  }
  const resolved = new Map<string, { row: T; parsed: W2; batch: "existing" | "incoming"; identity: Identity }[]>();
  const claimed = new Set<T>();
  for (const [rows, parsedRows, batch] of [
    [existing, parsedExisting, "existing"],
    [incoming, parsedIncoming, "incoming"],
  ] as const) {
    rows.forEach((row, index) => {
      const parsed = parsedRows[index];
      if (!parsed || isFallback(parsed) || parsed.ownerUncertain === true) return;
      const key = twinKey(parsed);
      const candidates = resolved.get(key) ?? [];
      candidates.push({ row, parsed, batch, identity: extractRecordIdentity(parsed) });
      resolved.set(key, candidates);
    });
  }
  const attribute = (rows: readonly T[], parsedRows: readonly (W2 | undefined)[], batch: "existing" | "incoming"): readonly T[] => {
    let changed = false;
    const updated = [...rows];
    const choices = rows.flatMap((row, index) => {
      const parsed = parsedRows[index];
      if (!parsed || !isFallback(parsed)) return [];
      const identity = extractRecordIdentity(parsed);
      const { accountLast4, recipientName } = identity;
      const candidates = resolved
        .get(twinKey(parsed))
        ?.filter(
          ({ identity: donorId }) =>
            (!accountLast4 || !donorId.accountLast4 || accountLast4 === donorId.accountLast4) &&
            (!recipientName || !donorId.recipientName || recipientName === donorId.recipientName),
        );
      if (
        !candidates ||
        new Set(candidates.map(({ parsed: donorParsed }) => donorParsed.owner)).size > 1 ||
        new Set(candidates.flatMap(({ identity: donorId }) => donorId.accountLast4 ?? [])).size > 1 ||
        new Set(candidates.flatMap(({ identity: donorId }) => donorId.recipientName ?? [])).size > 1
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
        const attributed: T = {
          ...row,
          owner: donor.parsed.owner,
          ...(donor.parsed.ownerHint ? { ownerHint: donor.parsed.ownerHint } : {}),
          ...(!identity.recipientName && donor.parsed.recipientName ? { recipientName: donor.parsed.recipientName } : {}),
          ...(donor.parsed.accountLast4 && donor.identity.accountLast4 && !identity.accountLast4
            ? { accountLast4: donor.parsed.accountLast4, accountLast4Inferred: true }
            : {}),
        };
        delete attributed.ownerFallback;
        if (attributed.ownerHint === "unknown") delete attributed.ownerHint;
        original.set(attributed, row);
        updated[index] = attributed;
        changed = true;
      }
    }
    return changed ? updated : rows;
  };
  return { existing: attribute(existing, parsedExisting, "existing"), incoming: attribute(incoming, parsedIncoming, "incoming"), original };
}
