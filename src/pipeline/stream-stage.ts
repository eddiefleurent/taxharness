import { GatewayRedirectError, nativeReturnBudget } from "../ai/index.js";
import type { TaxYear } from "../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../tax/index.js";
import { createBoundedStreamingPool, normalizeConcurrency } from "./concurrency.js";
import { repairDocumentPages } from "./document-repair.js";
import type { PageWorkItem } from "./native-pdf/native-pdf-pages.js";
import { reconcileNativePdfDocuments } from "./native-pdf/native-pdf-records.js";
import { runNativePdfStage } from "./native-pdf/native-pdf-stage.js";
import { type PreparedDocument, stageDocuments } from "./prepare.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "./prior-return.js";
import type { StructuredImportSink } from "./structured-import.js";
import type { DetailRepair, IngestDocument, IngestPipelineDeps, PageAuditRecord, PageStageResult } from "./types.js";

export type { PageWorkItem } from "./native-pdf/native-pdf-pages.js";

const DEFAULT_MAX_OPEN_PDF_DOCUMENTS = 2;

function normalizeOpenPdfWindow(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_OPEN_PDF_DOCUMENTS;
  return Math.max(1, Math.trunc(value));
}

function comparePageOrder(a: PageWorkItem, b: PageWorkItem): number {
  return a.documentIndex - b.documentIndex || a.pageIndex - b.pageIndex;
}

function compareLptOrder(a: PageWorkItem, b: PageWorkItem): number {
  return b.page.length - a.page.length || comparePageOrder(a, b);
}

function buildDocWorkItems({ doc, documentIndex, pages, physicalPageNumbers, nativePdf }: PreparedDocument): PageWorkItem[] {
  const isPdf = doc.mimeType === "application/pdf";
  return pages.map((page, pageIndex) => ({
    filename: doc.filename,
    documentIndex,
    pageIndex,
    page,
    isPdf,
    nativePdf,
    source:
      isPdf && doc.uploadIndex !== undefined ? { uploadIndex: doc.uploadIndex, physicalPage: physicalPageNumbers?.[pageIndex] } : undefined,
  }));
}

function priorReturnAuditRecord(doc: IngestDocument): PageAuditRecord {
  const isPdf = doc.mimeType === "application/pdf";
  return {
    ...(isPdf && doc.uploadIndex !== undefined ? { source: { uploadIndex: doc.uploadIndex, physicalPage: 1 } } : {}),
    filename: doc.filename,
    pageIndex: 0,
    triage: { formType: "noise", formTypeConfidence: 1, route: "skip", model: "deterministic", costUsd: 0 },
    skippedAsNoise: true,
    outcome: "nothing_to_import",
    skipReason: "prior_year_1040",
    modelUsed: null,
    escalated: false,
    recordsExtracted: 0,
    totalCostUsd: 0,
    telemetry: [],
  };
}

export async function prepareAndRunPages(input: {
  documents: IngestDocument[];
  caseId: string;
  taxYear: TaxYear;
  deps: IngestPipelineDeps;
  structured: StructuredImportSink;
}): Promise<{
  work: PageWorkItem[];
  results: PageStageResult[];
  pdfFilenames: Map<number, string>;
  priorReturnSummary?: PriorYearReturnSummary;
  priorReturnWarnings: Array<{ filename: string; message: string }>;
  priorReturnAudit: PageAuditRecord[];
}> {
  const { deps } = input;
  const concurrency = normalizeConcurrency(deps.concurrency);
  const maxOpenPdfs = normalizeOpenPdfWindow(deps.maxOpenPdfDocuments);
  const poolAbort = new AbortController();
  let stopped = false;
  let wakeSlot: (() => void) | undefined;
  const notifySlot = (): void => {
    const wake = wakeSlot;
    wakeSlot = undefined;
    wake?.();
  };
  const onParentAbort = () => {
    stopped = true;
    poolAbort.abort(deps.signal?.reason);
    notifySlot();
  };
  if (deps.signal) {
    if (deps.signal.aborted) {
      stopped = true;
      poolAbort.abort(deps.signal.reason);
    } else {
      deps.signal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const fence = { failed: false };
  const pageDeps: IngestPipelineDeps = {
    ...deps,
    signal: poolAbort.signal,
    decisionsConfig: { ...deps.decisionsConfig, redirectFence: fence, signal: poolAbort.signal },
    extractorConfig: { ...deps.extractorConfig, redirectFence: fence, signal: poolAbort.signal },
  };
  const completedPageSpans = new Map<PageWorkItem, PageStageResult["pageSpan"]>();
  let pageSpansEmitted = false;
  const emitPageSpans = (orderedItems?: readonly PageWorkItem[]): void => {
    if (!deps.trace || pageSpansEmitted) return;
    pageSpansEmitted = true;
    const items = orderedItems ?? [...completedPageSpans.keys()].sort(comparePageOrder);
    for (const item of items) {
      const pageSpan = completedPageSpans.get(item);
      if (!pageSpan) continue;
      try {
        deps.trace({ name: "page", ...pageSpan });
      } catch (error) {
        void error;
      }
    }
  };
  let totalPagesKnown = 0;
  let pagesCompleted = 0;
  let readingStarted = false;
  const reportPageProgress = () => deps.onProgress?.({ stage: "reading", completed: pagesCompleted, total: totalPagesKnown });
  const workItemsByDoc = new Map<number, PageWorkItem[]>();
  const preparedByDoc = new Map<number, PreparedDocument>();
  const remainingPagesByDoc = new Map<number, number>();
  const resultMap = new Map<PageWorkItem, PageStageResult>();
  const finalizations: Promise<void>[] = [];
  const finalizationErrors: Array<{ documentIndex: number; error: unknown }> = [];
  let activePdfDocs = 0;

  const releaseDocumentPdf = (documentIndex: number): void => {
    const items = workItemsByDoc.get(documentIndex);
    const preparedDoc = preparedByDoc.get(documentIndex);
    const handle = preparedDoc?.nativePdf ?? items?.[0]?.nativePdf;
    if (preparedDoc) delete preparedDoc.nativePdf;
    if (items) {
      for (const item of items) delete item.nativePdf;
    }
    try {
      handle?.close?.();
    } catch {
      void 0;
    }
  };

  const budget = nativeReturnBudget(deps.maxReturnCostUsd);
  const pending = new Map<PageWorkItem, DetailRepair>();
  const supplemental = new Map<PageWorkItem, DetailRepair>();

  const finalizeDocument = (documentIndex: number): void => {
    const items = workItemsByDoc.get(documentIndex) ?? [];
    const task = (async () => {
      try {
        await repairDocumentPages({
          items,
          resultMap,
          supplemental,
          pending,
          deps,
          pageDeps,
          budget,
          taxYear: input.taxYear,
          onPageSpan: (item, span) => completedPageSpans.set(item, span),
        });
      } catch (error) {
        finalizationErrors.push({ documentIndex, error });
        stopped = true;
        poolAbort.abort();
      } finally {
        releaseDocumentPdf(documentIndex);
        activePdfDocs = Math.max(0, activePdfDocs - 1);
        notifySlot();
      }
    })();
    finalizations.push(task);
  };

  const pool = createBoundedStreamingPool<PageWorkItem, PageStageResult>({
    concurrency,
    ...(concurrency > 1 ? { scheduleCompare: compareLptOrder } : {}),
    errorCompare: comparePageOrder,
    worker: async (item) => {
      try {
        poolAbort.signal.throwIfAborted();
        if (!item.nativePdf)
          throw new Error(`Native PDF document required for page ${item.pageIndex + 1} of document ${item.documentIndex}`);
        const result = await runNativePdfStage(
          {
            budget,
            defer: (repair) => pending.set(item, repair),
            deferSupplemental: (repair) => supplemental.set(item, repair),
            filename: item.filename,
            documentIndex: item.documentIndex,
            uploadIndex: item.source?.uploadIndex,
            pageIndex: item.pageIndex,
            taxYear: input.taxYear,
            deps: pageDeps,
          },
          item.nativePdf,
        );
        resultMap.set(item, result);
        completedPageSpans.set(item, result.pageSpan);
        pagesCompleted++;
        reportPageProgress();
        const remaining = (remainingPagesByDoc.get(item.documentIndex) ?? 1) - 1;
        remainingPagesByDoc.set(item.documentIndex, remaining);
        if (remaining === 0) finalizeDocument(item.documentIndex);
        return result;
      } catch (error) {
        stopped = true;
        notifySlot();
        throw error;
      }
    },
  });

  try {
    const staged = await stageDocuments(input.documents, deps, input.structured);
    const prepared: PreparedDocument[] = [];
    for (const entry of staged) {
      if (entry.kind === "prior") {
        prepared.push(entry.prepared);
        preparedByDoc.set(entry.prepared.documentIndex, entry.prepared);
        workItemsByDoc.set(entry.prepared.documentIndex, []);
        continue;
      }
      while (!stopped && activePdfDocs >= maxOpenPdfs) {
        await new Promise<void>((resolve) => {
          wakeSlot = resolve;
        });
      }
      if (stopped) break;
      let preparedDoc: PreparedDocument;
      try {
        preparedDoc = await entry.open();
      } catch (error) {
        stopped = true;
        poolAbort.abort();
        await pool.drain();
        await Promise.allSettled(finalizations);
        throw error;
      }
      prepared.push(preparedDoc);
      preparedByDoc.set(preparedDoc.documentIndex, preparedDoc);
      if (stopped) {
        releaseDocumentPdf(preparedDoc.documentIndex);
        break;
      }
      const items = buildDocWorkItems(preparedDoc);
      workItemsByDoc.set(preparedDoc.documentIndex, items);
      if (items.length === 0) {
        releaseDocumentPdf(preparedDoc.documentIndex);
        continue;
      }
      activePdfDocs++;
      remainingPagesByDoc.set(preparedDoc.documentIndex, items.length);
      totalPagesKnown += items.length;
      if (!readingStarted) {
        readingStarted = true;
        reportPageProgress();
      }
      pool.enqueue(items);
    }
    if (!readingStarted) {
      readingStarted = true;
      reportPageProgress();
    }
    pool.close();
    let poolError: { hasError: boolean; error: unknown } = { hasError: false, error: undefined };
    try {
      await pool.waitAll();
    } catch (error) {
      poolError = { hasError: true, error };
    }
    await Promise.allSettled(finalizations);
    if (finalizationErrors.length > 0) {
      const redirect = finalizationErrors.find(({ error }) => error instanceof GatewayRedirectError);
      if (redirect) throw redirect.error;
      if (!poolError.hasError) {
        finalizationErrors.sort((a, b) => a.documentIndex - b.documentIndex);
        const first = finalizationErrors[0];
        if (first) throw first.error;
      }
    }
    if (poolError.hasError) throw poolError.error;
    deps.signal?.throwIfAborted();

    const pdfFilenames = new Map<number, string>();
    const priorSummaries: PriorYearReturnSummary[] = [];
    const priorSummaryFilenames: string[] = [];
    const priorReturnAudit: PageAuditRecord[] = [];
    for (const { doc, priorReturnSummary } of prepared) {
      if (doc.mimeType === "application/pdf" && doc.uploadIndex !== undefined) {
        pdfFilenames.set(doc.uploadIndex, doc.filename);
      }
      if (priorReturnSummary) {
        priorSummaries.push(priorReturnSummary);
        priorSummaryFilenames.push(doc.filename);
        priorReturnAudit.push(priorReturnAuditRecord(doc));
      }
    }
    const work = prepared.flatMap((doc) => workItemsByDoc.get(doc.documentIndex) ?? []);
    const results = work.flatMap((item) => resultMap.get(item) ?? []);
    for (const [index, result] of results.entries()) {
      const item = work[index];
      if (item && result.nativePage)
        deps.onNativePage?.({ filename: item.filename, pageIndex: item.pageIndex, nativePage: result.nativePage });
    }
    reconcileNativePdfDocuments(work, results, deps.ownerHints, deps.filingStatus, input.taxYear);
    for (const [index, result] of results.entries()) {
      if (result.priorReturnSummary) {
        priorSummaries.push(result.priorReturnSummary);
        priorSummaryFilenames.push(work[index]?.filename ?? "Prior-year Form 1040");
      }
    }
    const merged = mergePriorReturnSummaries(priorSummaries);
    const priorReturnSummary = merged?.summary;
    const priorReturnWarnings = priorReturnConflictWarnings(merged, priorSummaryFilenames[0] ?? "Prior-year Form 1040");
    emitPageSpans(work);
    return { work, results, pdfFilenames, ...(priorReturnSummary ? { priorReturnSummary } : {}), priorReturnWarnings, priorReturnAudit };
  } finally {
    for (const docIndex of preparedByDoc.keys()) releaseDocumentPdf(docIndex);
    for (const docIndex of workItemsByDoc.keys()) releaseDocumentPdf(docIndex);
    deps.signal?.removeEventListener("abort", onParentAbort);
    if (!pageSpansEmitted) emitPageSpans();
  }
}
