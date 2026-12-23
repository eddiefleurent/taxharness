import { isFields } from "../untrusted.js";
import { isRecordArrayKey, mergeAgreedRows, type RecordArrayKey, type RowPartition } from "./native-pdf-diff.js";
import { alignRows, compatibleIdentity, lockPriorYear } from "./native-pdf-lock.js";
import type { NormalizedPage } from "./native-pdf-money.js";
import { applyNativePatch } from "./native-pdf-patch.js";
import { RECORD_ARRAY_KEYS } from "./native-pdf-schema.js";

export type Partitions = Partial<Record<RecordArrayKey, RowPartition>>;

export function agreedOnly(agreed: NormalizedPage, partitions: Partitions, flaggedKeys: readonly string[] = []): NormalizedPage {
  const nonArrayFlagged = flaggedKeys.filter((key) => !isRecordArrayKey(key));
  const base = nonArrayFlagged.length > 0 ? applyNativePatch(agreed, {}, nonArrayFlagged) : agreed;
  const page: NormalizedPage = { ...base, legibility: "illegible" };
  const fields: Record<string, unknown> = page;
  for (const key of RECORD_ARRAY_KEYS) {
    const partition = partitions[key];
    if (!partition) continue;
    if (partition.agreed.length > 0) fields[key] = partition.agreed;
    else delete page[key];
  }
  return page;
}

export function survivorLoss(judged: NormalizedPage, survivor: NormalizedPage): boolean {
  if (judged.legibility === "illegible" || survivor.legibility === "illegible") return true;
  if (Boolean(survivor.priorYearForm1040) !== Boolean(judged.priorYearForm1040)) return true;
  return RECORD_ARRAY_KEYS.some((key) => {
    const read: object[] = survivor[key] ?? [];
    const rows: object[] = judged[key] ?? [];
    if (rows.length !== read.length) return true;
    const voided = (row: object) => "voided" in row && row.voided === true;
    if (!rows.some(voided)) return false;
    return alignRows(read, rows, compatibleIdentity)?.some((row, i) => voided(row) && !voided(read[i] ?? {})) ?? true;
  });
}

export function lostDisputedRecords(judged: NormalizedPage, partitions: Partitions, flaggedKeys: readonly string[]): boolean {
  if (flaggedKeys.includes("priorYearForm1040") && !judged.priorYearForm1040) return true;
  return RECORD_ARRAY_KEYS.some((key) => {
    const partition = partitions[key];
    if (!partition) return false;
    if ((judged[key]?.length ?? 0) > partition.agreed.length) return false;
    if (partition.disputedA.length > 0 && partition.disputedB.length > 0) return true;
    if (partition.disputedA.length === 0 && partition.disputedB.length === 0) return false;
    if (key !== "form1099Ints" && key !== "form1099Divs") return true;
    const oneSided =
      partition.disputedA.length > 0
        ? partition.disputedRows.slice(0, partition.disputedA.length)
        : partition.disputedRows.slice(partition.disputedA.length);
    return !oneSided.every((row) => "isSummary" in row && row.isSummary === true);
  });
}

export function reviewLegibility(page: NormalizedPage, a: NormalizedPage, b: NormalizedPage): NormalizedPage {
  return { ...page, legibility: a.legibility === "illegible" && b.legibility === "illegible" ? "illegible" : "degraded" };
}

export function reattachAgreedRows(
  patch: Record<string, unknown>,
  partitions: Partitions,
  priors?: { a: NormalizedPage; b: NormalizedPage },
): Record<string, unknown> | undefined {
  const out = { ...patch };
  if (priors) {
    const locked = lockPriorYear(priors.a, priors.b, patch.priorYearForm1040);
    if (!locked) return undefined;
    out.priorYearForm1040 = locked;
  }
  for (const key of RECORD_ARRAY_KEYS) {
    const partition = partitions[key];
    if (!partition) continue;
    const judged = patch[key];
    if (Array.isArray(judged) && !judged.every(isFields)) return undefined;
    const rows = mergeAgreedRows(partition, Array.isArray(judged) ? judged : []);
    if (!rows) return undefined;
    if (rows.length > 0) out[key] = rows;
    else delete out[key];
  }
  return out;
}
