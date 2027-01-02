import type { EngineRecords, Form1098Record } from "../ai/index.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { CapitalLot, FilingStatus, Form1099Div, Form1099Int, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { stateWithholdingCentsForScheduleA } from "../tax/index.js";
import type { CopySupersessionWork } from "./copy-supersession.js";
import {
  type DedupeResult,
  dedupeExtractedRecords,
  type RecordAccountIds,
  type RecordDocIds,
  type RecordIdentities,
  type RecordOwners,
  type RecordSummaryFlags,
} from "./dedupe.js";
import {
  mergeForm1098ScheduleA,
  type NativeRecordSinks,
  nativeDuplicateWarnings,
  nativeIdentityKey,
  normalizeNativeRecipient,
  pageRecordKeys,
} from "./ingest-records.js";
import { incompleteEquityWarnings } from "./ingest-warnings.js";
import { summaryStateWithholdingWarnings } from "./multi-account-summary-state.js";
import { adoptNativeAttribution, type RecordTwinGroups } from "./native-attribution.js";
import { dedupeEducationHealth, type NativeEducationHealth } from "./native-pdf/native-education-health.js";
import { collectNativeRecordMeta, nativeRecordIdentity } from "./native-pdf/native-pdf-records.js";
import { dedupeSpecialForms, type NativeSpecialForms } from "./native-pdf/native-special-forms.js";
import {
  attachRecordLifecycles,
  type LifecycleReconcileResult,
  type PageStatementMeta,
  type RecordLifecycles,
  reconcileStatementLifecycle,
  type StatementLifecycle,
} from "./statement-lifecycle.js";
import type { IngestPipelineResult, PdfSource, RecordMergeLineage } from "./types.js";

interface NativeRecordSource {
  documentIndex: number;
  pageIndex: number;
  kind: string;
}

export interface NativeAssemblyMeta {
  identities: RecordIdentities;
  accountIds: RecordAccountIds;
  docIds: RecordDocIds;
  recordOwners: RecordOwners;
  summaryFlags: RecordSummaryFlags;
  lifecycles: RecordLifecycles;
  mergeLineage: RecordMergeLineage;
  nativeRecordSources: Map<object, NativeRecordSource>;
  twinGroups: RecordTwinGroups;
}

export function createNativeAssemblyMeta(): NativeAssemblyMeta {
  return {
    identities: new WeakMap(),
    accountIds: new WeakMap(),
    docIds: new WeakMap(),
    recordOwners: new WeakMap(),
    summaryFlags: new WeakMap(),
    lifecycles: new WeakMap(),
    mergeLineage: new WeakMap(),
    nativeRecordSources: new Map(),
    twinGroups: new Map(),
  };
}

export function registerNativeBatchMeta(
  meta: NativeAssemblyMeta,
  batch: EngineRecords,
  options: {
    documentIndex: number;
    pageIndex: number;
    docId?: string;
    pageIdentity: string;
    scheduleCOwner?: "primary" | "spouse";
    trackNativeSource?: boolean;
    source?: PdfSource;
    statementMeta?: PageStatementMeta;
    prevPageLifecycle?: StatementLifecycle;
    occurrences?: Map<string, number>;
    isPdf?: boolean;
    isNative?: boolean;
  },
): StatementLifecycle {
  const {
    documentIndex,
    pageIndex,
    pageIdentity,
    scheduleCOwner = "primary",
    trackNativeSource = true,
    source,
    statementMeta,
    prevPageLifecycle = "normal",
    isPdf = true,
    isNative = true,
  } = options;
  const docId = options.docId ?? `doc:${documentIndex}`;
  const isCrypto = batch.kind === "crypto";
  const isLot = batch.kind === "1099_b" || isCrypto;
  if (trackNativeSource && !isLot) {
    for (const record of batch.records) {
      meta.nativeRecordSources.set(record, { documentIndex, pageIndex, kind: batch.kind });
    }
  }
  for (const record of batch.records) {
    meta.docIds.set(record, docId);
    collectNativeRecordMeta(record, meta.recordOwners, meta.summaryFlags);
  }
  const item = { documentIndex, pageIndex, ...(source ? { source } : {}) };
  const nextLifecycle = attachRecordLifecycles(batch.records, meta.lifecycles, statementMeta, prevPageLifecycle, item);
  const occurrences = options.occurrences ?? new Map<string, number>();
  const keyedRecords = isCrypto && !isPdf ? [] : pageRecordKeys(batch, scheduleCOwner);
  const twinKeyedRecords = isNative && !isLot ? pageRecordKeys(batch, scheduleCOwner, true) : [];
  for (let index = 0; index < keyedRecords.length; index++) {
    const entry = keyedRecords[index];
    if (!entry) continue;
    const { record, key: valueKey } = entry;
    const key = nativeIdentityKey(record, valueKey, pageIdentity, meta.accountIds, meta.lifecycles, item, batch.kind, statementMeta);
    const occurrence = isNative && !isLot ? 0 : (occurrences.get(key) ?? 0);
    occurrences.set(key, occurrence + 1);
    meta.identities.set(record, JSON.stringify([key, occurrence]));
    const native = nativeRecordIdentity(record);
    if (native?.ownerFallback) {
      const lifecycle = meta.lifecycles.get(record);
      if (lifecycle) meta.lifecycles.set(record, { ...lifecycle, ownerFallback: true });
    }
    if (native && isNative && !isLot) {
      const twinValueKey = twinKeyedRecords[index]?.key ?? valueKey;
      const twinKey = JSON.stringify([batch.kind, pageIdentity, native.accountLast4 ?? null, Boolean(native.corrected), twinValueKey]);
      const twins = meta.twinGroups.get(twinKey);
      if (twins) twins.push(record);
      else meta.twinGroups.set(twinKey, [record]);
    }
  }
  return nextLifecycle;
}

export function registerEducationHealthMeta(
  meta: NativeAssemblyMeta,
  records: NativeEducationHealth,
  location?: { documentIndex: number; pageIndex: number; source?: PdfSource },
): void {
  for (const record of records.form1095As) {
    if (meta.lifecycles.has(record)) continue;
    meta.lifecycles.set(record, {
      lifecycle: record.corrected ? "corrected" : "normal",
      account: record.policyNumber?.trim() || record.accountLast4?.trim() || null,
      recipient: normalizeNativeRecipient(record.recipientName),
      ...(record.ownerHint ? { ownerHint: record.ownerHint } : {}),
      documentIndex: location?.documentIndex ?? record.documentIndex ?? 0,
      pageIndex: location?.pageIndex ?? record.pageIndex ?? 0,
      ...(location?.source ? { source: location.source } : {}),
    });
  }
  for (const record of records.form1098Ts) {
    if (meta.lifecycles.has(record)) continue;
    meta.lifecycles.set(record, {
      lifecycle: record.corrected ? "corrected" : "normal",
      account: record.accountLast4?.trim() || null,
      recipient: normalizeNativeRecipient(record.studentName),
      documentIndex: location?.documentIndex ?? record.documentIndex ?? 0,
      pageIndex: location?.pageIndex ?? record.pageIndex ?? 0,
      ...(location?.source ? { source: location.source } : {}),
    });
  }
}

export function registerSpecialFormsMeta(
  meta: NativeAssemblyMeta,
  records: NativeSpecialForms,
  location?: { documentIndex: number; pageIndex: number; source?: PdfSource },
): void {
  for (const record of [...records.form1099Ltcs, ...records.form1099Cs, ...(records.scheduleK1s ?? [])]) {
    if (meta.lifecycles.has(record)) continue;
    meta.lifecycles.set(record, {
      lifecycle: record.corrected ? "corrected" : "normal",
      account: ("ein" in record && record.ein?.slice(-4)) || record.accountLast4?.trim() || null,
      recipient: normalizeNativeRecipient(record.recipientName),
      documentIndex: location?.documentIndex ?? record.documentIndex ?? 0,
      pageIndex: location?.pageIndex ?? record.pageIndex ?? 0,
      ...(location?.source ? { source: location.source } : {}),
    });
  }
}

export interface PostExtractionAssemblyResult {
  deduped: DedupeResult;
  reconciled: LifecycleReconcileResult;
  educationHealthDuplicatesDropped: number;
  specialFormsDuplicatesDropped: number;
  duplicateWarnings: IngestPipelineResult["importWarnings"];
  lifecycleWarnings: IngestPipelineResult["importWarnings"];
  incompleteEquityWarnings: IngestPipelineResult["importWarnings"];
  isoBargainElementCents: number;
}

export function assemblePostExtractionRecords(input: {
  sinks: NativeRecordSinks;
  capitalLots: readonly CapitalLot[];
  educationHealth?: readonly NativeEducationHealth[];
  specialForms?: readonly NativeSpecialForms[];
  scheduleCOwner?: "primary" | "spouse";
  meta: NativeAssemblyMeta;
  work?: CopySupersessionWork;
}): PostExtractionAssemblyResult {
  const { sinks, capitalLots, educationHealth = [], specialForms = [], scheduleCOwner = "primary", meta, work } = input;
  adoptNativeAttribution(meta.twinGroups, meta.identities, meta.lifecycles, sinks, meta.recordOwners);
  const deduped = dedupeExtractedRecords(
    { ...sinks, scheduleCOwner },
    meta.identities,
    meta.accountIds,
    meta.nativeRecordSources,
    meta.docIds,
    meta.recordOwners,
    meta.summaryFlags,
    meta.lifecycles,
    meta.mergeLineage,
    work,
  );
  const dedupedEdu = dedupeEducationHealth(educationHealth);
  registerEducationHealthMeta(meta, dedupedEdu);
  const dedupedSpecial = dedupeSpecialForms(specialForms);
  registerSpecialFormsMeta(meta, dedupedSpecial);
  const reconciledSummaries = new Set<object>();
  for (const event of deduped.summaryStateWithholdingEvents) {
    if (event.kind !== "residual") continue;
    reconciledSummaries.add(event.summaryRecord);
    const sourceLifecycle = meta.lifecycles.get(event.summaryRecord);
    if (!sourceLifecycle) continue;
    for (const residual of event.residualRecords) {
      if (!meta.lifecycles.has(residual)) meta.lifecycles.set(residual, sourceLifecycle);
    }
  }
  const filteredNativeSources =
    reconciledSummaries.size > 0
      ? new Map([...meta.nativeRecordSources].filter(([record]) => !reconciledSummaries.has(record)))
      : meta.nativeRecordSources;
  const duplicateWarnings = [
    ...nativeDuplicateWarnings(filteredNativeSources, deduped, meta.mergeLineage),
    ...summaryStateWithholdingWarnings(deduped.summaryStateWithholdingEvents, meta.nativeRecordSources),
    ...deduped.ambiguityWarnings.map(({ filename, message }) => ({ filename: filename.replace(/^doc:(?=\d+$)/, "Document "), message })),
    ...dedupedEdu.warnings,
    ...dedupedSpecial.warnings,
  ];
  const reconciled = reconcileStatementLifecycle(
    {
      ...deduped,
      capitalLots: [...capitalLots],
      form1095As: dedupedEdu.form1095As,
      form1098Ts: dedupedEdu.form1098Ts,
      form1099Ltcs: dedupedSpecial.form1099Ltcs,
      form1099Cs: dedupedSpecial.form1099Cs,
      scheduleK1s: dedupedSpecial.scheduleK1s ?? [],
    },
    meta.lifecycles,
  );
  const equityWarnings = incompleteEquityWarnings(reconciled.form3921s, reconciled.form3922s);
  const isoBargainElementCents = sumSafeCents(reconciled.form3921s.map((record) => record.bargainElementCents));
  return {
    deduped,
    reconciled,
    educationHealthDuplicatesDropped: dedupedEdu.duplicatesDropped,
    specialFormsDuplicatesDropped: dedupedSpecial.duplicatesDropped,
    duplicateWarnings,
    lifecycleWarnings: reconciled.warnings,
    incompleteEquityWarnings: equityWarnings,
    isoBargainElementCents,
  };
}

export function assembleScheduleAWithSeeding(input: {
  baseScheduleA: TaxReturnInputDraft["scheduleA"];
  form1098s: readonly Form1098Record[];
  sources: {
    w2s: LifecycleReconcileResult["w2s"];
    form1099Rs: LifecycleReconcileResult["form1099Rs"];
    form1099Necs: LifecycleReconcileResult["form1099Necs"];
    form1099Miscs: LifecycleReconcileResult["form1099Miscs"];
    form1099Ints: readonly Form1099Int[];
    form1099Divs: readonly Form1099Div[];
    form1099Gs: LifecycleReconcileResult["form1099Gs"];
    form1099Ks: LifecycleReconcileResult["form1099Ks"];
    formW2Gs: LifecycleReconcileResult["formW2Gs"];
    capitalLots: readonly CapitalLot[];
  };
  filingStatus: FilingStatus;
  scheduleCOwner?: "primary" | "spouse";
}): { scheduleA: TaxReturnInputDraft["scheduleA"]; stateTaxWithheldCents: number } {
  const stateTaxWithheldCents = stateWithholdingCentsForScheduleA(input.sources, input.filingStatus, input.scheduleCOwner ?? "primary");
  const scheduleA = mergeForm1098ScheduleA(input.baseScheduleA, input.form1098s, stateTaxWithheldCents);
  return { scheduleA, stateTaxWithheldCents };
}
