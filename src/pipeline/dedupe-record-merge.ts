import type { PdfSource } from "./types.js";

export interface KindMergeResult<T> {
  records: T[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  skipped: number;
  keptIncoming: T[];
  skippedRecords: T[];
}

export function uniqueId(id: string, taken: Set<string>, nextSuffix?: Map<string, number>): string {
  if (!taken.has(id)) return id;
  let suffix = nextSuffix?.get(id) ?? 2;
  while (taken.has(`${id}~${suffix}`)) suffix += 1;
  nextSuffix?.set(id, suffix + 1);
  return `${id}~${suffix}`;
}

function recordIdOf(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null || !("id" in record)) return undefined;
  return typeof record.id === "string" && record.id.length > 0 ? record.id : undefined;
}

export function mergeRecordsWithUniqueIds<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (record: T) => string,
  options?: {
    fallbackPrefix?: string;
    preserveIds?: boolean;
    retainDuplicate?: (record: T) => boolean;
    existingSources?: Partial<Record<number, PdfSource>>;
    incomingSources?: Partial<Record<number, PdfSource>>;
    remap?: (source: PdfSource) => PdfSource;
  },
): KindMergeResult<T> {
  const available = new Map<string, number>();
  for (const record of existing) {
    const key = keyOf(record);
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const taken = new Set(existing.flatMap((record) => recordIdOf(record) ?? []));
  const nextSuffix = new Map<string, number>();
  const records: T[] = [...existing];
  const sources: Partial<Record<number, PdfSource>> = { ...options?.existingSources };
  const remap = options?.remap;
  const prefix = options?.fallbackPrefix ?? "record";
  let skipped = 0;
  const keptIncoming: T[] = [];
  const skippedRecords: T[] = [];
  incoming.forEach((record, index) => {
    const key = keyOf(record);
    const remaining = available.get(key) ?? 0;
    if (remaining > 0) {
      available.set(key, remaining - 1);
      if (!options?.retainDuplicate?.(record)) {
        skipped += 1;
        skippedRecords.push(record);
        return;
      }
    }
    const recordId = recordIdOf(record);
    const id = uniqueId(recordId ?? `${prefix}-${records.length}`, taken, nextSuffix);
    taken.add(id);
    const source = options?.incomingSources?.[index];
    if (source) sources[records.length] = remap ? remap(source) : source;
    keptIncoming.push(record);
    records.push(
      !options?.preserveIds && id !== recordId && typeof record === "object" && record !== null && !Array.isArray(record)
        ? { ...record, id }
        : record,
    );
  });
  const hasSources = options?.existingSources !== undefined || Object.keys(sources).length > 0;
  return {
    records,
    sources: hasSources ? sources : undefined,
    added: records.length - existing.length,
    skipped,
    keptIncoming,
    skippedRecords,
  };
}
