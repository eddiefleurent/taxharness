import { parseNativeTranscription, promoteRecordPageKind, RECORDLESS_PAGE_KINDS } from "../ai/index.js";
import { DocumentImportError } from "../parsers/index.js";
import type { TaxYear } from "../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../tax/index.js";
import type { NativePdfDocument, PageWorkItem } from "./native-pdf/native-pdf-pages.js";
import { isNativePriorYear1040Candidate, reconcileNativePdfDocuments } from "./native-pdf/native-pdf-records.js";
import { stageDocuments } from "./prepare.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "./prior-return.js";
import type { StructuredImportSink } from "./structured-import.js";
import type { IngestDocument, IngestPipelineDeps, PageAuditRecord, PageStageResult } from "./types.js";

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
  };
}

async function resolveFailedPageIdentity(nativePdf: NativePdfDocument, pageIndex: number, fallback: string): Promise<string> {
  try {
    return (await nativePdf.page?.(pageIndex))?.pageIdentity ?? fallback;
  } catch {
    return fallback;
  }
}

export async function prepareAndRunPages({
  documents,
  deps,
  structured,
  taxYear,
}: {
  documents: IngestDocument[];
  deps: IngestPipelineDeps;
  structured: StructuredImportSink;
  taxYear: TaxYear;
}) {
  const staged = await stageDocuments(documents, deps, structured);
  const work: PageWorkItem[] = [];
  const results: PageStageResult[] = [];
  const pdfFilenames = new Map<number, string>();
  const priorReturnAudit: PageAuditRecord[] = [];
  const summaries: PriorYearReturnSummary[] = [];
  for (const entry of staged) {
    deps.signal?.throwIfAborted();
    if (entry.kind === "prior") {
      priorReturnAudit.push(priorReturnAuditRecord(entry.prepared.doc));
      if (entry.prepared.priorReturnSummary) summaries.push(entry.prepared.priorReturnSummary);
      continue;
    }
    const { doc, documentIndex } = entry;
    const pages = deps.transcriptions?.get(documentIndex);
    if (!pages) throw new DocumentImportError("Provide a structured export or an agent transcription for each PDF.");
    const { nativePdf } = await entry.open();
    try {
      if (!nativePdf || pages.length !== nativePdf.pageCount) throw new DocumentImportError("Missing page transcription");
      const { filename, uploadIndex } = doc;
      if (uploadIndex !== undefined) pdfFilenames.set(uploadIndex, filename);
      for (const [pageIndex, wire] of pages.entries()) {
        deps.signal?.throwIfAborted();
        const source = uploadIndex === undefined ? undefined : { uploadIndex, physicalPage: pageIndex + 1 };
        work.push({ filename, documentIndex, pageIndex, page: "", isPdf: true, source });
        let parsed: ReturnType<typeof parseNativeTranscription>;
        try {
          const serialized = JSON.stringify(wire);
          if (typeof serialized !== "string") throw new Error("Invalid transcription payload");
          parsed = parseNativeTranscription(serialized);
        } catch {
          results.push({
            audit: {
              filename,
              pageIndex,
              triage: { formType: "tax_data", formTypeConfidence: 1, route: "local", model: "deterministic", costUsd: 0 },
              skippedAsNoise: false,
              modelUsed: null,
              escalated: false,
              recordsExtracted: 0,
              totalCostUsd: 0,
              needsHumanReview: true,
              outcome: "unresolved",
              extractionFailure: "schema_validation",
            },
            importWarnings: [
              {
                filename,
                message: `Page ${pageIndex + 1}: Page transcription failed schema validation and was not imported. Review this page before filing.`,
              },
            ],
            unsupportedForms: [],
            records: null,
            nativePage: undefined,
            pageIdentity: await resolveFailedPageIdentity(nativePdf, pageIndex, `${filename}#${pageIndex + 1}`),
            pagesNeedingReview: 1,
            extractionFailure: "schema_validation",
          });
          continue;
        }
        const page = promoteRecordPageKind(parsed.page);
        const prior = isNativePriorYear1040Candidate(page, taxYear);
        const wrongYear = page.taxYear != null && page.taxYear !== taxYear && !prior;
        const unread = page.legibility === "illegible";
        const review = wrongYear || unread || page.pageKind === "unsupported";
        const skip = wrongYear || unread || (!prior && RECORDLESS_PAGE_KINDS.has(page.pageKind));
        results.push({
          audit: {
            filename,
            pageIndex,
            triage: { formType: page.pageKind, formTypeConfidence: 1, route: "local", model: "deterministic", costUsd: 0 },
            skippedAsNoise: false,
            modelUsed: null,
            escalated: false,
            recordsExtracted: 0,
            totalCostUsd: 0,
            needsHumanReview: review,
            outcome: review ? "unresolved" : "nothing_to_import",
          },
          importWarnings: wrongYear ? [{ filename, message: "Page skipped because the tax year does not match." }] : [],
          unsupportedForms: page.pageKind === "unsupported" ? (page.formTypes?.length ? page.formTypes : ["tax form"]) : [],
          records: null,
          nativePage: skip ? undefined : page,
          pageIdentity: (await nativePdf.page?.(pageIndex))?.pageIdentity ?? JSON.stringify(page),
          pagesNeedingReview: review ? 1 : 0,
          ...(unread ? { extractionFailure: "empty_read" as const } : {}),
        });
      }
    } finally {
      nativePdf?.close?.();
    }
  }
  reconcileNativePdfDocuments(work, results, deps.ownerHints, deps.filingStatus, taxYear);
  for (const result of results) if (result.priorReturnSummary) summaries.push(result.priorReturnSummary);
  const merged = mergePriorReturnSummaries(summaries);
  return {
    work,
    results,
    pdfFilenames,
    priorReturnAudit,
    priorReturnSummary: merged?.summary,
    priorReturnWarnings: priorReturnConflictWarnings(merged, priorReturnAudit[0]?.filename ?? "Prior-year Form 1040"),
  };
}
