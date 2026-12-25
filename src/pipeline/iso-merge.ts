import type { Form3921Record } from "../ai/index.js";
import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import { form3921DedupKey, form3921RecordKey } from "./dedupe.js";
import { reconcileCrossBatchKind } from "./draft-lifecycle-merge.js";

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
  return (
    form3921DedupKey(left).localeCompare(form3921DedupKey(right)) ||
    form3921RecordKey(left).localeCompare(form3921RecordKey(right)) ||
    left.id.localeCompare(right.id)
  );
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
  const seenKeys = new Set(existing.map(form3921RecordKey));
  const takenIds = new Set(existing.map((record) => record.id));
  const newRecords: Form3921Record[] = [];
  const keptIncoming: Form3921Record[] = [];
  let skipped = 0;
  for (const record of incoming) {
    const key = form3921RecordKey(record);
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
  const existingSum = sumSafeCents(existing.map((record) => record.bargainElementCents));
  const existingTotal = existing.length === 0 || existingCents > 0 ? existingCents : existingSum;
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
  const noWarnings: MergeWarningEntry[] = [];
  const noSuperseded: Form3921Record[] = [];
  const reconciled =
    existing.length > 0
      ? reconcileCrossBatchKind({
          kind: "isoExercises",
          existingCount: existing.length,
          merged: [...existing, ...newRecords],
          keptIncoming,
        })
      : {
          records: newRecords,
          added: newRecords.length,
          keptIncoming,
          supersededExisting: noSuperseded,
          supersededIncoming: noSuperseded,
          warnings: noWarnings,
        };
  const reconciledCents = sumSafeCents(reconciled.records.map((record) => record.bargainElementCents));
  const legacyReconciliation = existing.length === 0 && existingCents > 0;
  const hasManualOverride = existing.length > 0 && existingCents > 0 && existingCents !== existingSum;
  const mergedCents = legacyReconciliation
    ? Math.max(existingCents, reconciledCents)
    : hasManualOverride && reconciled.supersededExisting.length === 0
      ? sumSafeCents([existingCents, ...reconciled.keptIncoming.map((record) => record.bargainElementCents)])
      : reconciledCents;
  if (legacyReconciliation) {
    warnings.push({
      filename,
      message: `New Form 3921 records report an ISO bargain element of ${formatUsd(reconciledCents)} while the return already has an un-itemized ISO bargain element of ${formatUsd(existingCents)}. Reconciled conservatively to ${formatUsd(mergedCents)} rather than double-counting; review Form 6251 line 2i against every Form 3921.`,
    });
  } else if (hasManualOverride && reconciled.supersededExisting.length > 0) {
    warnings.push({
      filename,
      message: `Corrected Form 3921 records superseded prior exercise(s) while isoBargainElementCents (${formatUsd(existingCents)}) differed from the prior Form 3921 sum (${formatUsd(existingSum)}). Reconciled to ${formatUsd(mergedCents)}; review Form 6251 line 2i against every Form 3921.`,
    });
  }
  const unchangedExisting = reconciled.keptIncoming.length === 0 && reconciled.supersededExisting.length === 0;
  const isoExercises = unchangedExisting ? existingRecords : [...reconciled.records].sort(isoKeyOrder);
  return {
    isoBargainElementCents: unchangedExisting ? existingTotal : mergedCents,
    isoExercises,
    added: reconciled.added,
    skipped,
    keptIncoming: reconciled.keptIncoming,
    warnings: [...warnings, ...reconciled.warnings],
    lifecycleWarnings: reconciled.warnings,
  };
}
