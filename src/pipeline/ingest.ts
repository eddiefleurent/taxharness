import type { CallTelemetry } from "../ai/index.js";
import { type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear, type UnreadPage } from "../tax/core/schemas.js";
import { applyPriorReturnSummaryToInput } from "../tax/index.js";
import { reconcileIngestRecords } from "./broker-pdf-lifecycle.js";
import { assertCapitalLotLimit } from "./capital-lot-limit.js";
import { form3921DedupKey } from "./dedupe.js";
import { toPersistedForm1095As } from "./dedupe-form1095a.js";
import { attachPersistedLifecycleMeta } from "./draft-lifecycle-merge.js";
import { crossFormatDuplicateWarnings, type PdfSalePage, pdfSaleOverlapWarnings } from "./duplicates.js";
import { prepareCrossFormatIncomes, type StructuredSource } from "./import-reconcile.js";
import {
  ambiguousVerifiedWarnings,
  buildRecordSources,
  createNativeRecordSinks,
  equityImportWarnings,
  pushNativeRecords,
  resolveRecordSource,
} from "./ingest-records.js";
import {
  flushUnsupportedFormWarnings,
  nativeDuplicateLotWarning,
  recordUnsupportedForms,
  skippedSummaryWarnings,
  type UnsupportedFormEntry,
} from "./ingest-warnings.js";
import { buildFileIntakeTelemetry, createStructuredIngestSink } from "./intake-telemetry.js";
import { assembleEducationHealth, type NativeEducationHealth } from "./native-pdf/native-education-health.js";
import { assembleSpecialForms, type NativeSpecialForms } from "./native-pdf/native-special-forms.js";
import {
  assemblePostExtractionRecords,
  assembleScheduleAWithSeeding,
  createNativeAssemblyMeta,
  registerEducationHealthMeta,
  registerNativeBatchMeta,
  registerSpecialFormsMeta,
} from "./post-extract-assembly.js";
import type { StatementLifecycle } from "./statement-lifecycle.js";
import { prepareAndRunPages } from "./stream-stage.js";
import type {
  DisagreementLogEntry,
  IngestDocument,
  IngestPipelineDeps,
  IngestPipelineResult,
  PageAuditRecord,
  PdfSource,
} from "./types.js";

export {
  LOCAL_INGEST_CONCURRENCY,
  lptOrderIndices,
  MAX_INGEST_CONCURRENCY,
  normalizeConcurrency,
  resolveIngestConcurrency,
} from "./concurrency.js";
export {
  type DedupeResult,
  dedupeExtractedRecords,
  form1098DedupKey,
  form1099DivDedupKey,
  form1099IntDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099RDedupKey,
  form3921DedupKey,
  form3922DedupKey,
  type RecordAccountIds,
  type RecordDocIds,
  type RecordIdentities,
  type RecordOwners,
  type RecordSummaryFlags,
  w2DedupKey,
} from "./dedupe.js";
export { hasOwnerRoster, ownerForRecipient, w2OwnershipUncertain } from "./owner.js";
export { pageIdentity, pageIdentityText } from "./page-identity.js";
export {
  type DisagreementLogEntry,
  type FileIntakeSourceKind,
  type FileIntakeTelemetry,
  type IngestDocument,
  IngestPageLimitError,
  type IngestPipelineDeps,
  type IngestPipelineResult,
  IngestRowLimitError,
  MissingOpenRouterKeyError,
  type OwnerAttribution,
  type PageAuditRecord,
  type PageStageResult,
  type PdfSource,
  type RecordSources,
  type W2OwnerHints,
} from "./types.js";
export async function ingestDocuments(
  documents: IngestDocument[],
  caseId: string,
  taxYear: TaxYear,
  deps: IngestPipelineDeps,
): Promise<IngestPipelineResult> {
  const sinks = createNativeRecordSinks();
  const extractedLots: CapitalLot[] = [];
  const retainedPdfSalePages = new Map<CapitalLot, PdfSalePage>();
  const audit: PageAuditRecord[] = [];
  const sources = new WeakMap<object, PdfSource>();
  const meta = createNativeAssemblyMeta();
  const { identities, accountIds, lifecycles } = meta;
  const structuredSources = new WeakMap<object, StructuredSource>();
  let totalCostUsd = 0;
  const runTelemetry: CallTelemetry[] = [];
  const disagreementLog: DisagreementLogEntry[] = [];
  const importWarnings: IngestPipelineResult["importWarnings"] = [];
  const structured = createStructuredIngestSink({
    taxYear,
    importWarnings,
    sources: structuredSources,
    pdfSources: sources,
    lifecycles,
    accountIds,
  });
  let pagesNeedingReview = 0;
  const unreadPages: UnreadPage[] = [];
  const duplicatesByFilename = new Map<string, number>();
  const { work, results, pdfFilenames, priorReturnSummary, priorReturnWarnings, priorReturnAudit } = await prepareAndRunPages({
    documents,
    caseId,
    taxYear,
    deps,
    structured,
  });
  audit.push(...priorReturnAudit);
  importWarnings.push(...priorReturnWarnings);
  const scheduleCOwner = deps.scheduleCOwner ?? structured.carryforwardTaxInput.scheduleCOwner ?? "primary";
  let currentDocumentIndex = -1;
  let prevPageLifecycle: StatementLifecycle = "normal";
  const unsupportedForms = new Map<string, UnsupportedFormEntry>();
  const documentLotOccurrences = new Map<string, number>();
  const seenLotIdentities = new Set<string>();
  let duplicateLotsDropped = 0;
  const educationHealthPages: NativeEducationHealth[] = [];
  const specialFormsPages: NativeSpecialForms[] = [];
  for (const [index, item] of work.entries()) {
    const result = results[index];
    if (!result) continue;
    if (item.documentIndex !== currentDocumentIndex) {
      if (currentDocumentIndex !== -1) importWarnings.push(...flushUnsupportedFormWarnings(unsupportedForms, currentDocumentIndex));
      currentDocumentIndex = item.documentIndex;
      prevPageLifecycle = "normal";
      documentLotOccurrences.clear();
    }
    recordUnsupportedForms(unsupportedForms, result.unsupportedForms, item.pageIndex + 1);
    importWarnings.push(...result.importWarnings);
    audit.push(item.source ? { ...result.audit, source: item.source } : result.audit);
    runTelemetry.push(...result.telemetry);
    disagreementLog.push(...result.disagreements);
    pagesNeedingReview += result.pagesNeedingReview;
    if (result.extractionFailure)
      unreadPages.push({ document: item.documentIndex, page: item.pageIndex + 1, reason: result.extractionFailure });
    totalCostUsd += result.costUsd;
    const pageLoc = { documentIndex: item.documentIndex, pageIndex: item.pageIndex, ...(item.source ? { source: item.source } : {}) };
    if (result.educationHealth) {
      registerEducationHealthMeta(meta, result.educationHealth, pageLoc);
      educationHealthPages.push(result.educationHealth);
    }
    if (result.specialForms) {
      registerSpecialFormsMeta(meta, result.specialForms, pageLoc);
      specialFormsPages.push(result.specialForms);
    }
    for (const records of result.nativeRecords ?? (result.records ? [result.records] : [])) {
      const isCrypto = records.kind === "crypto";
      const isLot = records.kind === "1099_b" || isCrypto;
      if (item.source) {
        const recordSource = isLot ? { ...item.source, format: "ai-pdf" as const } : item.source;
        for (const record of records.records) sources.set(record, recordSource);
      }
      const occurrences = isLot ? documentLotOccurrences : new Map<string, number>();
      const recordPageIdentity = result.nativeRecords && !isLot ? "native-pdf" : result.pageIdentity;
      prevPageLifecycle = registerNativeBatchMeta(meta, records, {
        documentIndex: item.documentIndex,
        pageIndex: item.pageIndex,
        pageIdentity: recordPageIdentity,
        scheduleCOwner,
        trackNativeSource: Boolean(result.nativeRecords),
        source: item.source,
        statementMeta: result.statementMeta,
        prevPageLifecycle,
        occurrences,
        isPdf: item.isPdf,
        isNative: Boolean(result.nativeRecords),
      });
      if (records.kind === "1099_int" || records.kind === "1099_div") {
        const [only] = records.records;
        const statementMeta = result.statementMeta;
        if (only && records.records.length === 1 && statementMeta?.uniqueAccount && statementMeta.lifecycle !== "superseded_original")
          accountIds.set(only, statementMeta.uniqueAccount);
        pushNativeRecords(records, sinks);
      } else if (isLot) {
        const pdfPage = item.isPdf
          ? { documentIndex: item.documentIndex, pageIndex: item.pageIndex, source: item.source, identity: result.pageIdentity }
          : undefined;
        let batchDuplicateLots = 0;
        for (const lot of records.records) {
          if (!lot.accountId && result.verifiedAccount) accountIds.set(lot, result.verifiedAccount);
          const identity = identities.get(lot);
          if (identity !== undefined) {
            if (seenLotIdentities.has(identity)) {
              duplicateLotsDropped++;
              batchDuplicateLots++;
              continue;
            }
            seenLotIdentities.add(identity);
          }
          extractedLots.push(lot);
          if (pdfPage) retainedPdfSalePages.set(lot, pdfPage);
        }
        if (result.nativeRecords && batchDuplicateLots > 0) {
          duplicatesByFilename.set(item.filename, (duplicatesByFilename.get(item.filename) ?? 0) + batchDuplicateLots);
          importWarnings.push(
            nativeDuplicateLotWarning(item.documentIndex, item.pageIndex, isCrypto ? "crypto" : "1099_b", batchDuplicateLots),
          );
        }
      } else {
        pushNativeRecords(records, sinks);
      }
    }
    if (result.extractedPage) deps.onExtractedPage?.(result.extractedPage);
  }
  if (currentDocumentIndex !== -1) importWarnings.push(...flushUnsupportedFormWarnings(unsupportedForms, currentDocumentIndex));

  const assembled = assemblePostExtractionRecords({
    sinks,
    capitalLots: extractedLots,
    educationHealth: educationHealthPages,
    specialForms: specialFormsPages,
    scheduleCOwner,
    meta,
  });
  const { deduped } = assembled;
  importWarnings.push(...assembled.duplicateWarnings);
  const {
    reconciled,
    tabularInts,
    tabularDivs,
    tabularLots,
    duplicateIncomeDropped,
    verifiedLotsDropped,
    ambiguousVerifiedLots,
    crossFormatWarnings,
  } = await reconcileIngestRecords({ deduped, extractedLots, reconciled: assembled.reconciled, structured, lifecycles });
  importWarnings.push(...crossFormatWarnings);
  const keptLotSet = new Set(reconciled.capitalLots);
  for (const lot of retainedPdfSalePages.keys()) if (!keptLotSet.has(lot)) retainedPdfSalePages.delete(lot);
  importWarnings.push(...reconciled.warnings, ...ambiguousVerifiedWarnings(ambiguousVerifiedLots));
  const { structuredInts: structuredIntsForMatch, structuredDivs: structuredDivsForMatch } = prepareCrossFormatIncomes({
    tabularInts,
    tabularDivs,
    aiPdfIntCount: reconciled.form1099Ints.length,
    aiPdfDivCount: reconciled.form1099Divs.length,
    structuredSources,
  });
  importWarnings.push(
    ...pdfSaleOverlapWarnings(retainedPdfSalePages),
    ...crossFormatDuplicateWarnings({
      pdfInts: reconciled.form1099Ints,
      pdfDivs: reconciled.form1099Divs,
      pdfLots: reconciled.capitalLots,
      structuredInts: structuredIntsForMatch,
      structuredDivs: structuredDivsForMatch,
      structuredLots: tabularLots,
      brokerIdentities: structured.brokerIdentities,
      structuredFormat: (record) => structuredSources.get(record)?.format,
      pdfLabel: (record) => {
        const source = resolveRecordSource(sources, record, meta.mergeLineage);
        return source
          ? (pdfFilenames.get(source.uploadIndex) ?? `upload ${source.uploadIndex + 1}`)
          : (structuredSources.get(record)?.filename ?? "a PDF import");
      },
      structuredLabel: (record) => structuredSources.get(record)?.filename ?? "a structured import",
    }),
  );

  importWarnings.push(
    ...assembled.incompleteEquityWarnings,
    ...skippedSummaryWarnings(audit, {
      interestOrDividendForms: reconciled.form1099Ints.length + reconciled.form1099Divs.length + tabularInts.length + tabularDivs.length,
      digitalAssetLots: tabularLots.concat(reconciled.capitalLots).filter((lot) => lot.source === "crypto").length,
    }),
  );
  const filingStatus = deps.filingStatus ?? "mfj";
  importWarnings.push(...equityImportWarnings(reconciled.form3922s, reconciled.form1098s, filingStatus));
  const withMeta = <T extends object>(rows: readonly T[]) => attachPersistedLifecycleMeta(rows, lifecycles, accountIds);
  const isoBargainElementCents = assembled.isoBargainElementCents;
  const isoExercises = withMeta([...reconciled.form3921s].sort((a, b) => form3921DedupKey(a).localeCompare(form3921DedupKey(b))));
  const carryforwardFields = structured.carryforwardTaxInput;
  const allInts = reconciled.form1099Ints.concat(tabularInts);
  const allDivs = reconciled.form1099Divs.concat(tabularDivs);
  const allLots = tabularLots.concat(reconciled.capitalLots);
  const scheduleA =
    carryforwardFields.itemizedDeductionsCents && !carryforwardFields.scheduleA
      ? undefined
      : assembleScheduleAWithSeeding({
          baseScheduleA: carryforwardFields.scheduleA,
          form1098s: reconciled.form1098s,
          sources: { ...reconciled, form1099Ints: allInts, form1099Divs: allDivs, capitalLots: allLots },
          filingStatus,
          scheduleCOwner,
        }).scheduleA;
  const educationHealth = assembleEducationHealth(
    [{ form1098Ts: reconciled.form1098Ts, form1095As: reconciled.form1095As }],
    filingStatus,
    deps.state,
  );
  const {
    warnings: specialWarnings,
    duplicatesDropped: specialDropped,
    scheduleK1Origins,
    ...specialFields
  } = assembleSpecialForms([reconciled]);
  specialFields.scheduleK1s?.forEach((k1, i) => {
    const src = lifecycles.get(scheduleK1Origins?.[i] ?? k1)?.source;
    if (src) sources.set(k1, src);
  });
  importWarnings.push(...educationHealth.warnings, ...specialWarnings);
  const persistedForm1095As = toPersistedForm1095As(reconciled.form1095As, lifecycles);
  persistedForm1095As.forEach((f, i) => {
    const src = lifecycles.get(reconciled.form1095As[i] ?? f)?.source;
    if (src) sources.set(f, src);
  });
  const assembledInput: TaxReturnInputDraft = {
    taxYear,
    filingStatus: deps.filingStatus ?? "mfj",
    roundingMode: "cents",
    state: deps.state ?? "none",
    ...carryforwardFields,
    w2s: withMeta(reconciled.w2s),
    form1099Ints: withMeta(allInts),
    form1099Divs: withMeta(allDivs),
    form1099Rs: withMeta(reconciled.form1099Rs),
    form1099Necs: withMeta(reconciled.form1099Necs),
    form1099Miscs: withMeta(reconciled.form1099Miscs),
    form1099Gs: withMeta(reconciled.form1099Gs),
    form1099Ks: withMeta(reconciled.form1099Ks),
    formW2Gs: withMeta(reconciled.formW2Gs),
    form1098Es: withMeta(reconciled.form1098Es),
    ...(reconciled.form1098s.length > 0 ? { form1098s: withMeta(reconciled.form1098s) } : {}),
    ...(persistedForm1095As.length > 0 ? { form1095As: persistedForm1095As } : {}),
    form1099Qs: withMeta(reconciled.form1099Qs),
    form1099SAs: withMeta(reconciled.form1099SAs),
    ssa1099s: withMeta(reconciled.ssa1099s),
    capitalLots: withMeta(allLots),
    ...(educationHealth.form8863 ? { form8863: educationHealth.form8863 } : {}),
    ...(educationHealth.form8962 ? { form8962: educationHealth.form8962 } : {}),
    ...specialFields,
    ...(scheduleA ? { scheduleA } : {}),
    ...(isoBargainElementCents > 0 ? { isoBargainElementCents } : {}),
    ...(isoExercises.length > 0 ? { isoExercises } : {}),
    ...(unreadPages.length > 0 ? { unreadPages } : {}),
  };
  const taxInputWithPrior =
    priorReturnSummary && priorReturnSummary.priorTaxYear === taxYear - 1
      ? { ...applyPriorReturnSummaryToInput(assembledInput, priorReturnSummary), ...carryforwardFields }
      : assembledInput;
  const sourceGroups = {
    ...reconciled,
    form1099Ints: allInts,
    form1099Divs: allDivs,
    capitalLots: allLots,
    form1095As: persistedForm1095As,
    scheduleK1s: specialFields.scheduleK1s,
  };
  assertCapitalLotLimit(allLots);
  return {
    taxInput: TaxReturnInputSchema.parse(taxInputWithPrior),
    audit,
    recordSources: buildRecordSources(sources, sourceGroups, meta.mergeLineage),
    ...(isoExercises.length > 0 ? { isoExercises } : {}),
    ...(reconciled.form3922s.length > 0 ? { esppTransfers: reconciled.form3922s } : {}),
    ...(reconciled.form1098s.length > 0 ? { form1098s: reconciled.form1098s } : {}),
    ...(structured.carryforwards.length > 0 ? { carryforward: structured.carryforwards[0] } : {}),
    ...(priorReturnSummary ? { priorReturnSummary } : {}),
    totalCostUsd,
    duplicatesDropped:
      deduped.duplicatesDropped +
      assembled.educationHealthDuplicatesDropped +
      assembled.specialFormsDuplicatesDropped +
      educationHealth.duplicatesDropped +
      specialDropped +
      structured.duplicatesDropped +
      duplicateLotsDropped +
      duplicateIncomeDropped +
      verifiedLotsDropped,
    telemetry: runTelemetry,
    disagreements: disagreementLog,
    pagesNeedingReview,
    importWarnings,
    fileIntake: buildFileIntakeTelemetry({
      audit,
      structuredStats: structured.fileStats,
      filenames: documents.map((doc) => doc.filename),
      duplicatesByFilename,
    }),
  };
}
