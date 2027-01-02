import type { z } from "zod";
import { hasLotStateWithholding } from "../tax/core/capital-lot-withholding.js";
import {
  CapitalLotSchema,
  Form1098ESchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  type TaxReturnInputDraft,
  type UnreadPage,
  W2Schema,
} from "../tax/core/schemas.js";
import { Form1099QSchema } from "../tax/core/schemas-forms.js";
import { deriveForm8962Coverage, mergeForm8863, mergeForm8863WithStats, mergeForm8962, scheduleAWithholdingSources } from "../tax/index.js";
import { assertCapitalLotLimit, assertPreReconcileCapitalLotLimit } from "./capital-lot-limit.js";
import { mergeDraftCapitalLots } from "./capital-lot-merge.js";
import {
  form1098EDedupKey,
  form1098RecordKey,
  form1099DivDedupKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  form1099KDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099QDedupKey,
  form1099RDedupKey,
  form1099SaDedupKey,
  formSsa1099DedupKey,
  formW2GDedupKey,
  structuredLotKey,
  w2DedupKey,
} from "./dedupe.js";
import { mergeDraftForm1095AsAndForm8962, reconcilePatchedForm1095As } from "./dedupe-form1095a.js";
import { type KindMergeResult, mergeRecordsWithUniqueIds, uniqueId } from "./dedupe-record-merge.js";
import { extractRecordIdentity, reconcileCrossBatchKind, withCorrectedDedupKey } from "./draft-lifecycle-merge.js";
import { mergeCarryforwardFields, mergeDraftIso, mergeFileKeys, mergeSpecialFormFields } from "./return-merge-schedule-a.js";
import { mergeBatchScheduleA } from "./schedule-a-merge.js";
import { mergeScheduleK1Records } from "./schedule-k1-merge.js";
import type { IngestPipelineResult, PageAuditRecord, PdfSource, RecordSources } from "./types.js";
import { confirmMergedW2Owner } from "./w2-fallback-merge.js";

export {
  CARRYFORWARD_FIELD_REGISTRY,
  type CarryforwardFieldKey,
  type CarryforwardMergeKind,
  extractCarryforwardDraft,
  hasNonSaltScheduleA,
  type MergeWarningEntry,
  mergeAcceleratedDeathBenefits,
  mergeCarryforwardFields,
  mergeDraftIso,
  mergeFileKeys,
  mergeForm982,
  mergeIso,
  mergeScheduleA,
  SCHEDULE_A_MERGE_STRATEGIES,
  type ScheduleAMergeStrategy,
} from "./return-merge-schedule-a.js";
export { deriveForm8962Coverage, mergeForm8863, mergeForm8962, reconcilePatchedForm1095As, uniqueId };
export const RECORD_KINDS = [
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "form1099Rs",
  "form1099Necs",
  "form1099Miscs",
  "capitalLots",
  "form1099Gs",
  "form1099Ks",
  "formW2Gs",
  "form1098Es",
  "form1098s",
  "form1099Qs",
  "form1099SAs",
  "ssa1099s",
] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
const NON_SCHEDULE_A_KINDS = new Set<RecordKind>(["capitalLots", "form1098Es", "form1099Qs", "form1099SAs", "ssa1099s"]);
const SCHEDULE_A_RECORD_KINDS: ReadonlySet<RecordKind> = new Set(RECORD_KINDS.filter((kind) => !NON_SCHEDULE_A_KINDS.has(kind)));
type DraftRecord<K extends RecordKind> = NonNullable<TaxReturnInputDraft[K]>[number];
function isForm1098Draft(record: unknown): record is DraftRecord<"form1098s"> {
  return Form1098Schema.safeParse(record).success;
}
export interface DraftMergeStats {
  recordsAdded: number;
  duplicatesSkipped: number;
  filesAdded: number;
  changed: boolean;
}
export interface DraftMergeBase {
  taxInput: TaxReturnInputDraft;
  audit: readonly PageAuditRecord[];
  fileKeys?: readonly string[];
  recordSources?: RecordSources;
  importWarnings: IngestPipelineResult["importWarnings"];
  totalCostUsd: number;
}
interface DraftMergeBatch {
  taxInput: TaxReturnInputDraft;
  audit?: readonly PageAuditRecord[];
  fileKeys?: readonly string[];
  records?: RecordSources;
  importWarnings?: IngestPipelineResult["importWarnings"];
  totalCostUsd?: number;
}
interface DraftMergeOptions {
  remapSource?: (source: PdfSource) => PdfSource;
  mergeUnreadPages?: (
    existing: readonly UnreadPage[] | undefined,
    incoming: readonly UnreadPage[] | undefined,
    uploadMap: readonly number[],
    offset: number,
  ) => UnreadPage[] | undefined;
}
export interface DraftMergeOutcome {
  taxInput: TaxReturnInputDraft;
  audit: readonly PageAuditRecord[];
  fileKeys: string[];
  uploadMap: number[];
  records: Partial<Record<RecordKind | "scheduleK1s" | "form1095As", Partial<Record<number, PdfSource>>>>;
  importWarnings: IngestPipelineResult["importWarnings"];
  totalCostUsd: number;
  carryforwardChanged: boolean;
  stats: DraftMergeStats;
}

function keyed<S extends z.ZodType>(schema: S, key: (record: z.output<S>) => string): (record: unknown) => string {
  return (record) => {
    const parsed = schema.safeParse(record);
    if (!parsed.success) return JSON.stringify(["unparsed", record]);
    try {
      return key(parsed.data);
    } catch {
      return JSON.stringify(["unkeyed", record]);
    }
  };
}
export const RECORD_KEYS: Record<RecordKind, (record: unknown) => string> = {
  w2s: withCorrectedDedupKey(keyed(W2Schema, (record) => w2DedupKey(record.ownerUncertain ? { ...record, owner: "primary" } : record))),
  form1099Ints: withCorrectedDedupKey(keyed(Form1099IntSchema, form1099IntDedupKey)),
  form1099Divs: withCorrectedDedupKey(keyed(Form1099DivSchema, form1099DivDedupKey)),
  form1099Rs: withCorrectedDedupKey(keyed(Form1099RSchema, form1099RDedupKey)),
  form1099Necs: withCorrectedDedupKey(keyed(Form1099NecSchema, form1099NecDedupKey)),
  form1099Miscs: withCorrectedDedupKey(keyed(Form1099MiscSchema, form1099MiscDedupKey)),
  capitalLots: withCorrectedDedupKey(keyed(CapitalLotSchema, structuredLotKey)),
  form1099Gs: withCorrectedDedupKey(keyed(Form1099GSchema, form1099GDedupKey)),
  form1099Ks: withCorrectedDedupKey(keyed(Form1099KSchema, form1099KDedupKey)),
  formW2Gs: withCorrectedDedupKey(keyed(FormW2GSchema, formW2GDedupKey)),
  form1098Es: withCorrectedDedupKey(keyed(Form1098ESchema, form1098EDedupKey)),
  form1099Qs: withCorrectedDedupKey(keyed(Form1099QSchema, form1099QDedupKey)),
  form1099SAs: withCorrectedDedupKey(keyed(Form1099SaSchema, form1099SaDedupKey)),
  ssa1099s: withCorrectedDedupKey(keyed(FormSSA1099Schema, formSsa1099DedupKey)),
  form1098s: keyed(Form1098Schema, form1098RecordKey),
};
export function mergeRecordKind<T>(
  kind: RecordKind,
  existing: readonly T[],
  incoming: readonly T[],
  options?: {
    keyOf?: (record: T) => string;
    retainDuplicate?: (record: T) => boolean;
    existingSources?: Partial<Record<number, PdfSource>>;
    incomingSources?: Partial<Record<number, PdfSource>>;
    remap?: (source: PdfSource) => PdfSource;
  },
): KindMergeResult<T> {
  const { keyOf, ...rest } = options ?? {};
  return mergeRecordsWithUniqueIds(existing, incoming, keyOf ?? RECORD_KEYS[kind], {
    fallbackPrefix: kind,
    preserveIds: kind === "ssa1099s",
    ...(kind === "capitalLots" || kind === "form1098s" ? {} : { identityOf: extractRecordIdentity }),
    ...(kind === "w2s" ? { mergeDuplicate: confirmMergedW2Owner } : {}),
    ...rest,
  });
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
function auditKey(record: PageAuditRecord): string {
  return JSON.stringify([record.source?.uploadIndex ?? null, record.source?.physicalPage ?? null, record.filename, record.pageIndex]);
}
export function mergeDraftBatch(base: DraftMergeBase, batch: DraftMergeBatch, options?: DraftMergeOptions): DraftMergeOutcome {
  const existingKeys = base.fileKeys ?? [];
  const { fileKeys, uploadMap, filesAdded } = mergeFileKeys(existingKeys, batch.fileKeys ?? []);
  const offset = existingKeys.length;
  const remap = options?.remapSource;
  const warnings: IngestPipelineResult["importWarnings"] = [];
  const taxInput: TaxReturnInputDraft = { ...base.taxInput };
  const records: Partial<Record<RecordKind | "scheduleK1s" | "form1095As", Partial<Record<number, PdfSource>>>> = {};
  const skippedSources = scheduleAWithholdingSources({});
  let recordsAdded = 0;
  let duplicatesSkipped = 0;
  let scheduleADuplicatesSkipped = 0;
  const scheduleCOwner = base.taxInput.scheduleCOwner ?? batch.taxInput.scheduleCOwner ?? "primary";
  const miscKey = withCorrectedDedupKey(keyed(Form1099MiscSchema, (record) => form1099MiscDedupKey(record, scheduleCOwner)));
  let supersededBaseForm1098s: DraftRecord<"form1098s">[] = [];
  let supersededIncomingForm1098s: DraftRecord<"form1098s">[] = [];
  let keptIncomingForm1098s: DraftRecord<"form1098s">[] = [];
  let hasSupersededScheduleARecord = false;
  const applyKind = <K extends RecordKind>(
    kind: K,
    existing: readonly DraftRecord<K>[] | undefined,
    incoming: readonly DraftRecord<K>[] | undefined,
  ): DraftRecord<K>[] => {
    const baseList = existing ?? [];
    const merged = mergeRecordKind(kind, baseList, incoming ?? [], {
      keyOf: kind === "form1099Miscs" ? miscKey : undefined,
      existingSources: base.recordSources?.[kind],
      incomingSources: batch.records?.[kind],
      remap,
    });
    const reconciled = reconcileCrossBatchKind({
      kind,
      existingCount: baseList.length,
      merged: merged.records,
      sources: merged.sources,
      keptIncoming: merged.keptIncoming,
    });
    recordsAdded += reconciled.added;
    duplicatesSkipped += merged.skipped;
    if (SCHEDULE_A_RECORD_KINDS.has(kind)) scheduleADuplicatesSkipped += merged.skipped;
    if (SCHEDULE_A_RECORD_KINDS.has(kind) && reconciled.supersededExisting.length > 0) hasSupersededScheduleARecord = true;
    warnings.push(...reconciled.warnings);
    if (reconciled.sources) records[kind] = reconciled.sources;
    const rows = existing || reconciled.added > 0 ? reconciled.records : undefined;
    if (rows !== undefined) Object.assign(taxInput, { [kind]: rows });
    if (kind === "form1098s") {
      supersededBaseForm1098s = reconciled.supersededExisting.filter(isForm1098Draft);
      supersededIncomingForm1098s = reconciled.supersededIncoming.filter(isForm1098Draft);
      keptIncomingForm1098s = reconciled.keptIncoming.filter(isForm1098Draft);
    }
    return [...merged.skippedRecords, ...reconciled.supersededIncoming];
  };
  skippedSources.w2s = applyKind("w2s", base.taxInput.w2s, batch.taxInput.w2s);
  skippedSources.form1099Ints = applyKind("form1099Ints", base.taxInput.form1099Ints, batch.taxInput.form1099Ints);
  skippedSources.form1099Divs = applyKind("form1099Divs", base.taxInput.form1099Divs, batch.taxInput.form1099Divs);
  skippedSources.form1099Rs = applyKind("form1099Rs", base.taxInput.form1099Rs, batch.taxInput.form1099Rs);
  skippedSources.form1099Necs = applyKind("form1099Necs", base.taxInput.form1099Necs, batch.taxInput.form1099Necs);
  skippedSources.form1099Miscs = applyKind("form1099Miscs", base.taxInput.form1099Miscs, batch.taxInput.form1099Miscs);
  const lots = mergeDraftCapitalLots(base, batch, { uploadMap, filesAdded, offset, remap, resolveId: uniqueId });
  if (lots.rows !== undefined) assertPreReconcileCapitalLotLimit(lots.rows);
  const reconciledLots =
    lots.rows !== undefined
      ? reconcileCrossBatchKind({
          kind: "capitalLots",
          existingCount: lots.survivingExistingCount,
          merged: lots.rows,
          sources: lots.sources,
          keptIncoming: lots.keptIncoming,
        })
      : undefined;
  const finalLotRows =
    reconciledLots &&
    (reconciledLots.added > 0 || reconciledLots.supersededExisting.length > 0 || reconciledLots.supersededIncoming.length > 0)
      ? reconciledLots.records
      : lots.rows;
  if (finalLotRows !== undefined) assertCapitalLotLimit(finalLotRows);
  recordsAdded += reconciledLots ? reconciledLots.added : lots.added;
  duplicatesSkipped += lots.skipped;
  skippedSources.capitalLots = [...lots.skippedRecords, ...(reconciledLots?.supersededIncoming ?? [])];
  if (reconciledLots?.supersededExisting.length || lots.survivingExistingCount < (base.taxInput.capitalLots?.length ?? 0))
    hasSupersededScheduleARecord = true;
  scheduleADuplicatesSkipped += lots.skippedRecords.filter(hasLotStateWithholding).length;
  warnings.push(...lots.warnings, ...(reconciledLots?.warnings ?? []));
  if (reconciledLots?.sources ?? lots.sources) records.capitalLots = reconciledLots?.sources ?? lots.sources;
  if (finalLotRows !== undefined) taxInput.capitalLots = finalLotRows;
  skippedSources.form1099Gs = applyKind("form1099Gs", base.taxInput.form1099Gs, batch.taxInput.form1099Gs);
  skippedSources.form1099Ks = applyKind("form1099Ks", base.taxInput.form1099Ks, batch.taxInput.form1099Ks);
  skippedSources.formW2Gs = applyKind("formW2Gs", base.taxInput.formW2Gs, batch.taxInput.formW2Gs);
  applyKind("form1098Es", base.taxInput.form1098Es, batch.taxInput.form1098Es);
  applyKind("form1099Qs", base.taxInput.form1099Qs, batch.taxInput.form1099Qs);
  applyKind("form1099SAs", base.taxInput.form1099SAs, batch.taxInput.form1099SAs);
  applyKind("ssa1099s", base.taxInput.ssa1099s, batch.taxInput.ssa1099s);
  const form1098s = applyKind("form1098s", base.taxInput.form1098s, batch.taxInput.form1098s);
  const scheduleK1s = mergeScheduleK1Records(base.taxInput.scheduleK1s, batch.taxInput.scheduleK1s, {
    existingSources: base.recordSources?.scheduleK1s,
    incomingSources: batch.records?.scheduleK1s,
    remap,
  });
  recordsAdded += scheduleK1s.added;
  duplicatesSkipped += scheduleK1s.skipped;
  warnings.push(...scheduleK1s.warnings);
  if (scheduleK1s.sources) records.scheduleK1s = scheduleK1s.sources;
  const k1Rows =
    scheduleK1s.added > 0 || scheduleK1s.supersededExisting.length > 0
      ? scheduleK1s.records
      : base.taxInput.scheduleK1s !== undefined
        ? [...base.taxInput.scheduleK1s]
        : undefined;
  if (k1Rows !== undefined) taxInput.scheduleK1s = k1Rows;
  if (scheduleK1s.skipped > 0)
    warnings.push({
      filename: "Schedule K-1",
      message: `Skipped ${scheduleK1s.skipped} duplicate Schedule K-1 record(s) already present in the draft. If these are distinct K-1s with identical amounts, verify recipient names or account numbers before filing.`,
    });
  const iso = mergeDraftIso(base.taxInput, batch.taxInput);
  warnings.push(...iso.warnings);
  recordsAdded += iso.added;
  duplicatesSkipped += iso.skipped;
  if (iso.isoBargainElementCents !== (base.taxInput.isoBargainElementCents ?? 0))
    taxInput.isoBargainElementCents = iso.isoBargainElementCents;
  if (iso.isoExercises !== undefined && iso.isoExercises !== base.taxInput.isoExercises) taxInput.isoExercises = iso.isoExercises;
  if (base.taxInput.primaryAge === undefined && batch.taxInput.primaryAge !== undefined) taxInput.primaryAge = batch.taxInput.primaryAge;
  if (base.taxInput.spouseAge === undefined && batch.taxInput.spouseAge !== undefined) taxInput.spouseAge = batch.taxInput.spouseAge;
  const carryforwardUpdates = mergeCarryforwardFields(base.taxInput, batch.taxInput, (warning) => warnings.push(warning));
  Object.assign(taxInput, carryforwardUpdates);
  const warn1098T = (message: string) => warnings.push({ filename: "Form 1098-T", message });
  const form8863Result = mergeForm8863WithStats(base.taxInput.form8863, batch.taxInput.form8863, warn1098T, warn1098T);
  recordsAdded += form8863Result.added;
  duplicatesSkipped += form8863Result.skipped;
  if (form8863Result.form8863) taxInput.form8863 = form8863Result.form8863;
  const sameFilesOnly = Boolean(batch.fileKeys?.length && filesAdded === 0);
  const f1095A = mergeDraftForm1095AsAndForm8962({
    baseForm1095As: base.taxInput.form1095As,
    incomingForm1095As: sameFilesOnly ? undefined : batch.taxInput.form1095As,
    baseForm8962: base.taxInput.form8962,
    incomingForm8962: sameFilesOnly ? undefined : batch.taxInput.form8962,
    distinctFiles: filesAdded > 0,
    existingSources: base.recordSources?.form1095As,
    incomingSources: sameFilesOnly ? undefined : batch.records?.form1095As,
    remap,
  });
  recordsAdded += f1095A.added;
  duplicatesSkipped += f1095A.skipped;
  warnings.push(...f1095A.warnings);
  if (f1095A.sources) records.form1095As = f1095A.sources;
  if (f1095A.form1095As !== undefined) taxInput.form1095As = f1095A.form1095As;
  if (f1095A.form8962) taxInput.form8962 = f1095A.form8962;
  const specialStats = mergeSpecialFormFields(base.taxInput, batch.taxInput, taxInput, warnings, { distinctFile: filesAdded > 0 });
  recordsAdded += specialStats.added;
  duplicatesSkipped += specialStats.skipped;
  const unreadPages = options?.mergeUnreadPages
    ? options.mergeUnreadPages(base.taxInput.unreadPages, batch.taxInput.unreadPages, uploadMap, offset)
    : dedupeByJson([...(base.taxInput.unreadPages ?? []), ...(batch.taxInput.unreadPages ?? [])]);
  if (unreadPages && unreadPages.length > 0) taxInput.unreadPages = unreadPages;
  const existingAudit = new Set(base.audit.map(auditKey));
  const newAudit = (batch.audit ?? [])
    .map((record) => (record.source && remap ? { ...record, source: remap(record.source) } : record))
    .filter((record) => !existingAudit.has(auditKey(record)));
  const audit = newAudit.length > 0 ? [...base.audit, ...newAudit] : base.audit;
  const incomingWarnings = (batch.importWarnings ?? []).map((warning) =>
    warning.sources && remap ? { ...warning, sources: warning.sources.map(remap) } : warning,
  );
  const importWarnings = dedupeByJson([...base.importWarnings, ...incomingWarnings, ...warnings]);
  const allowScheduleAMerge =
    filesAdded > 0 ||
    newAudit.length > 0 ||
    hasSupersededScheduleARecord ||
    lots.stateCarriedCount > 0 ||
    (batch.fileKeys === undefined && batch.audit === undefined);
  const scheduleA = mergeBatchScheduleA({
    base: base.taxInput,
    incoming: batch.taxInput,
    merged: taxInput,
    skippedSources,
    recordsAdded,
    duplicatesSkipped: scheduleADuplicatesSkipped,
    allowMerge: allowScheduleAMerge,
    hasCarriedStateWithholding: lots.stateCarriedCount > 0,
    hasSupersededScheduleARecord,
    duplicateForm1098s: form1098s,
    supersededBaseForm1098s,
    supersededIncomingForm1098s,
    keptIncomingForm1098s,
  });
  if (scheduleA) taxInput.scheduleA = scheduleA;
  const changed =
    recordsAdded > 0 ||
    filesAdded > 0 ||
    newAudit.length > 0 ||
    importWarnings.length !== base.importWarnings.length ||
    JSON.stringify(taxInput) !== JSON.stringify(base.taxInput);
  return {
    taxInput: changed ? taxInput : base.taxInput,
    audit,
    fileKeys,
    uploadMap,
    records,
    importWarnings: changed ? importWarnings : base.importWarnings,
    totalCostUsd: base.totalCostUsd + (batch.totalCostUsd ?? 0),
    carryforwardChanged: Object.keys(carryforwardUpdates).length > 0,
    stats: { recordsAdded, duplicatesSkipped, filesAdded, changed },
  };
}
