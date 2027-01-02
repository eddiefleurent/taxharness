import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  hasCompatibleCorrectedScope,
} from "../../pipeline/corrected-supersession.js";
import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import { mergeCapitalAcquisitions } from "../../pipeline/dedupe-acquisitions.js";
import { ownerConflictWarningMessage } from "../../pipeline/dedupe-record-owner.js";
import { isCorrectedDraftRecord, reconcileCrossBatchKind } from "../../pipeline/draft-lifecycle-merge.js";
import { maskedLotMatcher } from "../../pipeline/masked-lot-key.js";
import {
  extractCarryforwardDraft,
  mergeCarryforwardFields,
  mergeRecordKind,
  RECORD_KEYS,
  RECORD_KINDS,
} from "../../pipeline/return-merge.js";
import { FORM_8606_FIELDS } from "../../pipeline/return-merge-draft-helpers.js";
import { scheduleAWithholdingCents } from "../../pipeline/schedule-a-merge.js";
import type { SourceFormat, StructuredImportSink } from "../../pipeline/structured-import.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  CapitalAcquisitionSchema,
  CapitalLotSchema,
  Form1099DivSchema,
  Form1099IntSchema,
  TaxReturnInputSchema,
} from "../../tax/core/schemas.js";
import { inputAfterEdit } from "../workspace/binding.js";
import type { IngestWarning } from "./fs.js";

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

function applyRawForm8606Patch(rawBase: unknown, updated: unknown): unknown {
  if (rawBase === undefined) return updated;
  if (!isRecord(rawBase) || !isRecord(updated)) return rawBase;
  const patched: Record<string, unknown> = { ...rawBase };
  let changed = false;
  for (const field of FORM_8606_FIELDS) {
    if (updated[field] === undefined) continue;
    const rawValue = Object.hasOwn(rawBase, field) ? rawBase[field] : undefined;
    if ((rawValue === undefined || rawValue === 0) && patched[field] !== updated[field]) {
      patched[field] = updated[field];
      changed = true;
    }
  }
  return changed ? patched : rawBase;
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
  const lotMatcher = maskedLotMatcher(rawBaseLots, sink.capitalLots, RECORD_KEYS.capitalLots, RECORD_KEYS.capitalLots);
  const { keyOf: lotKeyOf, incoming: incomingLots } = lotMatcher;
  const baseLotCounts = new Map<string, number>();
  for (const record of rawBaseLots) {
    const key = lotKeyOf(record);
    baseLotCounts.set(key, (baseLotCounts.get(key) ?? 0) + 1);
  }
  const supersedingLotScopes = collectSupersedingCorrectedLotScopes({
    existingCountByKey: baseLotCounts,
    incoming: incomingLots,
    keyOf: (record) => lotKeyOf(record),
    parsedOf: (record) => record,
    isCorrected: (record) => isCorrectedDraftRecord(record),
  });
  const retainSupersedingLot = (record: unknown): boolean => {
    if (supersedingLotScopes.isEmpty() || !isCorrectedDraftRecord(record)) return false;
    const parsed = CapitalLotSchema.safeParse(record);
    return parsed.success && hasCompatibleCorrectedScope(capitalLotSupersessionScope(parsed.data), supersedingLotScopes);
  };
  const mergedLots = mergeRecordKind("capitalLots", rawBaseLots, incomingLots, { keyOf: lotKeyOf, retainDuplicate: retainSupersedingLot });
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
  const baseIntKeys = new Set(rawBaseInts.map(RECORD_KEYS.form1099Ints));
  const baseDivKeys = new Set(rawBaseDivs.map(RECORD_KEYS.form1099Divs));
  const lotsPartition = partitionIncoming(lotKeyOf, rawBaseLots, incomingLots, retainSupersedingLot);
  const intsKept = sink.structured1099Ints.filter((record) => keptInts.has(record));
  const divsKept = sink.structured1099Divs.filter((record) => keptDivs.has(record));
  const ints = { kept: intsKept, unmatched: intsKept.filter((record) => !baseIntKeys.has(RECORD_KEYS.form1099Ints(record))) };
  const divs = { kept: divsKept, unmatched: divsKept.filter((record) => !baseDivKeys.has(RECORD_KEYS.form1099Divs(record))) };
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
    mergedInts.records.slice(0, rawBaseInts.length).filter((record) => !supersededBaseInts.has(record)),
    Form1099IntSchema,
  );
  const baseDivs = validBaseRecords(
    mergedDivs.records.slice(0, rawBaseDivs.length).filter((record) => !supersededBaseDivs.has(record)),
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
  const baseAcquisitions = validBaseRecords(arr("capitalAcquisitions"), CapitalAcquisitionSchema);
  const mergedAcquisitions = mergeCapitalAcquisitions(baseAcquisitions, sink.capitalAcquisitions ?? [], sink.sources);
  warnings.push(...mergedAcquisitions.warnings);
  for (const warning of [...reconciledInts.warnings, ...reconciledDivs.warnings, ...reconciledLots.warnings]) {
    warnings.push({ filename: warning.filename, message: warning.message });
  }
  for (const conflict of mergedInts.ownerConflicts) {
    warnings.push({ filename: "Owner Attribution", message: ownerConflictWarningMessage("form1099Ints", conflict) });
  }
  for (const conflict of mergedDivs.ownerConflicts) {
    warnings.push({ filename: "Owner Attribution", message: ownerConflictWarningMessage("form1099Divs", conflict) });
  }

  const duplicatesDropped =
    sink.duplicatesDropped +
    mergedInts.skipped +
    mergedDivs.skipped +
    mergedLots.skipped +
    mergedAcquisitions.skipped +
    (sink.capitalLots.length - incomingLots.length) +
    reconciledInts.supersededIncoming.length +
    reconciledDivs.supersededIncoming.length +
    reconciledLots.supersededIncoming.length;
  const incomingCarryforward = sink.carryforwardTaxInput ?? {};
  const { spouseForm8606: _nonJointSpouseBasis, ...nonJointCarryforward } = incomingCarryforward;
  const extractedBase = extractCarryforwardDraft(base);
  const parsedMetaYear = TaxReturnInputSchema.shape.taxYear.safeParse(meta.taxYear);
  const baseWithYear =
    extractedBase.taxYear === undefined && parsedMetaYear.success ? { ...extractedBase, taxYear: parsedMetaYear.data } : extractedBase;
  const carryforwardUpdate = mergeCarryforwardFields(
    baseWithYear,
    meta.filingStatus === "mfj" ? incomingCarryforward : nonJointCarryforward,
    (warning) => warnings.push({ filename: warning.filename, message: warning.message }),
  );
  const form8606Patch =
    "form8606" in carryforwardUpdate ? { form8606: applyRawForm8606Patch(base.form8606, carryforwardUpdate.form8606) } : {};
  const spouseForm8606Patch =
    "spouseForm8606" in carryforwardUpdate
      ? { spouseForm8606: applyRawForm8606Patch(base.spouseForm8606, carryforwardUpdate.spouseForm8606) }
      : {};
  const recordDefaults = Object.fromEntries(RECORD_KINDS.filter((field) => field !== "form1098s").map((field) => [field, arr(field)]));
  const baseComparable: Record<string, unknown> = { ...base, ...recordDefaults };
  const merged: Record<string, unknown> = {
    ...base,
    ...carryforwardUpdate,
    ...form8606Patch,
    ...spouseForm8606Patch,
    roundingMode: base.roundingMode === undefined ? "wholeDollar" : base.roundingMode,
    taxYear: meta.taxYear,
    filingStatus: meta.filingStatus,
    state: meta.state,
    ...recordDefaults,
    form1099Ints: reconciledInts.records,
    form1099Divs: reconciledDivs.records,
    capitalLots: reconciledLots.records,
    ...(mergedAcquisitions.added.length > 0 ? { capitalAcquisitions: [...arr("capitalAcquisitions"), ...mergedAcquisitions.added] } : {}),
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
