import { type DraftMergeStats, mergeDraftBatch } from "../../pipeline/return-merge.js";
import type { PageAuditRecord, PdfSource, RecordSources } from "../../pipeline/types.js";
import type { TaxReturnInputDraft, UnreadPage } from "../../tax/core/schemas.js";
import { invalidateMergedAttestations } from "../../workspace/return-edits.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../shared/return-import-types.js";

export interface IngestBatch {
  taxInput: TaxReturnInputDraft;
  audit?: readonly PageAuditRecord[];
  fileIntake?: ReturnImportSources["fileIntake"];
  files?: readonly File[];
  records?: RecordSources;
  importWarnings?: ReturnImportWarnings;
  totalCostUsd?: number;
}

export interface MergeBase {
  taxInput: TaxReturnInputDraft;
  audit: readonly PageAuditRecord[];
  importSources?: ReturnImportSources;
  importWarnings: ReturnImportWarnings;
  totalCostUsd: number;
}

type MergeStats = DraftMergeStats;

interface MergeOutcome extends MergeBase {
  stats: MergeStats;
}

function fileIdentity(file: File): string {
  return JSON.stringify([file.name, file.size, file.lastModified]);
}

function mergeFiles(existing: readonly File[], incoming: readonly File[]): { files: File[]; uploadMap: number[] } {
  const files = [...existing];
  const at = new Map(existing.map((file, index) => [fileIdentity(file), index] as const));
  const uploadMap = incoming.map((file) => {
    const known = at.get(fileIdentity(file));
    if (known !== undefined) return known;
    at.set(fileIdentity(file), files.length);
    files.push(file);
    return files.length - 1;
  });
  return { files, uploadMap };
}

function remapUpload(index: number, uploadMap: readonly number[], offset: number): number {
  return uploadMap[index] ?? index + offset;
}

function remapSource(source: PdfSource, uploadMap: readonly number[], offset: number): PdfSource {
  return { ...source, uploadIndex: remapUpload(source.uploadIndex, uploadMap, offset) };
}

function dedupeByJson<T>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function unreadPageKey(page: UnreadPage): string {
  return `${page.document}:${page.page}:${page.reason}`;
}

function mergeUnreadPages(
  existing: readonly UnreadPage[] | undefined,
  incoming: readonly UnreadPage[] | undefined,
  remapDoc: (docIndex: number) => number,
  existingDocs: Readonly<Record<string, number>> | undefined,
): { unreadPages: UnreadPage[] | undefined; unreadDocs: Record<string, number> | undefined } {
  const unreadDocs: Record<string, number> = { ...existingDocs };
  const remappedIncoming = (incoming ?? []).map((page) => {
    const remappedDoc = remapDoc(page.document);
    if (remappedDoc === page.document) return page;
    const next = { ...page, document: remappedDoc };
    unreadDocs[unreadPageKey(next)] = page.document;
    return next;
  });
  const merged = dedupeByJson([...(existing ?? []), ...remappedIncoming]);
  const activeKeys = new Set(merged.map(unreadPageKey));
  for (const key of Object.keys(unreadDocs)) {
    if (!activeKeys.has(key)) delete unreadDocs[key];
  }
  return { unreadPages: merged.length > 0 ? merged : undefined, unreadDocs: Object.keys(unreadDocs).length > 0 ? unreadDocs : undefined };
}

export function mergeIngestBatch(base: MergeBase, batch: IngestBatch): MergeOutcome {
  const existingFiles = base.importSources?.files ?? [];
  const { files, uploadMap } = mergeFiles(existingFiles, batch.files ?? []);
  const offset = existingFiles.length;
  const remap = (source: PdfSource) => remapSource(source, uploadMap, offset);
  let unreadDocs: Record<string, number> | undefined;

  const outcome = mergeDraftBatch(
    {
      taxInput: base.taxInput,
      audit: base.audit,
      fileKeys: existingFiles.map(fileIdentity),
      recordSources: base.importSources?.records,
      importWarnings: base.importWarnings,
      totalCostUsd: base.totalCostUsd,
    },
    {
      taxInput: batch.taxInput,
      audit: batch.audit,
      fileKeys: batch.files ? batch.files.map(fileIdentity) : undefined,
      records: batch.records,
      importWarnings: batch.importWarnings,
      totalCostUsd: batch.totalCostUsd,
    },
    {
      remapSource: remap,
      mergeUnreadPages: (existing, incoming, map, baseOffset) => {
        const result = mergeUnreadPages(
          existing,
          incoming,
          (docIndex) => (docIndex >= 1 ? remapUpload(docIndex - 1, map, baseOffset) + 1 : remapUpload(docIndex, map, baseOffset)),
          base.importSources?.unreadDocs,
        );
        unreadDocs = result.unreadDocs;
        return result.unreadPages;
      },
    },
  );

  const { changed, recordsAdded, filesAdded } = outcome.stats;
  if (changed) {
    invalidateMergedAttestations(base.taxInput, outcome.taxInput, recordsAdded > 0 || filesAdded > 0 || outcome.carryforwardChanged);
  }
  const hasSources =
    base.importSources !== undefined || files.length > 0 || Object.keys(outcome.records).length > 0 || unreadDocs !== undefined;
  const recordSources: RecordSources | undefined =
    Object.keys(outcome.records).length > 0
      ? { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {}, ...outcome.records }
      : base.importSources?.records;

  return {
    taxInput: outcome.taxInput,
    audit: outcome.audit,
    ...(!changed
      ? base.importSources
        ? { importSources: base.importSources }
        : {}
      : hasSources
        ? {
            importSources: {
              files,
              ...(batch.fileIntake || base.importSources?.fileIntake
                ? { fileIntake: [...(base.importSources?.fileIntake ?? []), ...(batch.fileIntake ?? [])] }
                : {}),
              ...(recordSources ? { records: recordSources } : {}),
              ...(unreadDocs ? { unreadDocs } : {}),
            },
          }
        : {}),
    importWarnings: outcome.importWarnings,
    totalCostUsd: outcome.totalCostUsd,
    stats: outcome.stats,
  };
}

export function mergeSummary({ recordsAdded, duplicatesSkipped }: MergeStats): string {
  const skipped = duplicatesSkipped > 0 ? `; skipped ${duplicatesSkipped} already on it` : "";
  return `Added ${recordsAdded} new record${recordsAdded === 1 ? "" : "s"} to your return${skipped}. Your edits and deductions were kept.`;
}
