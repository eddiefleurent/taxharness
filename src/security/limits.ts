import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { documentMimeType } from "./document-format.js";
import { HTTP_JSON_LIMITS, JSON_BODY_MAX_BYTES, parseBoundedJson } from "./json-guard.js";
import {
  countPdfPageObjects,
  hasEncryptDictionary,
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_PAGES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_TOTAL_BYTES,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
  PdfPageCountError,
  preflightPdfBytes,
} from "./pdf-preflight.js";
import { validatePdfPageTree } from "./pdf-tree.js";

export {
  countPdfPageObjects,
  INGEST_MAX_PAGES,
  INGEST_MAX_PDF_COMPRESSED_BYTES,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_NESTING_DEPTH,
  INGEST_MAX_PDF_OBJECT_STREAMS,
  INGEST_MAX_PDF_PAGE_TREE_DEPTH,
  INGEST_MAX_PDF_PAGE_TREE_NODES,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_XREF_ENTRIES,
  INGEST_MAX_PDF_XREF_WIDTH,
  PdfPageCountError,
  type PdfPageCountErrorReason,
  preflightPdfBytes,
  preflightPdfStructure,
} from "./pdf-preflight.js";
export {
  bindPdfWidgetPages,
  INGEST_MAX_PDF_ACROFORM_DEPTH,
  INGEST_MAX_PDF_ACROFORM_FIELDS,
  INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS,
  INGEST_MAX_PDF_ACROFORM_VALUE_CHARS,
  INGEST_MAX_PDF_ANNOTATIONS,
  validatePdfAcroForm,
  validatePdfPageTree,
} from "./pdf-tree.js";

const INGEST_BODY_MAX_BYTES = 160 * 1024 * 1024;

export {
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_TOTAL_BYTES,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
  JSON_BODY_MAX_BYTES,
};
export const LOCAL_INGEST_MAX_UNPACKED_ZIP_FILES = INGEST_MAX_UNPACKED_ZIP_FILES;
export const LOCAL_INGEST_MAX_UNPACKED_ZIP_BYTES = INGEST_MAX_UNPACKED_ZIP_BYTES;

export interface IngestLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxPages?: number;
  maxStructuredRows?: number;
  maxBodyBytes?: number;
  maxJsonBodyBytes?: number;
  maxUnpackedZipFiles?: number;
  maxUnpackedZipBytes?: number;
}

export function ingestLimitsFor(_local = true): Required<IngestLimits> {
  return {
    maxFiles: INGEST_MAX_FILES,
    maxFileBytes: INGEST_MAX_FILE_BYTES,
    maxTotalBytes: INGEST_MAX_TOTAL_BYTES,
    maxPages: INGEST_MAX_PAGES,
    maxStructuredRows: INGEST_MAX_STRUCTURED_ROWS,
    maxBodyBytes: INGEST_BODY_MAX_BYTES,
    maxJsonBodyBytes: JSON_BODY_MAX_BYTES,
    maxUnpackedZipFiles: INGEST_MAX_UNPACKED_ZIP_FILES,
    maxUnpackedZipBytes: INGEST_MAX_UNPACKED_ZIP_BYTES,
  };
}

interface FileErrorMeta {
  filename?: string;
  documentIndex?: number;
}

function fileMetaFields(meta?: FileErrorMeta): Record<string, unknown> {
  if (!meta) return {};
  return {
    ...(meta.filename !== undefined ? { filename: meta.filename } : {}),
    ...(meta.documentIndex !== undefined ? { documentIndex: meta.documentIndex } : {}),
  };
}

function payloadTooLarge(meta?: FileErrorMeta): Response {
  return Response.json({ error: "payload_too_large", ...fileMetaFields(meta) }, { status: 413 });
}

async function readCappedRequest(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length") ?? "0") > maxBytes) return null;
  const body = request.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function capRequestBody(c: Context, maxBytes: number): Promise<Response | null> {
  const request = c.req.raw;
  if (!request.body) return null;
  const bytes = await readCappedRequest(request, maxBytes);
  if (!bytes) return payloadTooLarge();
  c.req.raw = new Request(request, { body: bytes });
  return null;
}

export function bodyLimit(maxBytes: number): MiddlewareHandler {
  return async (c, next) => {
    const rejected = await capRequestBody(c, maxBytes);
    if (rejected) return rejected;
    await next();
    return;
  };
}

export function checkIngestFiles(files: readonly File[], limits?: IngestLimits): Response | null {
  const resolved = ingestLimitsFor();
  const maxFiles = limits?.maxFiles ?? resolved.maxFiles;
  const maxFileBytes = limits?.maxFileBytes ?? resolved.maxFileBytes;
  const maxTotalBytes = limits?.maxTotalBytes ?? resolved.maxTotalBytes;
  if (files.length > maxFiles) return Response.json({ error: "too_many_files" }, { status: 413 });
  for (const [documentIndex, file] of files.entries()) {
    if (!documentMimeType(file.name)) {
      return Response.json({ error: "unsupported_file_type", filename: file.name, documentIndex }, { status: 400 });
    }
  }
  let total = 0;
  for (const [documentIndex, file] of files.entries()) {
    if (file.size > maxFileBytes) return payloadTooLarge({ filename: file.name, documentIndex });
    total += file.size;
  }
  return total > maxTotalBytes ? payloadTooLarge() : null;
}

async function parsedPageCount(bytes: Uint8Array, maxPages?: number): Promise<number> {
  const { PDFDocument, ParseSpeeds } = await import("pdf-lib");
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    capNumbers: true,
    parseSpeed: ParseSpeeds.Fastest,
  });
  return validatePdfPageTree(doc, maxPages);
}

export async function countPdfPagesAsync(bytes: Uint8Array, maxPages: number = INGEST_MAX_PAGES): Promise<number> {
  const floor = Math.max(1, countPdfPageObjects(bytes));
  if (floor > maxPages) return floor;
  const structures = await preflightPdfBytes(bytes, INGEST_MAX_FILE_BYTES);
  try {
    const parsed = await parsedPageCount(bytes, maxPages);
    return Math.max(floor, parsed);
  } catch (error) {
    if (error instanceof PdfPageCountError) {
      if (error.reason === "unreadable" && structures.compressed && hasEncryptDictionary(bytes)) {
        throw new PdfPageCountError("encrypted");
      }
      throw error;
    }
    if (structures.compressed) throw new PdfPageCountError(hasEncryptDictionary(bytes) ? "encrypted" : "unreadable");
    return floor;
  }
}

const TAB = 0x09;
const NEWLINE = 0x0a;
const FORM_FEED = 0x0c;
const CARRIAGE_RETURN = 0x0d;
const SPACE = 0x20;
const DASH = 0x2d;
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;
const UPPER_P = 0x50;
const LOWER_A = 0x61;
const LOWER_G = 0x67;
const LOWER_E = 0x65;

function skipHorizontalSpaces(bytes: Uint8Array, pos: number): number {
  while (pos < bytes.length && (bytes[pos] === SPACE || bytes[pos] === TAB)) pos += 1;
  return pos;
}

function isDigitByte(byte: number | undefined): boolean {
  return byte !== undefined && byte >= DIGIT_0 && byte <= DIGIT_9;
}

function matchPageBreakDelimiter(bytes: Uint8Array, start: number): { matched: boolean; next: number } {
  let pos = start;
  for (let k = 0; k < 3; k++) {
    if (bytes[pos] !== DASH) return { matched: false, next: Math.max(pos, start + 1) };
    pos += 1;
  }
  pos = skipHorizontalSpaces(bytes, pos);
  if (bytes[pos] === UPPER_P && bytes[pos + 1] === LOWER_A && bytes[pos + 2] === LOWER_G && bytes[pos + 3] === LOWER_E) {
    pos = skipHorizontalSpaces(bytes, pos + 4);
    if (!isDigitByte(bytes[pos])) return { matched: false, next: pos };
    while (isDigitByte(bytes[pos])) pos += 1;
    pos = skipHorizontalSpaces(bytes, pos);
  }
  for (let k = 0; k < 3; k++) {
    if (bytes[pos] !== DASH) return { matched: false, next: pos };
    pos += 1;
  }
  let trailing = 0;
  while (pos < bytes.length) {
    if (bytes[pos] === NEWLINE) {
      trailing += 1;
      pos += 1;
    } else if (bytes[pos] === CARRIAGE_RETURN && bytes[pos + 1] === NEWLINE) {
      trailing += 1;
      pos += 2;
    } else {
      break;
    }
  }
  return { matched: trailing >= 2, next: pos };
}

export function countTextPages(bytes: Uint8Array, maxPages?: number): number {
  let pages = 1;
  if (maxPages !== undefined && pages > maxPages) return pages;
  let newlines = 0;
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i];
    if (byte === FORM_FEED) {
      pages += 1;
      if (maxPages !== undefined && pages > maxPages) return pages;
      newlines = 0;
      i += 1;
    } else if (byte === NEWLINE) {
      newlines += 1;
      i += 1;
    } else if (byte === CARRIAGE_RETURN && bytes[i + 1] === NEWLINE) {
      newlines += 1;
      i += 2;
    } else if (newlines >= 2 && byte === DASH) {
      const result = matchPageBreakDelimiter(bytes, i);
      newlines = 0;
      i = result.next;
      if (result.matched) {
        pages += 1;
        if (maxPages !== undefined && pages > maxPages) return pages;
      }
    } else {
      newlines = 0;
      i += 1;
    }
  }
  return pages;
}

export async function estimatePagesAsync(filename: string, bytes: Uint8Array, maxPages?: number): Promise<number> {
  const mime = documentMimeType(filename);
  if (mime === "application/pdf") return countPdfPagesAsync(bytes, maxPages);
  if (/\.(?:txt|md)$/i.test(filename.trim())) return countTextPages(bytes, maxPages);
  return 0;
}

export function tooManyPages(meta?: FileErrorMeta): Response {
  return Response.json({ error: "too_many_pages", ...fileMetaFields(meta) }, { status: 413 });
}

export function unreadablePdf(meta?: FileErrorMeta): Response {
  return Response.json({ error: "unreadable_pdf", ...fileMetaFields(meta) }, { status: 400 });
}

export function encryptedPdf(meta?: FileErrorMeta): Response {
  return Response.json({ error: "encrypted_pdf", ...fileMetaFields(meta) }, { status: 400 });
}

export function unsupportedXfaPdf(meta?: FileErrorMeta): Response {
  return Response.json(
    {
      error: "unsupported_xfa_pdf",
      message:
        "This PDF uses a dynamic XFA form that cannot be read directly. Open it in a PDF viewer, print or save it as a static PDF, and upload the new copy.",
      ...fileMetaFields(meta),
    },
    { status: 400 },
  );
}

interface PdfPageBudget {
  pages: number;
}

export async function enforcePdfPageBudget(
  budget: PdfPageBudget,
  filename: string,
  bytes: Uint8Array,
  documentIndex?: number,
  maxPages: number = INGEST_MAX_PAGES,
): Promise<Response | null> {
  const meta: FileErrorMeta = { filename, ...(documentIndex !== undefined ? { documentIndex } : {}) };
  let estimated: number;
  try {
    estimated = await estimatePagesAsync(filename, bytes, maxPages - budget.pages);
  } catch (error) {
    if (error instanceof PdfPageCountError && error.reason === "encrypted") return encryptedPdf(meta);
    if (error instanceof PdfPageCountError && error.reason === "unsupported_xfa") return unsupportedXfaPdf(meta);
    if (error instanceof PdfPageCountError && error.reason === "too_large") return payloadTooLarge(meta);
    if (error instanceof PdfPageCountError) return unreadablePdf(meta);
    throw error;
  }
  budget.pages += estimated;
  return budget.pages > maxPages ? tooManyPages(meta) : null;
}

export function tooManyRows(): Response {
  return Response.json({ error: "too_many_rows" }, { status: 413 });
}

type JsonBodyResult<T> = { ok: true; data: T } | { ok: false; response: Response };

export async function parseJsonBody<T>(
  c: Context,
  schema: z.ZodType<T>,
  style: "detailed" | "generic" = "detailed",
): Promise<JsonBodyResult<T>> {
  let text: string;
  try {
    text = await c.req.text();
  } catch {
    return { ok: false, response: c.json({ error: style === "detailed" ? "invalid_json" : "invalid_request" }, 400) };
  }
  const bounded = parseBoundedJson(text, { ...HTTP_JSON_LIMITS, maxChars: JSON_BODY_MAX_BYTES });
  if (!bounded.ok) {
    if (bounded.reason === "payload_too_large") return { ok: false, response: payloadTooLarge() };
    const error = style === "detailed" ? bounded.reason : "invalid_request";
    return { ok: false, response: c.json({ error }, 400) };
  }
  const parsed = schema.safeParse(bounded.value);
  if (!parsed.success) {
    return {
      ok: false,
      response:
        style === "detailed"
          ? c.json({ error: "invalid_input", details: z.flattenError(parsed.error) }, 400)
          : c.json({ error: "invalid_request" }, 400),
    };
  }
  return { ok: true, data: parsed.data };
}
