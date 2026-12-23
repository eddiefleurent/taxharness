import { createZipBudget, DocumentImportError, ZipSafetyError } from "../parsers/index.js";
import {
  estimatePagesAsync,
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_PAGES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
  PdfPageCountError,
} from "../security/index.js";
import { hasEncryptDictionary } from "../security/pdf-preflight.js";
import { unlockLocalPdf } from "../security/pdf-unlock.js";
import { isPriorYear1040Text, type PriorYearReturnSummary, parsePriorYear1040Text } from "../tax/index.js";
import { type NativePdfDocument, openNativePdf } from "./native-pdf/native-pdf-pages.js";
import { expandDocuments, importStructuredDocument, type StructuredImportSink } from "./structured-import.js";
import { type IngestDocument, IngestPageLimitError, type IngestPipelineDeps, MissingOpenRouterKeyError } from "./types.js";

export interface PreparedDocument {
  doc: IngestDocument;
  documentIndex: number;
  pages: string[];
  physicalPageNumbers?: number[];
  nativePdf?: NativePdfDocument;
  priorReturnSummary?: PriorYearReturnSummary;
}

type StagedDocument =
  | { kind: "prior"; prepared: PreparedDocument }
  | { kind: "pdf"; doc: IngestDocument; documentIndex: number; open: () => Promise<PreparedDocument> };

export async function stageDocuments(
  documents: IngestDocument[],
  deps: IngestPipelineDeps,
  structured: StructuredImportSink,
): Promise<StagedDocument[]> {
  const maxPages = deps.maxPages ?? INGEST_MAX_PAGES;
  const maxUnpackedZipFiles = deps.maxUnpackedZipFiles ?? INGEST_MAX_UNPACKED_ZIP_FILES;
  const maxUnpackedZipBytes = deps.maxUnpackedZipBytes ?? INGEST_MAX_UNPACKED_ZIP_BYTES;
  const rowBudget = { max: deps.maxStructuredRows ?? INGEST_MAX_STRUCTURED_ROWS, used: 0 };
  const zipBudget = createZipBudget(maxUnpackedZipFiles, maxUnpackedZipBytes);
  const pending: Array<{ doc: IngestDocument; documentIndex: number; bytes: Uint8Array; estimatedPages: number }> = [];
  let pendingBytes = 0;
  let rawPages = 0;
  let splitPages = 0;
  let documentIndex = 0;
  let completed = 0;

  function converted(index: number, startedAtMs: number, kind: "structured" | "pdf" | "text", pages: number) {
    deps.trace?.({
      name: "conversion",
      documentKey: `doc:${index}`,
      startedAtMs,
      endedAtMs: Date.now(),
      attributes: {
        "openinference.span.kind": "TOOL",
        "taxharness.document.index": index,
        "taxharness.document.kind": kind,
        "taxharness.document.pages": pages,
      },
    });
    deps.onProgress?.({ stage: "preparing", completed: ++completed });
  }

  for await (const doc of expandDocuments(documents, zipBudget, structured.importWarnings)) {
    deps.signal?.throwIfAborted();
    documentIndex++;
    const startedAt = Date.now();
    if (await importStructuredDocument(doc, documentIndex, structured, rowBudget, zipBudget)) {
      converted(documentIndex, startedAt, "structured", 0);
      continue;
    }

    let bytes = typeof doc.content === "string" ? new TextEncoder().encode(doc.content) : doc.content;
    pendingBytes += bytes.byteLength;
    if (pending.length + 1 > maxUnpackedZipFiles || pendingBytes > maxUnpackedZipBytes) {
      throw new ZipSafetyError("Expanded documents exceed the request size or file count limit");
    }
    if (doc.mimeType === "application/pdf" && hasEncryptDictionary(bytes)) {
      if (bytes.byteLength > INGEST_MAX_FILE_BYTES) throw new PdfPageCountError("too_large");
      const unlocked = await unlockLocalPdf(bytes, async () => null, INGEST_MAX_FILE_BYTES, deps.signal, maxPages);
      deps.signal?.throwIfAborted();
      if (unlocked.kind === "unlocked") bytes = unlocked.bytes;
      else if (unlocked.kind !== "plain") throw new PdfPageCountError("encrypted");
    }
    const estimatedPages = await estimatePagesAsync(doc.filename, bytes, maxPages - rawPages);
    rawPages += estimatedPages;
    if (rawPages > maxPages) throw new IngestPageLimitError(maxPages);
    pending.push({ doc, documentIndex, bytes, estimatedPages });
  }

  const hasAiKeys = Boolean(deps.decisionsConfig.apiKey && deps.extractorConfig.apiKey);
  const requireAiKeys = () => {
    if (!hasAiKeys) {
      throw new MissingOpenRouterKeyError("OpenRouter API key required for PDF and text extraction");
    }
  };

  const staged: StagedDocument[] = [];
  for (const entry of pending) {
    deps.signal?.throwIfAborted();
    const { doc, documentIndex: docIndex, estimatedPages } = entry;
    if (doc.mimeType === "application/pdf") {
      requireAiKeys();
      staged.push({
        kind: "pdf",
        doc,
        documentIndex: docIndex,
        open: async () => {
          const bytes = entry.bytes;
          entry.bytes = new Uint8Array(0);
          deps.signal?.throwIfAborted();
          const startedAt = Date.now();
          const nativePdf = await openNativePdf(bytes, maxPages - rawPages + estimatedPages);
          try {
            rawPages += Math.max(0, nativePdf.pageCount - estimatedPages);
            splitPages += nativePdf.pageCount;
            if (splitPages > maxPages) throw new IngestPageLimitError(maxPages);
            const pages = Array.from({ length: nativePdf.pageCount }, () => "");
            converted(docIndex, startedAt, "pdf", pages.length);
            return { doc, documentIndex: docIndex, pages, nativePdf, physicalPageNumbers: pages.map((_, index) => index + 1) };
          } catch (error) {
            nativePdf.close?.();
            throw error;
          }
        },
      });
      continue;
    }
    entry.bytes = new Uint8Array(0);
    if (doc.mimeType === "text/markdown") {
      const startedAt = Date.now();
      const text = typeof doc.content === "string" ? doc.content : new TextDecoder().decode(doc.content);
      if (isPriorYear1040Text(text)) {
        const parsedPrior = parsePriorYear1040Text(text);
        if (
          parsedPrior.ok &&
          structured.taxYear !== undefined &&
          parsedPrior.summary.priorTaxYear !== undefined &&
          parsedPrior.summary.priorTaxYear < structured.taxYear
        ) {
          converted(docIndex, startedAt, "text", 0);
          staged.push({ kind: "prior", prepared: { doc, documentIndex: docIndex, pages: [], priorReturnSummary: parsedPrior.summary } });
          continue;
        }
      }
      throw new DocumentImportError(
        "unsupported_text_document: plain-text and Markdown uploads are only accepted as a prior-year Form 1040; upload the tax document as a PDF instead",
      );
    }
    throw new DocumentImportError(`unsupported_document_type: ${doc.mimeType} cannot be ingested`);
  }

  return staged;
}
