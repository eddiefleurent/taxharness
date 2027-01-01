import type { CapitalAcquisition } from "../tax/core/schemas.js";
import type { StructuredSource } from "./dedupe.js";
import { hasVerifiedAccountId, normalizeAccountId } from "./dedupe-lots.js";
import { mergeRecordsWithUniqueIds } from "./dedupe-record-merge.js";
import { canonicalIsoDate } from "./statement-scope.js";
import type { SourceFormat } from "./types.js";

export interface AcquisitionImportSink {
  capitalAcquisitions?: CapitalAcquisition[];
  acquisitionKeyCounts?: Map<string, number>;
  duplicatesDropped: number;
  sources?: WeakMap<object, StructuredSource>;
  sourceFormats?: WeakMap<object, SourceFormat>;
}

const normalizedText = (value: string | undefined): string => value?.trim().replace(/\s+/g, " ").toLowerCase() ?? "";

function acquisitionKey(record: CapitalAcquisition): string {
  return JSON.stringify([
    normalizedText(record.broker),
    normalizedText(record.symbol || record.cusip || record.description),
    normalizeAccountId(record.accountId),
    record.quantity ?? null,
    canonicalIsoDate(record.dateAcquired) ?? "",
    record.costBasisCents ?? null,
  ]);
}

const unverifiedPurchaseWarning = (count: number, filename: string): string =>
  `${count} purchase(s) in ${filename} match an earlier purchase but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`;

function replayKey(record: CapitalAcquisition): string {
  const key = acquisitionKey(record);
  return hasVerifiedAccountId(record.accountId) ? key : JSON.stringify([key, record.id.replace(/~\d+$/, "")]);
}

export function importAcquisitions(
  sink: AcquisitionImportSink,
  doc: { filename: string },
  documentIndex: number,
  acquisitions: readonly CapitalAcquisition[] | undefined,
  contentDigest: string,
  warn: (message: string) => void,
): number {
  if (!acquisitions) return 0;
  const target = sink.capitalAcquisitions;
  if (!target) throw new Error("CSV missing required columns (description, proceeds, cost basis)");
  sink.acquisitionKeyCounts ??= new Map<string, number>();
  const previous = sink.acquisitionKeyCounts;
  const current = new Map<string, number>();
  let dropped = 0;
  let unverified = 0;
  for (const [position, acquisition] of acquisitions.entries()) {
    const key = acquisitionKey(acquisition);
    const occurrence = current.get(key) ?? 0;
    current.set(key, occurrence + 1);
    if (occurrence < (previous.get(key) ?? 0)) {
      if (hasVerifiedAccountId(acquisition.accountId)) {
        dropped += 1;
        continue;
      }
      unverified += 1;
    }
    const identified = { ...acquisition, id: `acquisition-sha-${contentDigest.slice(0, 16)}-${position + 1}` };
    sink.sources?.set(identified, { filename: doc.filename, documentIndex, format: "csv" });
    sink.sourceFormats?.set(identified, "csv");
    target.push(identified);
  }
  for (const [key, count] of current) previous.set(key, Math.max(previous.get(key) ?? 0, count));
  sink.duplicatesDropped += dropped;
  if (dropped > 0) warn(`${dropped} purchase(s) in ${doc.filename} duplicate purchases from an earlier CSV and were dropped.`);
  if (unverified > 0) warn(unverifiedPurchaseWarning(unverified, doc.filename));
  return acquisitions.length;
}

export function mergeCapitalAcquisitions(
  existing: readonly CapitalAcquisition[],
  incoming: readonly CapitalAcquisition[],
  sources: WeakMap<object, StructuredSource> | undefined,
): { added: CapitalAcquisition[]; skipped: number; warnings: { filename: string; message: string }[] } {
  const merged = mergeRecordsWithUniqueIds(existing, incoming, replayKey, { fallbackPrefix: "acquisition" });
  const known = new Set(existing.map(acquisitionKey));
  const unverified = new Map<string, number>();
  for (const record of merged.keptIncoming) {
    if (hasVerifiedAccountId(record.accountId) || !known.has(acquisitionKey(record))) continue;
    const filename = sources?.get(record)?.filename ?? "the import";
    unverified.set(filename, (unverified.get(filename) ?? 0) + 1);
  }
  const warnings = [...unverified].map(([filename, count]) => ({ filename, message: unverifiedPurchaseWarning(count, filename) }));
  return { added: merged.records.slice(existing.length), skipped: merged.skipped, warnings };
}
