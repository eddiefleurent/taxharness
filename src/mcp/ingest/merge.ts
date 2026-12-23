import type { ZipBudget } from "../../parsers/index.js";
import { type BrokerImportFile, MAX_PREVIEW_ROWS, previewBrokerImport } from "../../pipeline/broker-import-preview.js";
import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import {
  extractCarryforwardDraft,
  mergeCarryforwardFields,
  mergeRecordKind,
  RECORD_KEYS,
  RECORD_KINDS,
} from "../../pipeline/return-merge.js";
import { expandDocuments, type SourceFormat, type StructuredImportSink } from "../../pipeline/structured-import.js";
import type { IngestDocument } from "../../pipeline/types.js";
import { maskAccountIds, maskedCopyOf } from "../../redaction/index.js";
import {
  CapitalLotSchema,
  FilingStatusSchema,
  Form1099DivSchema,
  Form1099IntSchema,
  StateCodeSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../core/sanitize.js";
import { inputAfterEdit } from "../workspace/binding.js";
import type { IngestWarning } from "./fs.js";

function lotKeyFor(existing: readonly unknown[]): (record: unknown) => string {
  const keyOf = RECORD_KEYS.capitalLots;
  const existingKeys = new Set(existing.map(keyOf));
  return (record) => {
    const key = keyOf(record);
    const parsed = existingKeys.has(key) ? undefined : CapitalLotSchema.safeParse(record);
    const masked = parsed?.success ? maskedCopyOf(parsed.data) : undefined;
    const maskedKey = masked && keyOf(masked);
    return maskedKey !== undefined && existingKeys.has(maskedKey) ? maskedKey : key;
  };
}

function partitionIncoming<T>(
  keyOf: (record: unknown) => string,
  existing: readonly unknown[],
  incoming: readonly T[],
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
      continue;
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

export interface StructuredRecordMeta {
  filename?: string;
  format?: SourceFormat;
}

export interface StructuredRecordProvenance {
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
  const lotKeyOf = lotKeyFor(rawBaseLots);
  const mergedLots = mergeRecordKind("capitalLots", rawBaseLots, sink.capitalLots, { keyOf: lotKeyOf });
  const ints = partitionIncoming(RECORD_KEYS.form1099Ints, rawBaseInts, sink.structured1099Ints);
  const divs = partitionIncoming(RECORD_KEYS.form1099Divs, rawBaseDivs, sink.structured1099Divs);
  const lots = partitionIncoming(lotKeyOf, rawBaseLots, sink.capitalLots);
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

  const baseInts = validBaseRecords(rawBaseInts, Form1099IntSchema);
  const baseDivs = validBaseRecords(rawBaseDivs, Form1099DivSchema);
  const baseLots = validBaseRecords(rawBaseLots, CapitalLotSchema);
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

  const duplicatesDropped = sink.duplicatesDropped + mergedInts.skipped + mergedDivs.skipped + mergedLots.skipped;
  const carryforwardUpdate = mergeCarryforwardFields(extractCarryforwardDraft(base), sink.carryforwardTaxInput ?? {});
  const recordDefaults = Object.fromEntries(RECORD_KINDS.filter((field) => field !== "form1098s").map((field) => [field, arr(field)]));
  const baseComparable: Record<string, unknown> = { ...base, ...recordDefaults };
  const merged: Record<string, unknown> = {
    ...base,
    ...carryforwardUpdate,
    taxYear: meta.taxYear,
    filingStatus: meta.filingStatus,
    state: meta.state,
    ...recordDefaults,
    form1099Ints: mergedInts.records,
    form1099Divs: mergedDivs.records,
    capitalLots: mergedLots.records,
  };
  const structuredProvenance: StructuredRecordProvenance = {
    form1099Ints: buildProvenanceMap(rawBaseInts.length, mergedInts.keptIncoming, sink),
    form1099Divs: buildProvenanceMap(rawBaseDivs.length, mergedDivs.keptIncoming, sink),
    capitalLots: buildProvenanceMap(rawBaseLots.length, mergedLots.keptIncoming, sink),
  };
  return { merged: inputAfterEdit(baseComparable, merged), duplicatesDropped, structuredProvenance };
}

export async function buildBrokerDryRunPreview(options: {
  documents: readonly IngestDocument[];
  base: Record<string, unknown>;
  taxYear: TaxYear;
  filingStatus?: string;
  state?: string;
  warnings: readonly IngestWarning[];
  zipBudget: ZipBudget;
  workspace?: { id: string; revision: number };
}): Promise<Record<string, unknown>> {
  const labelSet = new Set<string>();
  collectCallerLabels(options.base, labelSet);
  const sanitize = createDiagnosticSanitizer([...labelSet]);
  const previewWarnings: string[] = options.warnings.map((warning) => sanitize(warning.message));
  async function* streamPreviewFiles(): AsyncGenerator<BrokerImportFile> {
    for (const topDoc of options.documents) {
      const unpackWarnings: Array<{ filename: string; message: string }> = [];
      try {
        for await (const doc of expandDocuments([topDoc], options.zipBudget, unpackWarnings)) {
          const bytes = typeof doc.content === "string" ? new TextEncoder().encode(doc.content) : doc.content;
          yield { name: doc.filename, bytes, ...(doc.txfReferenceProfile ? { txfReferenceProfile: doc.txfReferenceProfile } : {}) };
        }
      } catch (err) {
        if (
          options.zipBudget.exceeded ||
          options.zipBudget.usedEntries > options.zipBudget.maxEntries ||
          options.zipBudget.usedBytes > options.zipBudget.maxTotalBytes
        )
          throw err;
        previewWarnings.push(
          sanitize(`${topDoc.filename}: ${err instanceof Error ? err.message : `Failed to unpack ${topDoc.filename}.`}`),
        );
      } finally {
        for (const warning of unpackWarnings) previewWarnings.push(sanitize(warning.message));
      }
    }
  }
  const parsedStatus = FilingStatusSchema.safeParse(options.filingStatus ?? options.base.filingStatus);
  const parsedState = StateCodeSchema.safeParse(options.state ?? options.base.state);
  const baseDraft: TaxReturnInputDraft = {
    ...options.base,
    taxYear: options.taxYear,
    filingStatus: parsedStatus.success ? parsedStatus.data : "mfj",
    state: parsedState.success ? parsedState.data : "none",
  };
  const preview = await previewBrokerImport(
    streamPreviewFiles(),
    baseDraft,
    (candidate) => calculateReturn(TaxReturnInputSchema.parse(candidate)),
    options.zipBudget,
    sanitize,
  );
  return maskAccountIds({
    dryRun: true,
    taxYear: options.taxYear,
    files: preview.files,
    rows: preview.rows.slice(0, MAX_PREVIEW_ROWS),
    newCount: preview.newCount,
    onReturnCount: preview.onReturnCount,
    otherRecordCount: preview.otherRecordCount,
    proceedsCents: preview.proceedsCents,
    basisCents: preview.basisCents,
    warnings: [...previewWarnings, ...preview.warnings.map(sanitize)],
    ...(preview.before ? { before: preview.before } : {}),
    ...(preview.after ? { after: preview.after } : {}),
    ...(options.workspace ? { workspace: options.workspace.id, revision: options.workspace.revision } : {}),
  });
}
