import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  hasCompatibleCorrectedScope,
} from "../../pipeline/corrected-supersession.js";
import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import { isMaskedAccountId, isTokenizedAccountId, structuredLotKey } from "../../pipeline/dedupe-lots.js";
import { isCorrectedDraftRecord, reconcileCrossBatchKind } from "../../pipeline/draft-lifecycle-merge.js";
import {
  extractCarryforwardDraft,
  mergeCarryforwardFields,
  mergeRecordKind,
  RECORD_KEYS,
  RECORD_KINDS,
} from "../../pipeline/return-merge.js";
import { scheduleAWithholdingCents } from "../../pipeline/schedule-a-merge.js";
import type { SourceFormat, StructuredImportSink } from "../../pipeline/structured-import.js";
import { isRecord } from "../../tax/core/guards.js";
import { CapitalLotSchema, Form1099DivSchema, Form1099IntSchema, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { inputAfterEdit } from "../workspace/binding.js";
import type { IngestWarning } from "./fs.js";

const MASKED_ACCOUNT_PREFIX = /^(?:\*+|•+|#+|…|\.{2,}|x{2,})[\s._-]*[\p{L}\p{N}]{0,4}$/iu;
const LABELED_LAST_FOUR_SUFFIX = /\b(?:ending\s+in|last[\s-]*(?:4|four))\b(.*)$/i;
const LEADING_MASK_TOKENS = /^(?:[*•#….\s_-]|x{2,}|x(?=[\s._-]|$|[*•#….\d]))+/iu;

function isMaskedLotAccount(accountId: string): boolean {
  const trimmed = accountId.trim();
  if (trimmed === "" || isTokenizedAccountId(trimmed)) return false;
  return isMaskedAccountId(trimmed) || MASKED_ACCOUNT_PREFIX.test(trimmed);
}

function canonicalMaskedAccountId(accountId: string): string | undefined {
  const trimmed = accountId.trim();
  if (trimmed === "" || isTokenizedAccountId(trimmed)) return undefined;
  if (isMaskedLotAccount(trimmed)) {
    const labeled = LABELED_LAST_FOUR_SUFFIX.exec(trimmed)?.[1] ?? trimmed;
    const stripped = labeled.replace(LEADING_MASK_TOKENS, "");
    const characters = [...stripped.replace(/[^\p{L}\p{N}]/gu, "")];
    if (characters.length === 0) return undefined;
    return `****${characters.slice(-4).join("").toLowerCase()}`;
  }
  const characters = [...trimmed.replace(/[^\p{L}\p{N}]/gu, "")];
  if (characters.length <= 4) return undefined;
  return `****${characters.slice(-4).join("").toLowerCase()}`;
}

function lotKeyFor(existing: readonly unknown[], incoming: readonly unknown[]): (record: unknown) => string {
  const keyOf = RECORD_KEYS.capitalLots;
  const buckets = new Map<string, { hasMasked: boolean; unmaskedExactKeys: Set<string> }>();
  const inspect = (record: unknown): { exactKey: string; canonicalKey?: string; masked: boolean } => {
    const exactKey = keyOf(record);
    if (isCorrectedDraftRecord(record)) return { exactKey, masked: false };
    const parsed = CapitalLotSchema.safeParse(record);
    if (!parsed.success || parsed.data.accountId === undefined) return { exactKey, masked: false };
    const canonicalAccount = canonicalMaskedAccountId(parsed.data.accountId);
    if (canonicalAccount === undefined) return { exactKey, masked: false };
    return {
      exactKey,
      canonicalKey: structuredLotKey({ ...parsed.data, accountId: canonicalAccount }),
      masked: isMaskedLotAccount(parsed.data.accountId),
    };
  };
  for (const collection of [existing, incoming]) {
    for (const record of collection) {
      const info = inspect(record);
      if (info.canonicalKey === undefined) continue;
      let bucket = buckets.get(info.canonicalKey);
      if (!bucket) {
        bucket = { hasMasked: false, unmaskedExactKeys: new Set() };
        buckets.set(info.canonicalKey, bucket);
      }
      if (info.masked) bucket.hasMasked = true;
      else bucket.unmaskedExactKeys.add(info.exactKey);
    }
  }
  const foldableCanonicalKeys = new Set<string>();
  for (const [canonicalKey, bucket] of buckets) {
    if (bucket.hasMasked && bucket.unmaskedExactKeys.size <= 1) foldableCanonicalKeys.add(canonicalKey);
  }
  return (record) => {
    const info = inspect(record);
    return info.canonicalKey !== undefined && foldableCanonicalKeys.has(info.canonicalKey) ? info.canonicalKey : info.exactKey;
  };
}

function partitionIncoming<T>(
  keyOf: (record: unknown) => string,
  existing: readonly unknown[],
  incoming: readonly T[],
  retainDuplicate?: (record: T) => boolean,
): { kept: T[]; unmatched: T[] } {
  if (existing.length === 0) return { kept: [...incoming], unmatched: [...incoming] };
  const available = new Map<string, number>();
  for (const record of existing) {
    const key = keyOf(record);
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const existingKeys = new Set(available.keys());
  const kept: T[] = [];
  const unmatched: T[] = [];
  for (const record of incoming) {
    const key = keyOf(record);
    const remaining = available.get(key) ?? 0;
    if (remaining > 0) {
      available.set(key, remaining - 1);
      if (!retainDuplicate?.(record)) continue;
    }
    kept.push(record);
    if (!existingKeys.has(key)) unmatched.push(record);
  }
  return { kept, unmatched };
}

function validBaseRecords<T>(
  items: readonly unknown[],
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
): T[] {
  const out: T[] = [];
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

interface StructuredRecordMeta {
  filename?: string;
  format?: SourceFormat;
}

interface StructuredRecordProvenance {
  form1099Ints: ReadonlyMap<number, StructuredRecordMeta>;
  form1099Divs: ReadonlyMap<number, StructuredRecordMeta>;
  capitalLots: ReadonlyMap<number, StructuredRecordMeta>;
}

function buildProvenanceMap(
  baseCount: number,
  keptIncoming: readonly unknown[],
  sink: StructuredImportSink,
): Map<number, StructuredRecordMeta> {
  const map = new Map<number, StructuredRecordMeta>();
  for (const [offset, record] of keptIncoming.entries()) {
    if (typeof record !== "object" || record === null) continue;
    const filename = sink.sources?.get(record)?.filename;
    const format = sink.sourceFormats?.get(record);
    if (filename !== undefined || format !== undefined) {
      map.set(baseCount + offset, { ...(filename !== undefined ? { filename } : {}), ...(format !== undefined ? { format } : {}) });
    }
  }
  return map;
}

export function mergeStructuredIngest(
  base: Record<string, unknown>,
  sink: StructuredImportSink,
  warnings: IngestWarning[],
  meta: { taxYear: number; filingStatus: string; state: string },
): { merged: Record<string, unknown>; duplicatesDropped: number; structuredProvenance: StructuredRecordProvenance } {
  const arr = (field: string): unknown[] => (Array.isArray(base[field]) ? base[field] : []);
  const rawBaseInts = arr("form1099Ints");
  const rawBaseDivs = arr("form1099Divs");
  const rawBaseLots = arr("capitalLots");
  const mergedInts = mergeRecordKind("form1099Ints", rawBaseInts, sink.structured1099Ints);
  const mergedDivs = mergeRecordKind("form1099Divs", rawBaseDivs, sink.structured1099Divs);
  const lotKeyOf = lotKeyFor(rawBaseLots, sink.capitalLots);
  const baseLotCounts = new Map<string, number>();
  for (const record of rawBaseLots) {
    const key = lotKeyOf(record);
    baseLotCounts.set(key, (baseLotCounts.get(key) ?? 0) + 1);
  }
  const supersedingLotScopes = collectSupersedingCorrectedLotScopes({
    existingCountByKey: baseLotCounts,
    incoming: sink.capitalLots,
    keyOf: (record) => lotKeyOf(record),
    parsedOf: (record) => record,
    isCorrected: (record) => isCorrectedDraftRecord(record),
  });
  const retainSupersedingLot = (record: unknown): boolean => {
    if (supersedingLotScopes.isEmpty() || !isCorrectedDraftRecord(record)) return false;
    const parsed = CapitalLotSchema.safeParse(record);
    return parsed.success && hasCompatibleCorrectedScope(capitalLotSupersessionScope(parsed.data), supersedingLotScopes);
  };
  const mergedLots = mergeRecordKind("capitalLots", rawBaseLots, sink.capitalLots, {
    keyOf: lotKeyOf,
    retainDuplicate: retainSupersedingLot,
  });
  const reconciledInts = reconcileCrossBatchKind({
    kind: "form1099Ints",
    existingCount: rawBaseInts.length,
    merged: mergedInts.records,
    keptIncoming: mergedInts.keptIncoming,
  });
  const reconciledDivs = reconcileCrossBatchKind({
    kind: "form1099Divs",
    existingCount: rawBaseDivs.length,
    merged: mergedDivs.records,
    keptIncoming: mergedDivs.keptIncoming,
  });
  const reconciledLots = reconcileCrossBatchKind({
    kind: "capitalLots",
    existingCount: rawBaseLots.length,
    merged: mergedLots.records,
    keptIncoming: mergedLots.keptIncoming,
  });
  const keptInts = new Set<unknown>(reconciledInts.keptIncoming);
  const keptDivs = new Set<unknown>(reconciledDivs.keptIncoming);
  const keptLots = new Set<unknown>(reconciledLots.keptIncoming);
  const intsPartition = partitionIncoming(RECORD_KEYS.form1099Ints, rawBaseInts, sink.structured1099Ints);
  const divsPartition = partitionIncoming(RECORD_KEYS.form1099Divs, rawBaseDivs, sink.structured1099Divs);
  const lotsPartition = partitionIncoming(lotKeyOf, rawBaseLots, sink.capitalLots, retainSupersedingLot);
  const ints = {
    kept: intsPartition.kept.filter((record) => keptInts.has(record)),
    unmatched: intsPartition.unmatched.filter((record) => keptInts.has(record)),
  };
  const divs = {
    kept: divsPartition.kept.filter((record) => keptDivs.has(record)),
    unmatched: divsPartition.unmatched.filter((record) => keptDivs.has(record)),
  };
  const lots = {
    kept: lotsPartition.kept.filter((record) => keptLots.has(record)),
    unmatched: lotsPartition.unmatched.filter((record) => keptLots.has(record)),
  };
  const sourceLabel = (record: object) => {
    switch (sink.sourceFormats?.get(record)) {
      case "txf":
        return "the TXF import";
      case "csv":
        return "the CSV import";
      case "spreadsheet":
        return "the spreadsheet import";
      default:
        return "a structured import";
    }
  };

  sink.importWarnings.push(
    ...crossFormatDuplicateWarnings({
      pdfInts: [],
      pdfDivs: [],
      pdfLots: [],
      structuredInts: ints.kept,
      structuredDivs: divs.kept,
      structuredLots: lots.kept,
      pdfLabel: () => "a PDF import",
      structuredLabel: (record) => sink.sources?.get(record)?.filename ?? sourceLabel(record),
      structuredFormat: (record) => sink.sourceFormats?.get(record),
    }),
  );

  const supersededBaseInts = new Set<unknown>(reconciledInts.supersededExisting);
  const supersededBaseDivs = new Set<unknown>(reconciledDivs.supersededExisting);
  const supersededBaseLots = new Set<unknown>(reconciledLots.supersededExisting);
  const baseInts = validBaseRecords(
    rawBaseInts.filter((record) => !supersededBaseInts.has(record)),
    Form1099IntSchema,
  );
  const baseDivs = validBaseRecords(
    rawBaseDivs.filter((record) => !supersededBaseDivs.has(record)),
    Form1099DivSchema,
  );
  const baseLots = validBaseRecords(
    rawBaseLots.filter((record) => !supersededBaseLots.has(record)),
    CapitalLotSchema,
  );
  if (
    baseInts.length + baseDivs.length + baseLots.length > 0 &&
    ints.unmatched.length + divs.unmatched.length + lots.unmatched.length > 0
  ) {
    sink.importWarnings.push(
      ...crossFormatDuplicateWarnings({
        pdfInts: ints.unmatched,
        pdfDivs: divs.unmatched,
        pdfLots: lots.unmatched,
        structuredInts: baseInts,
        structuredDivs: baseDivs,
        structuredLots: baseLots,
        incremental: true,
        pdfLabel: sourceLabel,
        structuredLabel: () => "the existing draft",
      }),
    );
  }
  warnings.push(...sink.importWarnings);
  for (const warning of [...reconciledInts.warnings, ...reconciledDivs.warnings, ...reconciledLots.warnings]) {
    warnings.push({ filename: warning.filename, message: warning.message });
  }

  const duplicatesDropped =
    sink.duplicatesDropped +
    mergedInts.skipped +
    mergedDivs.skipped +
    mergedLots.skipped +
    reconciledInts.supersededIncoming.length +
    reconciledDivs.supersededIncoming.length +
    reconciledLots.supersededIncoming.length;
  const incomingCarryforward = sink.carryforwardTaxInput ?? {};
  const { spouseForm8606: _nonJointSpouseBasis, ...nonJointCarryforward } = incomingCarryforward;
  const carryforwardUpdate = mergeCarryforwardFields(
    extractCarryforwardDraft(base),
    meta.filingStatus === "mfj" ? incomingCarryforward : nonJointCarryforward,
  );
  const recordDefaults = Object.fromEntries(RECORD_KINDS.filter((field) => field !== "form1098s").map((field) => [field, arr(field)]));
  const baseComparable: Record<string, unknown> = { ...base, ...recordDefaults };
  const merged: Record<string, unknown> = {
    ...base,
    ...carryforwardUpdate,
    roundingMode: base.roundingMode === undefined ? "wholeDollar" : base.roundingMode,
    taxYear: meta.taxYear,
    filingStatus: meta.filingStatus,
    state: meta.state,
    ...recordDefaults,
    form1099Ints: reconciledInts.records,
    form1099Divs: reconciledDivs.records,
    capitalLots: reconciledLots.records,
  };
  if (isRecord(base.scheduleA)) {
    const baseParsed = TaxReturnInputSchema.safeParse({
      ...baseComparable,
      taxYear: meta.taxYear,
      filingStatus: meta.filingStatus,
      state: meta.state,
    });
    const mergedParsed = TaxReturnInputSchema.safeParse(merged);
    if (baseParsed.success && mergedParsed.success && baseParsed.data.scheduleA) {
      const baseWithheld = scheduleAWithholdingCents(baseParsed.data);
      const mergedWithheld = scheduleAWithholdingCents(mergedParsed.data);
      if (baseParsed.data.scheduleA.stateAndLocalTaxesCents === baseWithheld && baseWithheld !== mergedWithheld) {
        merged.scheduleA = { ...base.scheduleA, stateAndLocalTaxesCents: mergedWithheld };
      }
    }
  }
  const structuredProvenance: StructuredRecordProvenance = {
    form1099Ints: buildProvenanceMap(reconciledInts.records.length - reconciledInts.keptIncoming.length, reconciledInts.keptIncoming, sink),
    form1099Divs: buildProvenanceMap(reconciledDivs.records.length - reconciledDivs.keptIncoming.length, reconciledDivs.keptIncoming, sink),
    capitalLots: buildProvenanceMap(reconciledLots.records.length - reconciledLots.keptIncoming.length, reconciledLots.keptIncoming, sink),
  };
  return { merged: inputAfterEdit(baseComparable, merged), duplicatesDropped, structuredProvenance };
}
