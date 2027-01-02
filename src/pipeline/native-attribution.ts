import { isNonNullObject } from "../tax/core/guards.js";
import type { NativeRecordSinks } from "./ingest-records.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import type { RecordIdentities, RecordOwners } from "./types.js";

export type RecordTwinGroups = Map<string, object[]>;

const OWNER_VALUES = new Set(["primary", "spouse", "joint"]);

function normalizedOwner(value: unknown): string {
  if (typeof value !== "string") return "";
  const owner = value.trim().toLowerCase();
  return OWNER_VALUES.has(owner) ? owner : "";
}

function explicitOwnerOf(record: object, recordOwners?: RecordOwners, ownerFallback = false): string {
  if (!isNonNullObject(record) || record.ownerUncertain === true || ownerFallback) return "";
  const mapped = normalizedOwner(recordOwners?.get(record));
  if (mapped) return mapped;
  const owner = normalizedOwner(record.owner);
  if (!owner) return "";
  const w2 = typeof record.employer === "string" || "box1WagesCents" in record;
  return w2 || "ownerUncertain" in record ? owner : "";
}

function ownerSignal(record: object, ownerHint: string | null | undefined, explicitOwner: string, ownerFallback = false): string {
  const explicit = normalizedOwner(explicitOwner);
  if (explicit) return explicit;
  const hint = normalizedOwner(ownerHint);
  if (hint) return hint;
  if (ownerFallback || !isNonNullObject(record)) return "";
  return normalizedOwner(record.owner) || normalizedOwner(record.recipient);
}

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
  const isMoreAttributed = (rich: readonly string[], partial: readonly string[]): boolean =>
    partial.every((value, index) => value === "" || value === rich[index]) &&
    rich.some((value, index) => value !== "" && partial[index] === "");
  const adopted = new Set<object>();
  for (const twins of groups.values()) {
    const ranked = twins
      .map((record) => {
        const meta = lifecycles.get(record);
        const ownerFallback = meta?.ownerFallback === true;
        const explicitOwner = explicitOwnerOf(record, recordOwners, ownerFallback);
        const ownerHint = normalizedOwner(meta?.ownerHint);
        const canonicalOwner = explicitOwner || ownerHint;
        const corroboratingHint = explicitOwner && ownerHint === explicitOwner ? ownerHint : "";
        const attribution = [meta?.recipient ?? "", canonicalOwner, explicitOwner, corroboratingHint];
        return { record, attribution, ownerHint, explicitOwner, owner: ownerSignal(record, meta?.ownerHint, explicitOwner, ownerFallback) };
      })
      .sort((a, b) => JSON.stringify(a.attribution).localeCompare(JSON.stringify(b.attribution)));
    const recipients = new Set(ranked.map(({ attribution }) => attribution[0]).filter((value) => value !== ""));
    const ownerHints = new Set(ranked.map(({ ownerHint }) => ownerHint).filter((value) => value !== ""));
    const explicitOwners = new Set(ranked.map(({ explicitOwner }) => explicitOwner).filter((value) => value !== ""));
    const canonicalOwners = new Set(ranked.map(({ attribution }) => attribution[1]).filter((value) => value !== ""));
    const hasConflictingAttribution = recipients.size > 1 || ownerHints.size > 1 || explicitOwners.size > 1 || canonicalOwners.size > 1;
    const maximal = ranked.filter((entry) => !ranked.some((other) => isMoreAttributed(other.attribution, entry.attribution)));
    for (const { record, attribution, explicitOwner } of ranked) {
      const candidates = maximal.filter((other) => isMoreAttributed(other.attribution, attribution));
      if (candidates.length === 0) continue;
      const own = lifecycles.get(record);
      const targetOwner = ownerSignal(record, own?.ownerHint, explicitOwner, own?.ownerFallback === true);
      const donor = (targetOwner ? candidates.find((other) => other.owner === targetOwner) : undefined) ?? candidates[0];
      if (!donor) continue;
      const identity = identities.get(donor.record);
      const rich = lifecycles.get(donor.record);
      if (identity === undefined || !own || !rich) continue;
      identities.set(record, identity);
      lifecycles.set(record, {
        ...own,
        recipient: rich.recipient,
        ownerHint: rich.ownerHint,
        ...(!hasConflictingAttribution && own.ownerFallback && !rich.ownerFallback ? { ownerFallback: false } : {}),
      });
      if (!hasConflictingAttribution) {
        if (own.ownerFallback && !rich.ownerFallback && isNonNullObject(record)) delete record.ownerFallback;
        propagateOwnerFromDonor(donor.record, record, rich.ownerHint, recordOwners);
      }
      adopted.add(record);
    }
  }
  const lists: object[][] = Object.values(sinks);
  for (const list of lists) list.sort((a, b) => Number(adopted.has(a)) - Number(adopted.has(b)));
}
