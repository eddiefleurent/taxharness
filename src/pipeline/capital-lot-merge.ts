import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft } from "../tax/core/schemas.js";
import { fileKeyLabel, isStructuredLotFormat, reconcileCrossFormatPartition, resolveCapitalLotFormat } from "./broker-lot-reconcile.js";
import { AmbiguousCandidateIndex, dequeueString, enqueueString, ReplayLotIndex } from "./capital-lot-merge-index.js";
import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  hasCompatibleCorrectedScope,
} from "./corrected-supersession.js";
import { hasVerifiedLotIdentity, isMaskedAccountId, structuredLotKey } from "./dedupe-lots.js";
import { isCorrectedDraftRecord } from "./draft-lifecycle-merge.js";
import type { MergeWarningEntry } from "./iso-merge.js";
import { withoutLotElections } from "./lot-election-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "./lot-withholding-merge.js";
import type { PageAuditRecord, PdfSource } from "./types.js";

type DraftCapitalLot = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

function lotIdOf(record: unknown): string | undefined {
  return typeof record === "object" && record !== null && "id" in record && typeof record.id === "string" && record.id.length > 0
    ? record.id
    : undefined;
}

function parseLot(record: unknown): CapitalLot | undefined {
  const parsed = CapitalLotSchema.safeParse(record);
  return parsed.success ? parsed.data : undefined;
}

function lotKeyFromParsed(record: unknown, parsed: CapitalLot | undefined): string {
  const base = parsed
    ? (() => {
        try {
          return structuredLotKey(parsed);
        } catch {
          return JSON.stringify(["unkeyed", record]);
        }
      })()
    : JSON.stringify(["unparsed", record]);
  return isCorrectedDraftRecord(record) ? JSON.stringify([base, "corrected"]) : base;
}

const capitalLotKeyOf = (record: unknown): string => lotKeyFromParsed(record, parseLot(record));

function remappedUploadIndex(
  source: PdfSource,
  remap: ((source: PdfSource) => PdfSource) | undefined,
  uploadMap: readonly number[] | undefined,
  existingFileCount: number,
): number | undefined {
  if (remap) return remap(source).uploadIndex;
  return uploadMap && uploadMap.length > 0 ? (uploadMap[source.uploadIndex] ?? source.uploadIndex + existingFileCount) : undefined;
}

function mergeCapitalLots(
  existing: readonly DraftCapitalLot[],
  incoming: readonly DraftCapitalLot[],
  options: {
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
    resolveId: (id: string, taken: Set<string>, nextSuffix?: Map<string, number>) => string;
  },
) {
  const existingFileCount = options.existingFileCount ?? 0;
  const replayIndex = new ReplayLotIndex();
  const existingParsed = existing.map(parseLot);
  const existingOrigKeys = existing.map((record, i) => lotKeyFromParsed(record, existingParsed[i]));
  const defaultExistingFormat = resolveCapitalLotFormat(undefined, options.existingFileKeys);
  const existingFormats = existing.map((_, index) => {
    const source = options.existingSources?.[index];
    return source ? resolveCapitalLotFormat(source, options.existingFileKeys) : defaultExistingFormat;
  });
  existingParsed.forEach((parsed, index) => {
    const key = existingOrigKeys[index] ?? "";
    const record = existing[index];
    if (parsed) {
      const bareKey = parsed.accountId ? lotKeyFromParsed(record, { ...parsed, accountId: undefined }) : undefined;
      const electionless = withoutLotElections(parsed);
      const electionlessKey = lotKeyFromParsed(record, electionless);
      const electionlessBareKey = parsed.accountId ? lotKeyFromParsed(record, { ...electionless, accountId: undefined }) : undefined;
      replayIndex.add(key, bareKey, parsed.accountId, parsed, electionlessKey, electionlessBareKey);
    } else {
      replayIndex.add(key, undefined, undefined);
    }
  });

  const incomingParsed = incoming.map(parseLot);
  const defaultIncomingFormat = resolveCapitalLotFormat(undefined, options.incomingFileKeys);
  const incomingFormats = incoming.map((_, index) => {
    const source = options.incomingSources?.[index];
    return source ? resolveCapitalLotFormat(source, options.incomingFileKeys) : defaultIncomingFormat;
  });
  const incomingIsReplay = incoming.map((_, index) => {
    const source = options.incomingSources?.[index];
    const mappedUpload = source ? remappedUploadIndex(source, options.remap, options.uploadMap, existingFileCount) : undefined;
    return Boolean(options.replayBatch) || (existingFileCount > 0 && mappedUpload !== undefined && mappedUpload < existingFileCount);
  });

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

  const records: DraftCapitalLot[] = [];
  const sources: Partial<Record<number, PdfSource>> = {};
  const duplicateAvailable = new Map<string, number>();
  const upgradedReplayKeys = new Map<string, { items: string[]; head: number }>();
  const ambiguousIndex = new AmbiguousCandidateIndex();
  existing.forEach((origRecord, index) => {
    if (existingPdfVsIncoming.droppedPdfIndices.has(index)) return;
    const upgraded = incomingPdfVsExisting.updatedStructured.get(index);
    const record = upgraded ?? origRecord;
    const parsed = upgraded ?? existingParsed[index];
    const src = options.existingSources?.[index];
    if (src) sources[records.length] = src;
    records.push(record);
    const key = lotKeyFromParsed(record, parsed);
    const origKey = existingOrigKeys[index];
    if (origKey !== undefined && key !== origKey) enqueueString(upgradedReplayKeys, origKey, key);
    duplicateAvailable.set(key, (duplicateAvailable.get(key) ?? 0) + 1);
    if (parsed) ambiguousIndex.add(parsed, key);
  });

  const survivingExistingCount = records.length;
  const incomingEntries = incoming.map((rawRecord, index) => {
    const upgraded = existingPdfVsIncoming.updatedStructured.get(index);
    const record = upgraded ?? rawRecord;
    const parsed = upgraded ?? incomingParsed[index];
    return {
      record,
      parsed,
      key: lotKeyFromParsed(record, parsed),
      excluded: Boolean(incomingIsReplay[index] || incomingPdfVsExisting.droppedPdfIndices.has(index)),
    };
  });
  const supersedingCorrectedScopes = collectSupersedingCorrectedLotScopes({
    existingCountByKey: duplicateAvailable,
    incoming: incomingEntries,
    keyOf: (entry) => entry.key,
    parsedOf: (entry) => entry.parsed,
    isCorrected: (entry) => isCorrectedDraftRecord(entry.record),
    isExcluded: (entry) => entry.excluded,
    includeUnverified: (lot) => !hasVerifiedLotIdentity(lot),
  });
  const taken = new Set(records.flatMap((record) => lotIdOf(record) ?? []));
  const nextSuffix = new Map<string, number>();
  let skipped = 0;
  let verifiedDropped = 0;
  let maskedKept = 0;
  let unverifiedKept = 0;
  let renamedKept = 0;
  const keptIncoming: DraftCapitalLot[] = [];
  const skippedRecords: DraftCapitalLot[] = [];
  const skippedKeyOverrides = new WeakMap<object, string>();
  let warningFilename: string | undefined;

  const exactReplayMatches = new Set<number>();
  incomingEntries.forEach(({ key }, index) => {
    if (!incomingIsReplay[index] || incomingPdfVsExisting.droppedPdfIndices.has(index)) return;
    if (replayIndex.consumeExact(key)) exactReplayMatches.add(index);
  });

  incomingEntries.forEach(({ record, parsed, key }, index) => {
    if (incomingPdfVsExisting.droppedPdfIndices.has(index)) return;
    const source = options.incomingSources?.[index];

    if (incomingIsReplay[index]) {
      if (exactReplayMatches.has(index)) {
        const upgradedKey = dequeueString(upgradedReplayKeys, key);
        if (upgradedKey !== undefined) skippedKeyOverrides.set(record, upgradedKey);
        skipped += 1;
        skippedRecords.push(record);
        return;
      }
      if (parsed) {
        const electionless = withoutLotElections(parsed);
        const electionlessKey = lotKeyFromParsed(record, electionless);
        const matchedKey =
          replayIndex.consumeElectionSubset(electionlessKey, parsed) ??
          (!parsed.accountId || isMaskedAccountId(parsed.accountId)
            ? replayIndex.consumeBare(
                lotKeyFromParsed(record, { ...parsed, accountId: undefined }),
                parsed.accountId,
                parsed,
                lotKeyFromParsed(record, { ...electionless, accountId: undefined }),
              )
            : undefined);
        if (matchedKey !== undefined) {
          skippedKeyOverrides.set(record, dequeueString(upgradedReplayKeys, matchedKey) ?? matchedKey);
          skipped += 1;
          skippedRecords.push(record);
          return;
        }
      }
    } else {
      const remaining = duplicateAvailable.get(key) ?? 0;
      if (remaining > 0) {
        duplicateAvailable.set(key, remaining - 1);
        ambiguousIndex.claimExact(key);
        const supersedesPriorCorrected =
          parsed !== undefined &&
          isCorrectedDraftRecord(record) &&
          hasCompatibleCorrectedScope(capitalLotSupersessionScope(parsed), supersedingCorrectedScopes);
        if (!supersedesPriorCorrected) {
          warningFilename ??= options.filenameOf?.(record, index) ?? options.filename;
          if (parsed && hasVerifiedLotIdentity(parsed)) {
            skipped += 1;
            verifiedDropped += 1;
            skippedRecords.push(record);
            return;
          }
          if (parsed && isMaskedAccountId(parsed.accountId)) maskedKept += 1;
          else unverifiedKept += 1;
        }
      } else if (parsed) {
        const overlap = ambiguousIndex.claimAmbiguous(parsed);
        if (overlap) {
          warningFilename ??= options.filenameOf?.(record, index) ?? options.filename;
          if (overlap.renamed) renamedKept += 1;
          else if (isMaskedAccountId(parsed.accountId) || isMaskedAccountId(overlap.lot.accountId)) maskedKept += 1;
          else unverifiedKept += 1;
        }
      }
    }

    const recordId = lotIdOf(record);
    const id = options.resolveId(recordId ?? `capitalLots-${records.length}`, taken, nextSuffix);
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
  const stateCarried = new Set<DraftCapitalLot>([
    ...replayStateCarried,
    ...incomingPdfVsExisting.stateCarried,
    ...existingPdfVsIncoming.stateCarried,
  ]);
  const conflicts = replayConflicts + incomingPdfVsExisting.withholdingConflicts + existingPdfVsIncoming.withholdingConflicts;
  const crossFormatSkipped = [...incomingPdfVsExisting.skipped, ...existingPdfVsIncoming.skipped];
  const allSkippedRecords = [...skippedRecords, ...crossFormatSkipped];
  const warnings: MergeWarningEntry[] = [];
  const filename = warningFilename ?? options.filename ?? "Add to current return";
  const label = warningFilename ?? options.filename ?? "the new upload";
  const ambiguousTail = "cannot establish the same account. Compare the source files before filing.";
  const pushWarn = (message: string) => warnings.push({ filename, message });
  if (maskedKept > 0) {
    pushWarn(
      `${maskedKept} lot(s) in ${label} match an earlier lot except for a masked account identifier. TaxHarness kept them because a masked identifier ${ambiguousTail}`,
    );
  }
  if (unverifiedKept > 0) {
    pushWarn(
      `${unverifiedKept} lot(s) in ${label} match an earlier lot but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
    );
  }
  if (renamedKept > 0) {
    pushWarn(
      `${renamedKept} lot(s) in ${label} may duplicate an earlier lot: one copy identifies the account by name and the other by number. TaxHarness kept both because the name ${ambiguousTail}`,
    );
  }
  if (verifiedDropped > 0) {
    pushWarn(
      `${verifiedDropped} lot(s) in ${label} duplicate lots from an earlier upload and were dropped. Check that the uploaded files do not overlap.`,
    );
  }
  if (conflicts > 0) pushWarn(`${conflicts} ${LOT_WITHHOLDING_CONFLICT_MESSAGE}`);
  warnings.push(...incomingPdfVsExisting.warnings, ...existingPdfVsIncoming.warnings);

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
    resolveId: (id: string, taken: Set<string>, nextSuffix?: Map<string, number>) => string;
  },
) {
  const existing = base.taxInput.capitalLots;
  const batchKeys = batch.fileKeys ?? [];
  const firstNewIndex = context.uploadMap.findIndex((mapped) => mapped >= context.offset);
  const defaultFilename = fileKeyLabel(firstNewIndex >= 0 ? batchKeys[firstNewIndex] : batchKeys[0]) ?? batch.audit?.[0]?.filename;
  const merged = mergeCapitalLots(existing ?? [], batch.taxInput.capitalLots ?? [], {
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
  const { records, ...rest } = merged;
  return { rows: merged.added > 0 || existing !== undefined ? records : undefined, ...rest };
}
