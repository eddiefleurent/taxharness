import {
  type CallTelemetry,
  extractionFailureReason,
  type NativePdfRead,
  type nativeReturnBudget,
  nowMs,
  RECORDLESS_PAGE_KINDS,
  readNativePdf,
  resolveNativePdfModels,
  sanitizeDisputeKeys,
} from "../../ai/index.js";
import type { ExtractionFailureReason } from "../../tax/core/schemas.js";
import type { DetailRepair, IngestPipelineDeps, PageStageResult } from "../types.js";
import { type NativePdfDocument, nativePdfPageIdentity } from "./native-pdf-pages.js";
import { isNativePriorYear1040Candidate } from "./native-pdf-records.js";

export type { DetailRepair } from "../types.js";

interface NativePdfStageInput {
  budget?: ReturnType<typeof nativeReturnBudget>;
  defer?: (repair: DetailRepair) => void;
  deferSupplemental?: (repair: DetailRepair) => void;
  filename: string;
  documentIndex: number;
  uploadIndex?: number;
  pageIndex: number;
  taxYear: number;
  deps: IngestPipelineDeps;
}

function lastTelemetryByStage(telemetry: readonly CallTelemetry[], stage: CallTelemetry["stage"]): CallTelemetry | undefined {
  for (let i = telemetry.length - 1; i >= 0; i--) {
    const call = telemetry[i];
    if (call?.stage === stage) return call;
  }
  return undefined;
}

function resolveStageFailureReason(telemetry: readonly CallTelemetry[], page: NativePdfRead["page"]): ExtractionFailureReason {
  const escalation = lastTelemetryByStage(telemetry, "escalation");
  if (escalation) return extractionFailureReason(escalation.error ?? "unverified_read");
  if (!page) {
    const candidateError = lastTelemetryByStage(telemetry, "extract_a")?.error ?? lastTelemetryByStage(telemetry, "extract_b")?.error;
    if (candidateError) return extractionFailureReason(candidateError);
  }
  return extractionFailureReason(telemetry.at(-1)?.error ?? "unverified_read");
}

function unsupportedFormLabels(page: NativePdfRead["page"]): string[] {
  if (page?.pageKind !== "unsupported") return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const raw of page.formTypes ?? []) {
    const label = raw.trim();
    if (!label) continue;
    const key = label.replace(/\s+/g, " ").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }
  return labels.length > 0 ? labels : ["tax form"];
}

export async function runNativePdfStage(input: NativePdfStageInput, document: NativePdfDocument): Promise<PageStageResult> {
  const { deps, pageIndex, filename, taxYear, documentIndex } = input;
  const models = { ...resolveNativePdfModels(), ...deps.nativePdfModels };
  const { defer, deferSupplemental } = input;
  const startedAtMs = Date.now();
  const started = nowMs();
  const pageData = document.page
    ? await document.page(pageIndex)
    : await document
        .pageUrl(pageIndex)
        .then(async (url) => ({ url, pageIdentity: await nativePdfPageIdentity(new TextEncoder().encode(url)) }));
  const { url: pdfUrl, pageIdentity } = pageData;
  const image = await Promise.resolve()
    .then(() => deps.renderPageImage?.(input.uploadIndex ?? -1, pageIndex) ?? null)
    .catch(() => null);
  deps.signal?.throwIfAborted();
  const telemetry: CallTelemetry[] = [];
  if (input.budget && !input.budget.available())
    return finish({ route: "extract", triageConfidence: 0, telemetry, disputes: ["return cost limit"] });
  await deps.beforeModelPage?.();
  const read = await readNativePdf({
    budget: input.budget,
    maxReturnCostUsd: deps.maxReturnCostUsd,
    deferDetail: defer ? (resume) => defer(repairOf(resume)) : undefined,
    deferSupplemental: deferSupplemental ? (resume) => deferSupplemental(repairOf(resume)) : undefined,
    pdfUrl,
    image,
    models,
    telemetry,
    context: { taxYear, pageNumber: pageIndex + 1, totalPages: document.pageCount },
    extractor: deps.extractorConfig,
    decisions: deps.decisionsConfig,
  }).finally(async () => {
    await deps.onModelPageTelemetry?.(telemetry.slice());
    await deps.afterModelPage?.(telemetry.slice());
  });
  return finish(read);
  function repairOf(resume: () => Promise<NativePdfRead>): DetailRepair {
    return {
      resume: async () => {
        const start = telemetry.length;
        try {
          deps.signal?.throwIfAborted();
          return finish(await resume());
        } finally {
          await deps.onModelPageTelemetry?.(telemetry.slice(start));
        }
      },
    };
  }
  function finish(read: NativePdfRead): PageStageResult {
    const page = read.page;
    const isPriorReturn = isNativePriorYear1040Candidate(page, taxYear);
    const wrongYear = page?.taxYear != null && page.taxYear !== taxYear && !isPriorReturn;
    const supplementalSkip = read.detailGate === "supplemental_skipped";
    const failure =
      read.route === "skip" || supplementalSkip
        ? undefined
        : !page || page.legibility === "illegible"
          ? resolveStageFailureReason(telemetry, page)
          : undefined;
    const skipped =
      read.route === "skip" || supplementalSkip || wrongYear || Boolean(page && !isPriorReturn && RECORDLESS_PAGE_KINDS.has(page.pageKind));
    const escalated = telemetry.some((call) => call.stage === "escalation");
    const triageCall = telemetry.find((call) => call.stage === "triage");
    const costUsd = telemetry.reduce((total, call) => total + call.estimatedCostUsd, 0);
    const needsReview = Boolean(failure || wrongYear || page?.legibility === "degraded" || page?.pageKind === "unsupported");
    const outcome = needsReview ? "unresolved" : "nothing_to_import";
    const audit = {
      filename,
      pageIndex,
      outcome,
      pageProfile: read.pageProfile ?? "other",
      detailGate: read.detailGate ?? "dual_default",
      triage: {
        formType: read.route === "skip" ? "noise" : "tax_data",
        formTypeConfidence: read.triageConfidence,
        route: read.route,
        model: triageCall?.model ?? "deterministic",
        costUsd: triageCall?.estimatedCostUsd ?? 0,
      },
      skippedAsNoise: false as const,
      modelUsed: read.modelUsed ?? null,
      escalated,
      recordsExtracted: 0,
      totalCostUsd: costUsd,
      needsHumanReview: needsReview,
      telemetry,
      ...(read.disputeKeys?.length ? { disputeKeys: sanitizeDisputeKeys(read.disputeKeys) } : {}),
      ...(failure ? { extractionFailure: failure } : {}),
    } as const;
    return {
      audit:
        skipped && !escalated && !read.modelUsed
          ? {
              ...audit,
              skippedAsNoise: true,
              modelUsed: null,
              escalated: false,
              recordsExtracted: 0,
              skipReason: supplementalSkip ? "supplemental_detail" : "no_tax_content",
            }
          : audit,
      telemetry,
      disagreements: [],
      importWarnings: read.disputes.includes("return cost limit")
        ? [
            {
              filename: `Document ${documentIndex}`,
              message: `Page ${pageIndex + 1} needs review because the extraction cost limit was reached.`,
            },
          ]
        : wrongYear
          ? [
              {
                filename: `Document ${documentIndex}`,
                message: `Page ${pageIndex + 1} was skipped because its printed tax year is ${page?.taxYear}. Expected ${taxYear}.`,
              },
            ]
          : [],
      unsupportedForms: unsupportedFormLabels(page),
      records: null,
      ...(page && !skipped && !failure ? { nativePage: page } : {}),
      pageIdentity,
      pagesNeedingReview: needsReview ? 1 : 0,
      costUsd,
      extractedPage: null,
      ...(failure ? { extractionFailure: failure } : {}),
      ...(deps.trace
        ? {
            pageSpan: {
              pageKey: `${documentIndex}:${pageIndex}`,
              documentKey: `doc:${documentIndex}`,
              startedAtMs,
              endedAtMs: startedAtMs + (nowMs() - started),
              attributes: { "taxharness.page.cost_usd": costUsd, "taxharness.page.escalated": escalated, "taxharness.page.noise": skipped },
              status: failure ? ("error" as const) : ("ok" as const),
            },
          }
        : {}),
    };
  }
}
