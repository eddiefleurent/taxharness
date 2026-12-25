import type { Form3921Record } from "../ai/index.js";
import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import { form3921DedupKey } from "./dedupe.js";
import { reconcileCrossBatchKind, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";

export interface MergeWarningEntry {
  filename: string;
  message: string;
}

interface IsoMergeOutcome {
  isoBargainElementCents: number;
  isoExercises?: Form3921Record[];
  added: number;
  skipped: number;
  keptIncoming: Form3921Record[];
  warnings: MergeWarningEntry[];
  lifecycleWarnings: MergeWarningEntry[];
}

function uniqueIsoId(id: string, taken: ReadonlySet<string>): string {
  if (!taken.has(id)) return id;
  let suffix = 2;
  while (taken.has(`${id}~${suffix}`)) suffix += 1;
  return `${id}~${suffix}`;
}

function isoKeyOrder(left: Form3921Record, right: Form3921Record): number {
  return form3921DedupKey(left).localeCompare(form3921DedupKey(right)) || left.id.localeCompare(right.id);
}

export function mergeIso(existing: number, incoming: number, warnings: MergeWarningEntry[], filename = "Add to current return"): number {
  if (incoming <= 0) return existing;
  if (existing <= 0 || existing === incoming) return incoming;
  const kept = Math.max(existing, incoming);
  warnings.push({
    filename,
    message: `New documents report an ISO bargain element of ${formatUsd(incoming)} and the return already has ${formatUsd(existing)}. Kept ${formatUsd(kept)}; review Form 6251 line 2i against every Form 3921.`,
  });
  return kept;
}

interface IsoDraftFields {
  isoBargainElementCents?: number;
  isoExercises?: Form3921Record[];
}

export function mergeDraftIso(existing: IsoDraftFields, incoming: IsoDraftFields, filename = "Add to current return"): IsoMergeOutcome {
  return mergeIsoExercises(
    existing.isoBargainElementCents ?? 0,
    existing.isoExercises,
    incoming.isoBargainElementCents ?? 0,
    incoming.isoExercises,
    filename,
  );
}

export function mergeIsoExercises(
  existingCents: number,
  existingRecords: Form3921Record[] | undefined,
  incomingCents: number,
  incomingRecords: readonly Form3921Record[] | undefined,
  filename = "Add to current return",
): IsoMergeOutcome {
  const existing = existingRecords ?? [];
  const incoming = incomingRecords ?? [];
  const warnings: MergeWarningEntry[] = [];
  if (incoming.length === 0) {
    if (existing.length > 0) {
      if (incomingCents <= existingCents) {
        return {
          isoBargainElementCents: existingCents,
          isoExercises: existingRecords,
          added: 0,
          skipped: 0,
          keptIncoming: [],
          warnings,
          lifecycleWarnings: [],
        };
      }
      const kept = Math.max(existingCents, incomingCents);
      warnings.push({
        filename,
        message: `New documents report an ISO bargain element of ${formatUsd(incomingCents)} and the return already has ${formatUsd(existingCents)}. Kept ${formatUsd(kept)}; review Form 6251 line 2i against every Form 3921.`,
      });
      return {
        isoBargainElementCents: kept,
        isoExercises: existingRecords,
        added: 0,
        skipped: 0,
        keptIncoming: [],
        warnings,
        lifecycleWarnings: [],
      };
    }
    const merged = mergeIso(existingCents, incomingCents, warnings, filename);
    return {
      isoBargainElementCents: merged,
      isoExercises: existingRecords,
      added: 0,
      skipped: 0,
      keptIncoming: [],
      warnings,
      lifecycleWarnings: [],
    };
  }
  const keyOf = withCorrectedDedupKey(form3921DedupKey);
  const seenKeys = new Set(existing.map(keyOf));
  const takenIds = new Set(existing.map((record) => record.id));
  const newRecords: Form3921Record[] = [];
  const keptIncoming: Form3921Record[] = [];
  let skipped = 0;
  for (const record of incoming) {
    const key = keyOf(record);
    if (seenKeys.has(key)) {
      skipped += 1;
      continue;
    }
    seenKeys.add(key);
    const id = uniqueIsoId(record.id, takenIds);
    takenIds.add(id);
    const stored = id === record.id ? record : { ...record, id };
    newRecords.push(stored);
    keptIncoming.push(record);
  }
  const existingTotal =
    existing.length === 0 || existingCents > 0 ? existingCents : sumSafeCents(existing.map((record) => record.bargainElementCents));
  if (newRecords.length === 0) {
    return {
      isoBargainElementCents: existingTotal,
      isoExercises: existingRecords,
      added: 0,
      skipped,
      keptIncoming: [],
      warnings,
      lifecycleWarnings: [],
    };
  }
  const reconciled = reconcileCrossBatchKind({
    kind: "isoExercises",
    existingCount: existing.length,
    merged: [...existing, ...newRecords],
    keptIncoming,
  });
  const reconciledCents = sumSafeCents(reconciled.records.map((record) => record.bargainElementCents));
  const legacyReconciliation = existing.length === 0 && existingCents > 0;
  const mergedCents = legacyReconciliation ? Math.max(existingCents, reconciledCents) : reconciledCents;
  if (legacyReconciliation) {
    warnings.push({
      filename,
      message: `New Form 3921 records report an ISO bargain element of ${formatUsd(reconciledCents)} while the return already has an un-itemized ISO bargain element of ${formatUsd(existingCents)}. Reconciled conservatively to ${formatUsd(mergedCents)} rather than double-counting; review Form 6251 line 2i against every Form 3921.`,
    });
  }
  const isoExercises = [...reconciled.records].sort(isoKeyOrder);
  return {
    isoBargainElementCents: mergedCents,
    isoExercises,
    added: reconciled.added,
    skipped,
    keptIncoming: reconciled.keptIncoming,
    warnings: [...warnings, ...reconciled.warnings],
    lifecycleWarnings: reconciled.warnings,
  };
}
