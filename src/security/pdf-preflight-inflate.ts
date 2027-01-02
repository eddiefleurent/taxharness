import type * as PdfLib from "pdf-lib";
import { isAsciiLetter, matchesAt, readPdfName, SLASH, skipWsAndComments } from "./pdf-preflight-lexer.js";
import { decodeStreamFilters, type StreamSpan, validateImageFilterNames } from "./pdf-preflight-streams.js";

const PDF_HEADER_BYTES = Uint8Array.from("%PDF-", (ch) => ch.charCodeAt(0));
const PDF_HEADER_SEARCH_LIMIT = 1024;

export const INGEST_MAX_PDF_STREAM_BYTES = 16 * 1024 * 1024;
export const INGEST_MAX_PDF_INFLATED_BYTES = 64 * 1024 * 1024;
export const INGEST_MAX_PDF_FILTER_STAGES = 4;

export type PdfPageCountErrorReason = "unreadable" | "encrypted" | "too_large" | "too_complex" | "unsupported_xfa";

export class PdfPageCountError extends Error {
  constructor(readonly reason: PdfPageCountErrorReason) {
    super(`pdf_page_count_${reason}`);
  }
}

type PdfFilterLib = Pick<typeof PdfLib, "PDFArray" | "PDFName">;

function readRawStreamFlateFilters(pdfLib: PdfFilterLib, stm: PdfLib.PDFRawStream): string[] {
  const { PDFArray, PDFName } = pdfLib;
  const filter = stm.dict.lookup(PDFName.of("Filter"));
  if (filter === undefined) return [];
  const decodeFlateName = (entry: unknown): string => {
    if (!(entry instanceof PDFName)) throw new PdfPageCountError("too_complex");
    const name = entry.decodeText();
    if (name !== "FlateDecode" && name !== "Fl") throw new PdfPageCountError("too_complex");
    return name;
  };
  if (filter instanceof PDFName) return [decodeFlateName(filter)];
  if (filter instanceof PDFArray) {
    if (filter.size() > INGEST_MAX_PDF_FILTER_STAGES) throw new PdfPageCountError("too_complex");
    return Array.from({ length: filter.size() }, (_, i) => decodeFlateName(filter.lookup(i)));
  }
  throw new PdfPageCountError("too_complex");
}

export async function assertBoundedRawStreamInflation(
  pdfLib: PdfFilterLib,
  stm: PdfLib.PDFRawStream,
  remainingBudget: number,
): Promise<number> {
  const filters = readRawStreamFlateFilters(pdfLib, stm);
  const result = await decodeStreamFilters("ObjStm", stm.contents, filters, INGEST_MAX_PDF_STREAM_BYTES, remainingBudget);
  if (result.kind !== "ok") throw new PdfPageCountError(result.kind);
  return result.bytes;
}

export async function inflateSpans(
  bytes: Uint8Array,
  spans: readonly StreamSpan[],
  unreadableReason: () => PdfPageCountErrorReason,
  throwTooComplex: () => never,
  loadPdfLib: () => Promise<typeof PdfLib>,
): Promise<void> {
  let total = 0;
  let loaded: PdfLib.PDFDocument | undefined;
  for (const span of [...spans].sort((a, b) => Number(Boolean(a.filterRef)) - Number(Boolean(b.filterRef)))) {
    if (span.filterRef) {
      const { PDFArray, PDFDocument, PDFName, PDFRef } = await loadPdfLib();
      try {
        loaded ??= await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true });
      } catch {
        throw new PdfPageCountError(unreadableReason());
      }
      const [object, generation] = span.filterRef.split(" ").map(Number);
      if (object === undefined || generation === undefined) throwTooComplex();
      const resolved = loaded.context.lookup(PDFRef.of(object, generation));
      const filters: string[] = [];
      if (resolved instanceof PDFName) filters.push(resolved.decodeText());
      else if (resolved instanceof PDFArray) {
        if (resolved.size() > INGEST_MAX_PDF_FILTER_STAGES) throwTooComplex();
        for (let i = 0; i < resolved.size(); i++) {
          const entry = resolved.lookup(i);
          if (!(entry instanceof PDFName)) throwTooComplex();
          filters.push(entry.decodeText());
        }
      } else throwTooComplex();
      span.filters = validateImageFilterNames(filters, INGEST_MAX_PDF_FILTER_STAGES, throwTooComplex);
    }
    const body = bytes.subarray(span.start, span.end);
    const remaining = INGEST_MAX_PDF_INFLATED_BYTES - total;
    const limit = span.kind === "Image" ? 32 * 1024 * 1024 : INGEST_MAX_PDF_STREAM_BYTES;
    const result = await decodeStreamFilters(span.kind, body, span.filters, limit, remaining, false, span.decodeParms);
    if (result.kind !== "ok") throw new PdfPageCountError(result.kind === "unreadable" ? unreadableReason() : result.kind);
    total += result.bytes;
    if (total > INGEST_MAX_PDF_INFLATED_BYTES) throw new PdfPageCountError("too_large");
  }
}

export function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, PDF_HEADER_SEARCH_LIMIT) - PDF_HEADER_BYTES.length;
  for (let i = 0; i <= limit; i++) if (matchesAt(bytes, i, PDF_HEADER_BYTES)) return true;
  return false;
}

export function hasEncryptDictionary(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === SLASH && readPdfName(bytes, i)?.name === "Encrypt") return true;
  return false;
}

export function typeValueScanner(bytes: Uint8Array) {
  const budget = { remaining: bytes.length * 2 + 65536 };
  return (from: number, limit = bytes.length): number => {
    const cursor = skipWsAndComments(bytes, from, limit, budget);
    if (budget.remaining <= 0) throw new PdfPageCountError("too_complex");
    return cursor;
  };
}

export function countPdfPageObjects(bytes: Uint8Array): number {
  const valueAfter = typeValueScanner(bytes);
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== SLASH) continue;
    const key = readPdfName(bytes, i);
    if (key?.name !== "Type") continue;
    const cursor = valueAfter(key.end);
    if (bytes[cursor] !== SLASH) continue;
    const val = readPdfName(bytes, cursor);
    if (val?.name === "Page") {
      const after = bytes[val.end];
      if (after === undefined || !isAsciiLetter(after)) count++;
      i = val.end - 1;
    }
  }
  return count;
}
