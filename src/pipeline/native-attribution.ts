import { isNonNullObject } from "../tax/core/guards.js";
import type { NativeRecordSinks } from "./ingest-records.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import type { RecordIdentities, RecordOwners } from "./types.js";

export type RecordTwinGroups = Map<string, object[]>;

function propagateOwnerFromDonor(
  donor: object,
  target: object,
  donorOwnerHint: string | null | undefined,
  recordOwners?: RecordOwners,
): void {
  if (!isNonNullObject(donor) || !isNonNullObject(target)) return;
  if (typeof donor.owner === "string") target.owner = donor.owner;
  if (typeof donor.recipient === "string") target.recipient = donor.recipient;
  if ("ownerUncertain" in donor || "ownerUncertain" in target) {
    target.ownerUncertain = typeof donor.ownerUncertain === "boolean" ? donor.ownerUncertain : false;
  }
  if (!recordOwners) return;
  const resolvedOwner =
    recordOwners.get(donor) ??
    (typeof donor.owner === "string" ? donor.owner : typeof donor.recipient === "string" ? donor.recipient : (donorOwnerHint ?? undefined));
  if (resolvedOwner) recordOwners.set(target, resolvedOwner.trim().toLowerCase());
}

export function adoptNativeAttribution(
  groups: RecordTwinGroups,
  identities: RecordIdentities,
  lifecycles: RecordLifecycles,
  sinks: NativeRecordSinks,
  recordOwners?: RecordOwners,
): void {
  const attributionOf = (record: object) => {
    const meta = lifecycles.get(record);
    return [meta?.recipient ?? "", meta?.ownerHint ?? ""];
  };
  const isMoreAttributed = (rich: readonly string[], partial: readonly string[]): boolean =>
    partial.every((value, index) => value === "" || value === rich[index]) &&
    rich.some((value, index) => value !== "" && partial[index] === "");
  const adopted = new Set<object>();
  for (const twins of groups.values()) {
    const ranked = twins
      .map((record) => ({ record, attribution: attributionOf(record) }))
      .sort((a, b) => JSON.stringify(a.attribution).localeCompare(JSON.stringify(b.attribution)));
    const recipients = new Set(ranked.map(({ attribution }) => attribution[0]).filter((value) => value !== ""));
    const ownerHints = new Set(ranked.map(({ attribution }) => attribution[1]).filter((value) => value !== ""));
    const hasConflictingAttribution = recipients.size > 1 || ownerHints.size > 1;
    const maximal = ranked.filter((entry) => !ranked.some((other) => isMoreAttributed(other.attribution, entry.attribution)));
    for (const { record, attribution } of ranked) {
      const donor = maximal.find((other) => isMoreAttributed(other.attribution, attribution));
      if (!donor) continue;
      const identity = identities.get(donor.record);
      const own = lifecycles.get(record);
      const rich = lifecycles.get(donor.record);
      if (identity === undefined || !own || !rich) continue;
      identities.set(record, identity);
      lifecycles.set(record, { ...own, recipient: rich.recipient, ownerHint: rich.ownerHint });
      if (!hasConflictingAttribution) {
        propagateOwnerFromDonor(donor.record, record, rich.ownerHint, recordOwners);
      }
      adopted.add(record);
    }
  }
  const lists: object[][] = Object.values(sinks);
  for (const list of lists) list.sort((a, b) => Number(adopted.has(a)) - Number(adopted.has(b)));
}
