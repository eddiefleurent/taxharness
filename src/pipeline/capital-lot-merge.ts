import { CapitalLotSchema, type TaxReturnInputDraft } from "../tax/core/schemas.js";
import { hasVerifiedLotIdentity, isMaskedAccountId, structuredLotKey } from "./dedupe-lots.js";
import { accountsConflict } from "./dedupe-payer-index.js";
import type { MergeWarningEntry } from "./iso-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "./lot-withholding-merge.js";
import type { PageAuditRecord, PdfSource } from "./types.js";

type DraftCapitalLot = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

interface CapitalLotMergeResult<T> {
  records: T[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  skipped: number;
  keptIncoming: T[];
  skippedRecords: T[];
  stateCarriedCount: number;
  warnings: MergeWarningEntry[];
}

interface CapitalLotMergeOptions<T> {
  existingSources?: Partial<Record<number, PdfSource>>;
  incomingSources?: Partial<Record<number, PdfSource>>;
  remap?: (source: PdfSource) => PdfSource;
  uploadMap?: readonly number[];
  existingFileCount?: number;
  replayBatch?: boolean;
  filename?: string;
  filenameOf?: (lot: T, index: number) => string | undefined;
  resolveId: (id: string, taken: Set<string>) => string;
}

function lotIdOf(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null || !("id" in record)) return undefined;
  return typeof record.id === "string" && record.id.length > 0 ? record.id : undefined;
}

function capitalLotKeyOf(record: unknown): string {
  const parsed = CapitalLotSchema.safeParse(record);
  if (!parsed.success) return JSON.stringify(["unparsed", record]);
  try {
    return structuredLotKey(parsed.data);
  } catch {
    return JSON.stringify(["unkeyed", record]);
  }
}

function remappedUploadIndex(
  source: PdfSource,
  remap: ((source: PdfSource) => PdfSource) | undefined,
  uploadMap: readonly number[] | undefined,
  existingFileCount: number,
): number | undefined {
  if (remap) return remap(source).uploadIndex;
  if (uploadMap && uploadMap.length > 0) return uploadMap[source.uploadIndex] ?? source.uploadIndex + existingFileCount;
  return undefined;
}

function mergeCapitalLots<T extends DraftCapitalLot>(
  existing: readonly T[],
  incoming: readonly T[],
  options: CapitalLotMergeOptions<T>,
): CapitalLotMergeResult<T> {
  const replayAvailable = new Map<string, number>();
  const replayByBareKey = new Map<string, Array<{ key: string; accountId: string }>>();
  const duplicateAvailable = new Map<string, number>();
  for (const record of existing) {
    const key = capitalLotKeyOf(record);
    const next = (replayAvailable.get(key) ?? 0) + 1;
    replayAvailable.set(key, next);
    duplicateAvailable.set(key, next);
    const parsed = CapitalLotSchema.safeParse(record);
    if (parsed.success && parsed.data.accountId) {
      const bareKey = structuredLotKey({ ...parsed.data, accountId: undefined });
      const entry = { key, accountId: parsed.data.accountId };
      const list = replayByBareKey.get(bareKey);
      if (list) list.push(entry);
      else replayByBareKey.set(bareKey, [entry]);
    }
  }
  const taken = new Set(existing.flatMap((record) => lotIdOf(record) ?? []));
  const records: T[] = [...existing];
  const sources: Partial<Record<number, PdfSource>> = { ...options.existingSources };
  const existingFileCount = options.existingFileCount ?? 0;
  let skipped = 0;
  let verifiedDropped = 0;
  let maskedKept = 0;
  let unverifiedKept = 0;
  const keptIncoming: T[] = [];
  const skippedRecords: T[] = [];
  const skippedKeyOverrides = new WeakMap<object, string>();
  let warningFilename: string | undefined;

  incoming.forEach((record, index) => {
    const key = capitalLotKeyOf(record);
    const source = options.incomingSources?.[index];
    const mappedUpload = source ? remappedUploadIndex(source, options.remap, options.uploadMap, existingFileCount) : undefined;
    const isReplay =
      Boolean(options.replayBatch) || (existingFileCount > 0 && mappedUpload !== undefined && mappedUpload < existingFileCount);

    if (isReplay) {
      const replayRemaining = replayAvailable.get(key) ?? 0;
      if (replayRemaining > 0) {
        replayAvailable.set(key, replayRemaining - 1);
        skipped += 1;
        skippedRecords.push(record);
        return;
      }
      const parsed = CapitalLotSchema.safeParse(record);
      if (parsed.success && (!parsed.data.accountId || isMaskedAccountId(parsed.data.accountId))) {
        const bareKey = structuredLotKey({ ...parsed.data, accountId: undefined });
        const matched = replayByBareKey
          .get(bareKey)
          ?.find(
            (candidate) => (replayAvailable.get(candidate.key) ?? 0) > 0 && !accountsConflict(parsed.data.accountId, candidate.accountId),
          );
        if (matched !== undefined) {
          replayAvailable.set(matched.key, (replayAvailable.get(matched.key) ?? 0) - 1);
          skippedKeyOverrides.set(record, matched.key);
          skipped += 1;
          skippedRecords.push(record);
          return;
        }
      }
    } else {
      const remaining = duplicateAvailable.get(key) ?? 0;
      if (remaining > 0) {
        duplicateAvailable.set(key, remaining - 1);
        const parsed = CapitalLotSchema.safeParse(record);
        const verified = parsed.success && hasVerifiedLotIdentity(parsed.data);
        const masked = parsed.success && isMaskedAccountId(parsed.data.accountId);
        warningFilename ??= options.filenameOf?.(record, index) ?? options.filename;
        if (verified) {
          skipped += 1;
          verifiedDropped += 1;
          skippedRecords.push(record);
          return;
        }
        if (masked) maskedKept += 1;
        else unverifiedKept += 1;
      }
    }

    const recordId = lotIdOf(record);
    const id = options.resolveId(recordId ?? `capitalLots-${records.length}`, taken);
    taken.add(id);
    if (source) sources[records.length] = options.remap ? options.remap(source) : source;
    keptIncoming.push(record);
    records.push(id !== recordId && typeof record === "object" && record !== null && !Array.isArray(record) ? { ...record, id } : record);
  });

  const { stateCarried, conflicts } = carryDroppedLotWithholding(
    records,
    existing.length,
    skippedRecords,
    (record) => skippedKeyOverrides.get(record) ?? capitalLotKeyOf(record),
  );
  const warnings: MergeWarningEntry[] = [];
  const filename = warningFilename ?? options.filename ?? "Add to current return";
  const label = warningFilename ?? options.filename ?? "the new upload";
  if (maskedKept > 0) {
    warnings.push({
      filename,
      message: `${maskedKept} lot(s) in ${label} match an earlier lot except for a masked account identifier. TaxHarness kept them because a masked identifier cannot establish the same account. Compare the source files before filing.`,
    });
  }
  if (unverifiedKept > 0) {
    warnings.push({
      filename,
      message: `${unverifiedKept} lot(s) in ${label} match an earlier lot but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
    });
  }
  if (verifiedDropped > 0) {
    warnings.push({
      filename,
      message: `${verifiedDropped} lot(s) in ${label} duplicate lots from an earlier upload and were dropped. Check that the uploaded files do not overlap.`,
    });
  }

  if (conflicts > 0) warnings.push({ filename, message: `${conflicts} ${LOT_WITHHOLDING_CONFLICT_MESSAGE}` });

  const hasSources = options.existingSources !== undefined || Object.keys(sources).length > 0;
  return {
    records,
    sources: hasSources ? sources : undefined,
    added: records.length - existing.length,
    skipped,
    keptIncoming,
    skippedRecords: skippedRecords.filter((record) => !stateCarried.has(record)),
    stateCarriedCount: stateCarried.size,
    warnings,
  };
}

function fileKeyLabel(fileKey: string | undefined): string | undefined {
  if (!fileKey) return undefined;
  if (fileKey.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(fileKey);
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].length > 0) return parsed[0];
    } catch {
      return fileKey;
    }
  }
  return fileKey;
}

interface DraftCapitalLotsBase {
  taxInput: { capitalLots?: readonly DraftCapitalLot[] };
  recordSources?: { capitalLots?: Partial<Record<number, PdfSource>> };
}

interface DraftCapitalLotsBatch {
  taxInput: { capitalLots?: readonly DraftCapitalLot[] };
  audit?: readonly PageAuditRecord[];
  fileKeys?: readonly string[];
  records?: { capitalLots?: Partial<Record<number, PdfSource>> };
}

export function mergeDraftCapitalLots(
  base: DraftCapitalLotsBase,
  batch: DraftCapitalLotsBatch,
  context: {
    uploadMap: readonly number[];
    filesAdded: number;
    offset: number;
    remap?: (source: PdfSource) => PdfSource;
    resolveId: (id: string, taken: Set<string>) => string;
  },
): {
  rows: DraftCapitalLot[] | undefined;
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  skipped: number;
  skippedRecords: DraftCapitalLot[];
  stateCarriedCount: number;
  warnings: MergeWarningEntry[];
} {
  const existing = base.taxInput.capitalLots;
  const incoming = batch.taxInput.capitalLots ?? [];
  const batchKeys = batch.fileKeys ?? [];
  const firstNewIndex = context.uploadMap.findIndex((mapped) => mapped >= context.offset);
  const defaultFilename = fileKeyLabel(firstNewIndex >= 0 ? batchKeys[firstNewIndex] : batchKeys[0]) ?? batch.audit?.[0]?.filename;
  const merged = mergeCapitalLots(existing ?? [], incoming, {
    existingSources: base.recordSources?.capitalLots,
    incomingSources: batch.records?.capitalLots,
    remap: context.remap,
    uploadMap: context.uploadMap,
    existingFileCount: context.offset,
    replayBatch: Boolean(batch.fileKeys?.length && context.filesAdded === 0),
    filename: defaultFilename,
    filenameOf: (_lot, index) => {
      const uploadIndex = batch.records?.capitalLots?.[index]?.uploadIndex;
      return uploadIndex !== undefined ? fileKeyLabel(batchKeys[uploadIndex]) : undefined;
    },
    resolveId: context.resolveId,
  });
  return {
    rows: merged.added > 0 || existing !== undefined ? merged.records : undefined,
    sources: merged.sources,
    added: merged.added,
    skipped: merged.skipped,
    skippedRecords: merged.skippedRecords,
    stateCarriedCount: merged.stateCarriedCount,
    warnings: merged.warnings,
  };
}
