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

export function importAcquisitions(
  sink: AcquisitionImportSink,
  doc: { filename: string },
  documentIndex: number,
  acquisitions: readonly CapitalAcquisition[] | undefined,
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
  for (const acquisition of acquisitions) {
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
    const identified = { ...acquisition, id: `import-${documentIndex}-${acquisition.id}` };
    sink.sources?.set(identified, { filename: doc.filename, documentIndex, format: "csv" });
    sink.sourceFormats?.set(identified, "csv");
    target.push(identified);
  }
  for (const [key, count] of current) previous.set(key, Math.max(previous.get(key) ?? 0, count));
  sink.duplicatesDropped += dropped;
  if (dropped > 0) warn(`${dropped} purchase(s) in ${doc.filename} duplicate purchases from an earlier CSV and were dropped.`);
  if (unverified > 0) {
    warn(
      `${unverified} purchase(s) in ${doc.filename} match an earlier purchase but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
    );
  }
  return acquisitions.length;
}

export function mergeCapitalAcquisitions(
  existing: readonly CapitalAcquisition[],
  incoming: readonly CapitalAcquisition[],
): { records: CapitalAcquisition[]; added: CapitalAcquisition[]; skipped: number } {
  const merged = mergeRecordsWithUniqueIds(existing, incoming, acquisitionKey, { fallbackPrefix: "acquisition" });
  return { records: merged.records, added: merged.records.slice(existing.length), skipped: merged.skipped };
}
