import type { FileIntakeSourceKind, FileIntakeTelemetry, PageAuditRecord } from "../../pipeline/types.js";
import { INGEST_ERROR_MESSAGES, isRetryableIngestError } from "./ingest-errors.js";
import type { QueuedFileStatus } from "./upload-recovery.js";

export interface ImportedDocSummary {
  filename: string;
  pageCount: number;
  extractedPages: number;
  forms: string[];
}

interface IntakeBadgeSpec {
  label: string;
  tone: "success" | "accent" | "neutral" | "warning" | "danger";
}

const telemetryBySummary = new WeakMap<ImportedDocSummary, FileIntakeTelemetry>();

function isRealModelSlug(model: string | null | undefined): model is string {
  return typeof model === "string" && model.trim() !== "" && model !== "deterministic";
}

function roundCostUsd(cost: number): number {
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function failureMessageFor(code: string | undefined): string {
  if (code === "http_status" || code === "rate_limited") {
    return "Temporary upstream AI error (HTTP 429/5xx). Retry this file to try again.";
  }
  if (code === "timeout" || code === "network") {
    return "AI extraction timed out or hit a network error. Retry this file to try again.";
  }
  if (code === "truncated") {
    return "AI response was truncated before completing the page. Retry this file or enter amounts manually.";
  }
  if (code === "gateway_redirect") {
    return "Blocked unexpected redirect while contacting OpenRouter. Check network settings.";
  }
  return "One or more pages could not be read reliably. Retry this file or enter amounts manually.";
}

export function summarizeImportedDocs(
  audit: readonly PageAuditRecord[],
  files?: readonly File[],
  intake?: readonly FileIntakeTelemetry[],
): ImportedDocSummary[] {
  const byFile = new Map<
    string,
    {
      pageCount: number;
      extractedPages: number;
      recordCount: number;
      totalCostUsd: number;
      skippedPages: number;
      failedPages: number;
      allPriorDeterministic: boolean;
      firstFailureCode?: string;
      model?: string;
      unreadPages: Set<number>;
      forms: Set<string>;
    }
  >();

  for (const record of audit) {
    let entry = byFile.get(record.filename);
    if (!entry) {
      entry = {
        pageCount: 0,
        extractedPages: 0,
        recordCount: 0,
        totalCostUsd: 0,
        skippedPages: 0,
        failedPages: 0,
        allPriorDeterministic: true,
        unreadPages: new Set<number>(),
        forms: new Set<string>(),
      };
      byFile.set(record.filename, entry);
    }
    entry.pageCount += 1;
    entry.totalCostUsd += record.totalCostUsd;
    if (record.recordsExtracted > 0) {
      entry.extractedPages += 1;
      entry.recordCount += record.recordsExtracted;
    }
    if (record.skippedAsNoise) entry.skippedPages += 1;
    if (record.skipReason !== "prior_year_1040" || record.totalCostUsd > 0) entry.allPriorDeterministic = false;
    if (record.extractionFailure) {
      entry.failedPages += 1;
      if (!entry.firstFailureCode) entry.firstFailureCode = record.extractionFailure;
    }
    if (record.extractionFailure || record.needsHumanReview) {
      entry.unreadPages.add(record.pageIndex + 1);
    }
    const form = record.triage.formType;
    if (form !== "noise" && form !== "tax_data") {
      entry.forms.add(form);
    } else if (record.skipReason === "prior_year_1040") {
      entry.forms.add("prior_year_1040");
    }
    if (isRealModelSlug(record.modelUsed)) entry.model = record.modelUsed;
    else if (!entry.model && isRealModelSlug(record.triage.model)) entry.model = record.triage.model;
  }

  if (files) {
    for (const file of files) {
      if (!byFile.has(file.name)) {
        byFile.set(file.name, {
          pageCount: 0,
          extractedPages: 0,
          recordCount: 0,
          totalCostUsd: 0,
          skippedPages: 0,
          failedPages: 0,
          allPriorDeterministic: false,
          unreadPages: new Set<number>(),
          forms: new Set<string>(),
        });
      }
    }
  }

  const summaries: ImportedDocSummary[] = [];
  for (const [filename, entry] of byFile.entries()) {
    const forms = [...entry.forms];
    const summary: ImportedDocSummary = { filename, pageCount: entry.pageCount, extractedPages: entry.extractedPages, forms };
    const unreadPages = [...entry.unreadPages].sort((a, b) => a - b);
    const roundedCost = roundCostUsd(entry.totalCostUsd);
    let sourceKind: FileIntakeSourceKind;
    if (entry.pageCount === 0) {
      sourceKind = "deterministic";
    } else if (entry.failedPages === entry.pageCount && entry.recordCount === 0) {
      sourceKind = "error";
    } else if (entry.allPriorDeterministic) {
      sourceKind = "deterministic";
    } else if (entry.skippedPages === entry.pageCount && entry.recordCount === 0 && unreadPages.length === 0) {
      sourceKind = "skipped";
    } else {
      sourceKind = "ai_pdf";
    }
    telemetryBySummary.set(summary, {
      filename,
      sourceKind,
      pageCount: entry.pageCount,
      extractedPages: entry.extractedPages,
      recordCount: entry.recordCount,
      duplicateSuppressedCount: 0,
      unreadPages,
      forms,
      ...(roundedCost > 0 || sourceKind === "ai_pdf" ? { estimatedCostUsd: roundedCost } : {}),
      ...(entry.model ? { model: entry.model } : {}),
      ...(sourceKind === "error"
        ? {
            errorCode: entry.firstFailureCode ?? "error",
            errorMessage: failureMessageFor(entry.firstFailureCode),
            retryable: isRetryableIngestError(entry.firstFailureCode),
          }
        : {}),
    });
    summaries.push(summary);
  }
  if (!intake?.length) return summaries;
  const names = new Set(intake.map((row) => row.filename));
  return [
    ...summaries.filter((doc) => !names.has(doc.filename)),
    ...intake.map((row) => {
      const { filename, pageCount, extractedPages, forms } = row;
      const doc = { filename, pageCount, extractedPages, forms };
      telemetryBySummary.set(doc, row);
      return doc;
    }),
  ];
}

export function intakeTelemetryForDoc(doc: ImportedDocSummary): FileIntakeTelemetry {
  const cached = telemetryBySummary.get(doc);
  if (cached) return cached;
  const sourceKind: FileIntakeSourceKind =
    doc.pageCount === 0
      ? "deterministic"
      : doc.extractedPages === 0 && doc.forms.length === 0
        ? "skipped"
        : doc.forms.includes("prior_year_1040") && doc.extractedPages === 0
          ? "deterministic"
          : "ai_pdf";
  return {
    filename: doc.filename,
    sourceKind,
    pageCount: doc.pageCount,
    extractedPages: doc.extractedPages,
    recordCount: doc.extractedPages,
    duplicateSuppressedCount: 0,
    unreadPages: [],
    forms: [...doc.forms],
  };
}

export function buildIntakeBoardRows(input: {
  intakeRows?: readonly FileIntakeTelemetry[];
  importedDocs?: readonly ImportedDocSummary[];
  files?: readonly File[];
  fileStatuses?: ReadonlyMap<File, QueuedFileStatus>;
}): (FileIntakeTelemetry & { queuedIndex?: number })[] {
  const baseRows: (FileIntakeTelemetry & { queuedIndex?: number })[] = input.intakeRows
    ? [...input.intakeRows]
    : (input.importedDocs ?? []).map((doc) => intakeTelemetryForDoc(doc));
  if (!input.files || !input.fileStatuses) return baseRows;

  for (const [queuedIndex, file] of input.files.entries()) {
    const status = input.fileStatuses.get(file);
    if (status?.kind !== "failed") continue;
    const failedRow: FileIntakeTelemetry = {
      filename: file.name,
      sourceKind: "error",
      pageCount: 0,
      extractedPages: 0,
      recordCount: 0,
      duplicateSuppressedCount: 0,
      unreadPages: [],
      forms: [],
      errorCode: status.code ?? "error",
      errorMessage:
        status.code && Object.hasOwn(INGEST_ERROR_MESSAGES, status.code)
          ? INGEST_ERROR_MESSAGES[status.code]
          : failureMessageFor(status.code ?? undefined),
      retryable: isRetryableIngestError(status.code),
    };
    baseRows.push({ ...failedRow, queuedIndex });
  }
  return baseRows;
}

export function intakeStatusBadge(row: FileIntakeTelemetry): IntakeBadgeSpec {
  if (row.sourceKind === "error") return { label: "Failed", tone: "danger" };
  if (row.unreadPages.length > 0) return { label: "Needs attention", tone: "warning" };
  if (row.sourceKind === "skipped") return { label: row.duplicateSuppressedCount ? "Duplicate skipped" : "Skipped", tone: "neutral" };
  if (row.sourceKind === "ai_pdf") return { label: "AI extracted", tone: "accent" };
  return { label: "Parsed locally", tone: "success" };
}
