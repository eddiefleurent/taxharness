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
import { type IngestDocument, IngestPageLimitError, type IngestPipelineDeps } from "./types.js";

interface PreparedDocument {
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

  function converted() {
    deps.onProgress?.({ stage: "preparing", completed: ++completed });
  }
  for await (const doc of expandDocuments(documents, zipBudget, structured.importWarnings)) {
    deps.signal?.throwIfAborted();
    documentIndex++;

    if (await importStructuredDocument(doc, documentIndex, structured, rowBudget, zipBudget)) {
      converted();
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

  const staged: StagedDocument[] = [];
  for (const entry of pending) {
    deps.signal?.throwIfAborted();
    const { doc, documentIndex: docIndex, estimatedPages } = entry;
    if (doc.mimeType === "application/pdf") {
      staged.push({
        kind: "pdf",
        doc,
        documentIndex: docIndex,
        open: async () => {
          const bytes = entry.bytes;
          entry.bytes = new Uint8Array(0);
          deps.signal?.throwIfAborted();

          const nativePdf = await openNativePdf(bytes, maxPages - rawPages + estimatedPages);
          try {
            rawPages += Math.max(0, nativePdf.pageCount - estimatedPages);
            splitPages += nativePdf.pageCount;
            if (splitPages > maxPages) throw new IngestPageLimitError(maxPages);
            const pages = Array.from({ length: nativePdf.pageCount }, () => "");
            converted();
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
      const text = typeof doc.content === "string" ? doc.content : new TextDecoder().decode(doc.content);
      if (isPriorYear1040Text(text)) {
        const parsedPrior = parsePriorYear1040Text(text);
        if (
          parsedPrior.ok &&
          structured.taxYear !== undefined &&
          parsedPrior.summary.priorTaxYear !== undefined &&
          parsedPrior.summary.priorTaxYear < structured.taxYear
        ) {
          converted();
          staged.push({ kind: "prior", prepared: { doc, documentIndex: docIndex, pages: [], priorReturnSummary: parsedPrior.summary } });
          continue;
        }
      }
      throw new DocumentImportError(
        "unsupported_text_document: plain-text and Markdown uploads are only accepted as a prior-year Form 1040; use a structured export or an MCP agent instead",
      );
    }
    throw new DocumentImportError(`unsupported_document_type: ${doc.mimeType} cannot be ingested`);
  }

  return staged;
}
