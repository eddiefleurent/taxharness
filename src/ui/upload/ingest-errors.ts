import { CAPITAL_LOT_LIMIT_MESSAGE } from "../../pipeline/capital-lot-limit.js";
import type { IngestProgress } from "../../pipeline/types.js";
import {
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_PAGES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_TOTAL_BYTES,
} from "../../security/pdf-preflight.js";

const MAX_FILE_MB = Math.round(INGEST_MAX_FILE_BYTES / (1024 * 1024));
const MAX_TOTAL_MB = Math.round(INGEST_MAX_TOTAL_BYTES / (1024 * 1024));
const MAX_PAGES_LABEL = INGEST_MAX_PAGES.toLocaleString("en-US");
const MAX_ROWS_LABEL = INGEST_MAX_STRUCTURED_ROWS.toLocaleString("en-US");

export const INGEST_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  payload_too_large: `This upload exceeds the ${MAX_TOTAL_MB} MB total size limit (or ${MAX_FILE_MB} MB per file). Remove or compress large files, then retry.`,
  too_many_files: `You can upload up to ${INGEST_MAX_FILES} files at a time. Remove a few files from the queue and try again.`,
  unsupported_file_type: "This file type is not supported. Remove it and upload PDF, CSV, TXF, Excel, ZIP, text, or JSON files.",
  too_many_pages: `This upload exceeds the ${MAX_PAGES_LABEL}-page limit. Split your documents into smaller batches and retry.`,
  unreadable_pdf: "This PDF could not be read. Remove it, re-export a clean PDF copy, or enter the amounts manually.",
  encrypted_pdf:
    "This PDF is encrypted or password-protected, so its page count cannot be verified. Use your broker's CSV export, or open the PDF and print it to a new PDF, then retry.",
  unsupported_xfa_pdf:
    "This PDF uses a dynamic XFA form that cannot be read directly. Open it in a PDF viewer, print or save it as a static PDF, and upload the new copy.",
  too_many_rows: `A spreadsheet or CSV in this upload exceeds the ${MAX_ROWS_LABEL}-row limit. Split the file into smaller exports and retry.`,
  too_many_capital_lots: CAPITAL_LOT_LIMIT_MESSAGE,
  invalid_json: "The upload request could not be read by the server. Retry your upload.",
  invalid_input: "One or more upload settings were invalid. Check your return options and retry.",
  invalid_request: "The upload request could not be processed. Retry your upload.",
  invalid_case_id: "Your upload session identifier was invalid. Retry your upload to start a fresh session.",
  too_many_names: "Too many custom redaction names were entered. Shorten the name roster under Advanced options and retry.",
  invalid_tax_year: "The selected tax year is not supported for import. Choose a supported tax year and retry.",
  invalid_txf_reference_profile: "The TXF import profile is invalid. Reload the page and retry.",
  invalid_filing_status: "The selected filing status is invalid. Choose a filing status above and retry.",
  invalid_state: "The selected state is not supported for import. Choose another state above and retry.",
  names_too_long: "The custom redaction name list is too long. Shorten the names under Advanced options and retry.",
  no_files_uploaded: "No files were attached to the upload. Choose at least one tax document and try again.",
  missing_openrouter_api_key: "Set OPENROUTER_API_KEY on your local server and restart, or import a structured file.",
  zip_unsafe: "This ZIP archive could not be unpacked safely. Extract the files on your device and upload them individually.",
  invalid_document: "This document could not be parsed. Check that the file is not blank or corrupted, then retry.",
  unauthorized: "The local server refused the request. Reload the workspace and retry.",
  rate_limited: "Too many upload requests in a short time. Wait a minute and retry.",
};

export interface IngestErrorMeta {
  filename?: string;
  documentIndex?: number;
  pageIndex?: number;
}

const NON_RETRYABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  "encrypted_pdf",
  "unreadable_pdf",
  "unsupported_xfa_pdf",
  "unsupported_file_type",
  "payload_too_large",
  "too_many_pages",
  "too_many_rows",
  "too_many_capital_lots",
  "zip_unsafe",
  "invalid_document",
  "gateway_redirect",
]);

export function isRetryableIngestError(code: string | null | undefined, status?: number): boolean {
  if (code && /^http_4(?!29)\d{2}$/.test(code)) return false;
  if (code && NON_RETRYABLE_ERROR_CODES.has(code)) return false;
  if (status !== undefined) {
    if (status === 408 || status === 429 || status >= 500) return true;
    if (status === 400 || status === 401 || status === 403 || status === 413 || status === 415 || status === 422) return false;
  }
  return true;
}

interface FailedDocumentInfo {
  documentIndex: number;
  filename?: string;
  code: string | null;
  status: number;
  message: string;
  pageIndices: number[];
}

function fileSpecificMessage(code: string, filename: string): string | null {
  if (code === "payload_too_large") {
    return `${filename} exceeds the ${MAX_FILE_MB} MB per-file limit. Remove or compress it, then retry.`;
  }
  if (code === "unsupported_file_type") {
    return `${filename} is not a supported file type. Remove it and upload PDF, CSV, TXF, Excel, ZIP, text, or JSON files.`;
  }
  if (code === "too_many_pages") {
    return `${filename} pushed this upload over the ${MAX_PAGES_LABEL}-page limit. Split your documents into smaller batches and retry.`;
  }
  if (code === "unreadable_pdf") {
    return `${filename} could not be read as a valid PDF. Remove it, re-export a clean copy, or enter the amounts manually.`;
  }
  if (code === "encrypted_pdf") {
    return `${filename} is encrypted or password-protected, so its page count cannot be verified. Use your broker's CSV export, or open the PDF and print it to a new PDF, then retry.`;
  }
  if (code === "unsupported_xfa_pdf") {
    return `${filename} uses a dynamic XFA form that cannot be read directly. Open it in a PDF viewer, print or save it as a static PDF, and upload the new copy.`;
  }
  return null;
}

export function formatIngestError(code: string | null, status: number, meta?: IngestErrorMeta): string {
  if (code && meta?.filename) {
    const specific = fileSpecificMessage(code, meta.filename);
    if (specific) return specific;
  }
  if (code && Object.hasOwn(INGEST_ERROR_MESSAGES, code)) {
    const message = INGEST_ERROR_MESSAGES[code];
    if (message !== undefined) return message;
  }
  const pageHint = meta?.pageIndex !== undefined ? ` on page ${meta.pageIndex + 1}` : "";
  if (status === 408 || status === 504) {
    return `PDF conversion timed out${pageHint}. Retry this file to try again.`;
  }
  if (status === 429) {
    const message = INGEST_ERROR_MESSAGES.rate_limited;
    if (message !== undefined) return message;
  }
  if (status === 413) {
    const message = INGEST_ERROR_MESSAGES.payload_too_large;
    if (message !== undefined) return message;
  }
  if (status === 401 || status === 403) {
    const message = INGEST_ERROR_MESSAGES.unauthorized;
    if (message !== undefined) return message;
  }
  if (status >= 500) {
    return `A temporary server error occurred while reading this file${pageHint}. Retry this file to try again.`;
  }
  return `This file could not be processed${pageHint}. Check the file and retry your upload.`;
}

export class IngestRequestError extends Error {
  readonly filename?: string;
  readonly documentIndex?: number;
  readonly pageIndex?: number;

  constructor(
    readonly code: string | null,
    readonly status: number,
    meta?: IngestErrorMeta,
  ) {
    super(formatIngestError(code, status, meta));
    this.name = "IngestRequestError";
    if (meta?.filename !== undefined) this.filename = meta.filename;
    if (meta?.documentIndex !== undefined) this.documentIndex = meta.documentIndex;
    if (meta?.pageIndex !== undefined) this.pageIndex = meta.pageIndex;
  }
}

function formatPartialIngestSummary(
  failedCount: number,
  totalDocuments: number,
  readyCount: number,
  firstFailure?: FailedDocumentInfo,
): string {
  if (readyCount > 0 && totalDocuments > 1) {
    const otherLabel = readyCount === 1 ? "Your other 1 file is" : `Your other ${readyCount} files are`;
    return `${failedCount} of ${totalDocuments} files could not be read. ${otherLabel} ready to import.`;
  }
  return firstFailure?.message ?? "One or more files could not be read. Retry the failed files to try again.";
}

export class PartialIngestError extends IngestRequestError {
  constructor(
    readonly failedDocuments: readonly FailedDocumentInfo[],
    readonly readyDocumentIndices: readonly number[],
    readonly totalDocuments: number,
  ) {
    const first = failedDocuments[0];
    super(first?.code ?? null, first?.status ?? 500, {
      ...(first?.filename !== undefined ? { filename: first.filename } : {}),
      ...(first?.documentIndex !== undefined ? { documentIndex: first.documentIndex } : {}),
      ...(first?.pageIndices[0] !== undefined ? { pageIndex: first.pageIndices[0] } : {}),
    });
    this.name = "PartialIngestError";
    this.message = formatPartialIngestSummary(failedDocuments.length, totalDocuments, readyDocumentIndices.length, first);
  }
}

export function ingestProgressText(progress: IngestProgress | null, local = false): string {
  if (!progress) return local ? "Parsing files locally…" : "Uploading files…";
  if (progress.stage === "reading")
    return progress.completed === progress.total
      ? "Calculating return…"
      : `Read ${progress.completed} of ${progress.total} document sections`;
  if (progress.completed === 0) return "Preparing documents…";
  if (progress.total === undefined) return `Prepared ${progress.completed} ${progress.completed === 1 ? "document" : "documents"}`;
  return `Prepared ${progress.completed} of ${progress.total} ${progress.total === 1 ? "document" : "documents"}`;
}
