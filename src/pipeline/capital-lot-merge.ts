import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft } from "../tax/core/schemas.js";
import {
  fallbackLotKey,
  fileKeyLabel,
  isStructuredLotFormat,
  reconcileCrossFormatPartition,
  resolveCapitalLotFormat,
} from "./broker-lot-reconcile.js";
import { hasVerifiedLotIdentity, isMaskedAccountId, structuredLotKey } from "./dedupe-lots.js";
import { accountsConflict, canonicalBrokerKey } from "./dedupe-payer-index.js";
import { isCorrectedDraftRecord, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";
import type { MergeWarningEntry } from "./iso-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "./lot-withholding-merge.js";
import type { PageAuditRecord, PdfSource } from "./types.js";

type DraftCapitalLot = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

interface CapitalLotMergeResult {
  records: DraftCapitalLot[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  survivingExistingCount: number;
  added: number;
  skipped: number;
  keptIncoming: DraftCapitalLot[];
  skippedRecords: DraftCapitalLot[];
  stateCarriedCount: number;
  warnings: MergeWarningEntry[];
}

interface CapitalLotMergeOptions {
  existingSources?: Partial<Record<number, PdfSource>>;
  incomingSources?: Partial<Record<number, PdfSource>>;
  existingFileKeys?: readonly string[];
  incomingFileKeys?: readonly string[];
  remap?: (source: PdfSource) => PdfSource;
  uploadMap?: readonly number[];
  existingFileCount?: number;
  replayBatch?: boolean;
  filename?: string;
  filenameOf?: (lot: DraftCapitalLot, index: number) => string | undefined;
  resolveId: (id: string, taken: Set<string>) => string;
}

interface AmbiguousCandidate {
  lot: CapitalLot;
  exactKey: string;
  saleKey: string;
  account: string;
  brokerKey: string;
  corrected: boolean;
  claimed: boolean;
}

function lotIdOf(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null || !("id" in record)) return undefined;
  return typeof record.id === "string" && record.id.length > 0 ? record.id : undefined;
}

function lotAccountOf(lot: CapitalLot): string {
  const id = lot.accountId?.trim();
  if (id && id.length > 0) return id;
  const last4 = lot.accountLast4?.trim();
  return last4 && last4.length > 0 ? last4 : "";
}

const capitalLotKeyOf = withCorrectedDedupKey((record: unknown): string => {
  const parsed = CapitalLotSchema.safeParse(record);
  if (!parsed.success) return JSON.stringify(["unparsed", record]);
  try {
    return structuredLotKey(parsed.data);
  } catch {
    return JSON.stringify(["unkeyed", record]);
  }
});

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

function mergeCapitalLots(
  existing: readonly DraftCapitalLot[],
  incoming: readonly DraftCapitalLot[],
  options: CapitalLotMergeOptions,
): CapitalLotMergeResult {
  const existingFileCount = options.existingFileCount ?? 0;
  const replayAvailable = new Map<string, number>();
  const replayByBareKey = new Map<string, Array<{ key: string; accountId: string }>>();
  const existingOrigKeys: string[] = [];
  const existingParsed: Array<CapitalLot | undefined> = [];
  const existingFormats = existing.map((_, index) => resolveCapitalLotFormat(options.existingSources?.[index], options.existingFileKeys));
  for (const record of existing) {
    const key = capitalLotKeyOf(record);
    existingOrigKeys.push(key);
    replayAvailable.set(key, (replayAvailable.get(key) ?? 0) + 1);
    const parsed = CapitalLotSchema.safeParse(record);
    existingParsed.push(parsed.success ? parsed.data : undefined);
    if (parsed.success && parsed.data.accountId) {
      const bareKey = capitalLotKeyOf({ ...parsed.data, accountId: undefined });
      const entry = { key, accountId: parsed.data.accountId };
      const list = replayByBareKey.get(bareKey);
      if (list) list.push(entry);
      else replayByBareKey.set(bareKey, [entry]);
    }
  }

  const incomingParsed: Array<CapitalLot | undefined> = [];
  const incomingFormats = incoming.map((_, index) => resolveCapitalLotFormat(options.incomingSources?.[index], options.incomingFileKeys));
  const incomingIsReplay = incoming.map((_, index) => {
    const source = options.incomingSources?.[index];
    const mappedUpload = source ? remappedUploadIndex(source, options.remap, options.uploadMap, existingFileCount) : undefined;
    return Boolean(options.replayBatch) || (existingFileCount > 0 && mappedUpload !== undefined && mappedUpload < existingFileCount);
  });
  for (const record of incoming) {
    const parsed = CapitalLotSchema.safeParse(record);
    incomingParsed.push(parsed.success ? parsed.data : undefined);
  }

  const incomingPdfVsExisting = reconcileCrossFormatPartition({
    pdfParsed: incomingParsed,
    pdfRaw: incoming,
    pdfMask: (index) => !incomingIsReplay[index] && incomingFormats[index] === "ai-pdf",
    structParsed: existingParsed,
    structMask: (index) => isStructuredLotFormat(existingFormats[index]),
  });
  const existingPdfVsIncoming = reconcileCrossFormatPartition({
    pdfParsed: existingParsed,
    pdfRaw: existing,
    pdfMask: (index) => existingFormats[index] === "ai-pdf",
    structParsed: incomingParsed,
    structMask: (index) => !incomingIsReplay[index] && isStructuredLotFormat(incomingFormats[index]),
  });
  const droppedIncomingIndices = incomingPdfVsExisting.droppedPdfIndices;
  const droppedExistingIndices = existingPdfVsIncoming.droppedPdfIndices;
  const updatedExisting = incomingPdfVsExisting.updatedStructured;
  const updatedIncoming = existingPdfVsIncoming.updatedStructured;
  const crossFormatSkipped: DraftCapitalLot[] = [...incomingPdfVsExisting.skipped, ...existingPdfVsIncoming.skipped];
  const crossFormatStateCarried = new Set<DraftCapitalLot>([...incomingPdfVsExisting.stateCarried, ...existingPdfVsIncoming.stateCarried]);
  const crossFormatWarnings: MergeWarningEntry[] = [...incomingPdfVsExisting.warnings, ...existingPdfVsIncoming.warnings];
  const crossFormatConflicts = incomingPdfVsExisting.withholdingConflicts + existingPdfVsIncoming.withholdingConflicts;

  const records: DraftCapitalLot[] = [];
  const sources: Partial<Record<number, PdfSource>> = {};
  const duplicateAvailable = new Map<string, number>();
  const upgradedReplayKeys = new Map<string, string[]>();
  const ambiguousCandidates: AmbiguousCandidate[] = [];
  existing.forEach((origRecord, index) => {
    if (droppedExistingIndices.has(index)) return;
    const record = updatedExisting.get(index) ?? origRecord;
    const nextIndex = records.length;
    records.push(record);
    const src = options.existingSources?.[index];
    if (src) sources[nextIndex] = src;
    const key = capitalLotKeyOf(record);
    const origKey = existingOrigKeys[index];
    if (origKey !== undefined && key !== origKey) {
      const list = upgradedReplayKeys.get(origKey);
      if (list) list.push(key);
      else upgradedReplayKeys.set(origKey, [key]);
    }
    duplicateAvailable.set(key, (duplicateAvailable.get(key) ?? 0) + 1);
    const parsed = CapitalLotSchema.safeParse(record);
    if (parsed.success) {
      ambiguousCandidates.push({
        lot: parsed.data,
        exactKey: key,
        saleKey: fallbackLotKey(parsed.data),
        account: lotAccountOf(parsed.data),
        brokerKey: canonicalBrokerKey(parsed.data.broker),
        corrected: isCorrectedDraftRecord(parsed.data),
        claimed: false,
      });
    }
  });

  const survivingExistingCount = records.length;
  const taken = new Set(records.flatMap((record) => lotIdOf(record) ?? []));
  let skipped = 0;
  let verifiedDropped = 0;
  let maskedKept = 0;
  let unverifiedKept = 0;
  const keptIncoming: DraftCapitalLot[] = [];
  const skippedRecords: DraftCapitalLot[] = [];
  const skippedKeyOverrides = new WeakMap<object, string>();
  let warningFilename: string | undefined;

  incoming.forEach((rawRecord, index) => {
    if (droppedIncomingIndices.has(index)) return;
    const record = updatedIncoming.get(index) ?? rawRecord;
    const key = capitalLotKeyOf(record);
    const source = options.incomingSources?.[index];
    const isReplay = incomingIsReplay[index] === true;

    if (isReplay) {
      const replayRemaining = replayAvailable.get(key) ?? 0;
      if (replayRemaining > 0) {
        replayAvailable.set(key, replayRemaining - 1);
        const upgradedKey = upgradedReplayKeys.get(key)?.shift();
        if (upgradedKey !== undefined) skippedKeyOverrides.set(record, upgradedKey);
        skipped += 1;
        skippedRecords.push(record);
        return;
      }
      const parsed = CapitalLotSchema.safeParse(record);
      if (parsed.success && (!parsed.data.accountId || isMaskedAccountId(parsed.data.accountId))) {
        const bareKey = capitalLotKeyOf({ ...parsed.data, accountId: undefined });
        const matched = replayByBareKey
          .get(bareKey)
          ?.find(
            (candidate) => (replayAvailable.get(candidate.key) ?? 0) > 0 && !accountsConflict(parsed.data.accountId, candidate.accountId),
          );
        if (matched !== undefined) {
          replayAvailable.set(matched.key, (replayAvailable.get(matched.key) ?? 0) - 1);
          const upgradedKey = upgradedReplayKeys.get(matched.key)?.shift() ?? matched.key;
          skippedKeyOverrides.set(record, upgradedKey);
          skipped += 1;
          skippedRecords.push(record);
          return;
        }
      }
    } else {
      const remaining = duplicateAvailable.get(key) ?? 0;
      if (remaining > 0) {
        duplicateAvailable.set(key, remaining - 1);
        const exactCandidate = ambiguousCandidates.find((candidate) => !candidate.claimed && candidate.exactKey === key);
        if (exactCandidate) exactCandidate.claimed = true;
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
      } else {
        const parsed = CapitalLotSchema.safeParse(record);
        if (parsed.success) {
          const saleKey = fallbackLotKey(parsed.data);
          const incomingAccount = lotAccountOf(parsed.data);
          const incomingBrokerKey = canonicalBrokerKey(parsed.data.broker);
          const incomingVerified = hasVerifiedLotIdentity(parsed.data);
          const incomingCorrected = isCorrectedDraftRecord(parsed.data);
          const candidate = ambiguousCandidates.find(
            (item) =>
              !item.claimed &&
              item.corrected === incomingCorrected &&
              item.lot.source === parsed.data.source &&
              item.saleKey === saleKey &&
              (item.lot.owner === undefined || parsed.data.owner === undefined || item.lot.owner === parsed.data.owner) &&
              (item.brokerKey === "" || incomingBrokerKey === "" || item.brokerKey === incomingBrokerKey) &&
              !accountsConflict(item.account, incomingAccount) &&
              (!incomingVerified || !hasVerifiedLotIdentity(item.lot)),
          );
          if (candidate) {
            candidate.claimed = true;
            warningFilename ??= options.filenameOf?.(record, index) ?? options.filename;
            if (isMaskedAccountId(parsed.data.accountId) || isMaskedAccountId(candidate.lot.accountId)) maskedKept += 1;
            else unverifiedKept += 1;
          }
        }
      }
    }

    const recordId = lotIdOf(record);
    const id = options.resolveId(recordId ?? `capitalLots-${records.length}`, taken);
    taken.add(id);
    if (source) sources[records.length] = options.remap ? options.remap(source) : source;
    const finalRecord =
      id !== recordId && typeof record === "object" && record !== null && !Array.isArray(record) ? { ...record, id } : record;
    keptIncoming.push(finalRecord);
    records.push(finalRecord);
  });

  const { stateCarried: replayStateCarried, conflicts: replayConflicts } = carryDroppedLotWithholding(
    records,
    survivingExistingCount,
    skippedRecords,
    (record) => skippedKeyOverrides.get(record) ?? capitalLotKeyOf(record),
  );
  const stateCarried = new Set<DraftCapitalLot>([...replayStateCarried, ...crossFormatStateCarried]);
  const conflicts = replayConflicts + crossFormatConflicts;
  const allSkippedRecords = [...skippedRecords, ...crossFormatSkipped];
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
  warnings.push(...crossFormatWarnings);

  const hasSources = options.existingSources !== undefined || Object.keys(sources).length > 0;
  return {
    records,
    sources: hasSources ? sources : undefined,
    survivingExistingCount,
    added: keptIncoming.length,
    skipped: skipped + crossFormatSkipped.length,
    keptIncoming,
    skippedRecords: allSkippedRecords.filter((record) => !stateCarried.has(record)),
    stateCarriedCount: stateCarried.size,
    warnings,
  };
}

interface DraftCapitalLotsBase {
  taxInput: { capitalLots?: readonly DraftCapitalLot[] };
  fileKeys?: readonly string[];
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
  survivingExistingCount: number;
  added: number;
  skipped: number;
  keptIncoming: DraftCapitalLot[];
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
    existingFileKeys: base.fileKeys,
    incomingFileKeys: batch.fileKeys,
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
    survivingExistingCount: merged.survivingExistingCount,
    added: merged.added,
    skipped: merged.skipped,
    keptIncoming: merged.keptIncoming,
    skippedRecords: merged.skippedRecords,
    stateCarriedCount: merged.stateCarriedCount,
    warnings: merged.warnings,
  };
}
