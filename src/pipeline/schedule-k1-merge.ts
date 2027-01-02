import { ScheduleK1DetailSchema } from "../tax/core/schemas-k1.js";
import { type KindMergeResult, mergeRecordsWithUniqueIds } from "./dedupe-record-merge.js";
import { reconcileCrossBatchKind } from "./draft-lifecycle-merge.js";
import type { IngestPipelineResult, PdfSource } from "./types.js";

const normText = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toUpperCase().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed : undefined;
};

function scheduleK1DetailKey(k1: { id: string }): string {
  const parsed = ScheduleK1DetailSchema.safeParse(k1);
  const { id: _id, ...raw } = parsed.success ? parsed.data : k1;
  const record: Record<string, unknown> = { ...raw };
  const entityName = normText(record.entityName);
  const recipientName = normText(record.recipientName);
  const printedAccount = normText(record.accountLast4);
  const einLast4 = normText(record.ein)?.replace(/\D/g, "").slice(-4) || undefined;
  const accountLast4 =
    einLast4 !== undefined && printedAccount !== undefined && printedAccount !== einLast4
      ? `${einLast4}:${printedAccount}`
      : (einLast4 ?? printedAccount);
  delete record.ein;
  if (entityName !== undefined) record.entityName = entityName;
  else delete record.entityName;
  if (recipientName !== undefined) {
    record.recipientName = recipientName;
    delete record.owner;
  } else delete record.recipientName;
  if (accountLast4 !== undefined) record.accountLast4 = accountLast4;
  else delete record.accountLast4;
  return JSON.stringify(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

interface ScheduleK1MergeResult<T> extends KindMergeResult<T> {
  supersededExisting: T[];
  supersededIncoming: T[];
  warnings: IngestPipelineResult["importWarnings"];
}

export function mergeScheduleK1Records<T extends { id: string }>(
  base: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
  options?: {
    existingSources?: Partial<Record<number, PdfSource>>;
    incomingSources?: Partial<Record<number, PdfSource>>;
    remap?: (source: PdfSource) => PdfSource;
  },
): ScheduleK1MergeResult<T> {
  const existing = base ?? [];
  const merged = mergeRecordsWithUniqueIds(existing, incoming ?? [], scheduleK1DetailKey, {
    fallbackPrefix: "scheduleK1s",
    existingSources: options?.existingSources,
    incomingSources: options?.incomingSources,
    remap: options?.remap,
  });
  const reconciled = reconcileCrossBatchKind({
    kind: "scheduleK1s",
    existingCount: existing.length,
    merged: merged.records,
    sources: merged.sources,
    keptIncoming: merged.keptIncoming,
  });
  return {
    records: reconciled.records,
    sources: reconciled.sources,
    added: reconciled.added,
    skipped: merged.skipped,
    enriched: merged.enriched,
    keptIncoming: reconciled.keptIncoming,
    skippedRecords: merged.skippedRecords,
    ownerConflicts: merged.ownerConflicts,
    supersededExisting: reconciled.supersededExisting,
    supersededIncoming: reconciled.supersededIncoming,
    warnings: reconciled.warnings,
  };
}

export function mergeScheduleK1Lists<T extends { id: string }>(
  base: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
): T[] | undefined {
  if (!incoming?.length) return base ? [...base] : undefined;
  return mergeScheduleK1Records(base, incoming).records;
}
