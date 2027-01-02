import {
  createZipBudget,
  DocumentImportError,
  documentMimeType,
  type IngestMimeType,
  type RowBudget,
  unpackZipForIngest,
  type ZipBudget,
  ZipSafetyError,
} from "../../parsers/index.js";
import { assertCapitalLotLimit } from "../../pipeline/capital-lot-limit.js";
import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import type { StructuredImportSink } from "../../pipeline/structured-import.js";
import { importStructuredDocument } from "../../pipeline/structured-import.js";
import type { IngestDocument, IngestPipelineResult, IngestProgress, PdfSource, PipelineMimeType } from "../../pipeline/types.js";
import {
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_TOTAL_BYTES,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
} from "../../security/pdf-preflight.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { isPriorYear1040Text } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { calculateReturnAsync } from "../shared/cold-load.js";
import { hasLocalIngestCandidateBatch, isStructuredFileName, isZipFileName } from "./local-ingest-files.js";

export const MAX_LOCAL_STRUCTURED_ROWS = INGEST_MAX_STRUCTURED_ROWS;
export const MAX_LOCAL_FILE_BYTES = INGEST_MAX_FILE_BYTES;
export const MAX_LOCAL_TOTAL_BYTES = INGEST_MAX_TOTAL_BYTES;
const MAX_LOCAL_FILE_MB = Math.round(MAX_LOCAL_FILE_BYTES / (1024 * 1024));
const MAX_LOCAL_TOTAL_MB = Math.round(MAX_LOCAL_TOTAL_BYTES / (1024 * 1024));

interface LocalIngestData {
  taxInput: TaxReturnInputDraft;
  result: TaxCalculationResult;
  audit: IngestPipelineResult["audit"];
  recordSources: IngestPipelineResult["recordSources"];
  importWarnings: IngestPipelineResult["importWarnings"];
  fileIntake?: IngestPipelineResult["fileIntake"];
  totalCostUsd: number;
  priorReturnSummary?: IngestPipelineResult["priorReturnSummary"];
}

type LocalIngestOutcome = { kind: "local"; data: LocalIngestData } | { kind: "requires_server" };

function mimeForStructuredName(filename: string): IngestMimeType | "application/json" | undefined {
  if (/\.json$/i.test(filename.trim())) return "application/json";
  return documentMimeType(filename);
}

function structuredDocument(
  filename: string,
  mimeType: Exclude<PipelineMimeType, "application/zip">,
  content: Uint8Array,
  uploadIndex: number,
): IngestDocument {
  if (mimeType === "application/x-txf") return { filename, mimeType, content, uploadIndex };
  return { filename, content, mimeType, uploadIndex };
}

function indexSources(records: readonly object[], sources: WeakMap<object, PdfSource>): Partial<Record<number, PdfSource>> {
  const entries: [number, PdfSource][] = [];
  for (const [index, record] of records.entries()) {
    const source = sources.get(record);
    if (source) entries.push([index, source]);
  }
  return Object.fromEntries(entries);
}

export async function expandLocalStructuredFiles(
  files: readonly File[],
  signal?: AbortSignal,
  zipBudget?: ZipBudget,
  importWarnings?: IngestPipelineResult["importWarnings"],
): Promise<IngestDocument[] | null> {
  if (!hasLocalIngestCandidateBatch(files)) return null;
  const budget = zipBudget ?? createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);
  const expanded: IngestDocument[] = [];
  const batchWarnings: IngestPipelineResult["importWarnings"] = [];
  let totalBytes = 0;
  let expandedBytes = 0;
  for (const [uploadIndex, file] of files.entries()) {
    signal?.throwIfAborted();
    if (file.size > MAX_LOCAL_FILE_BYTES) {
      throw new DocumentImportError(`${file.name} is larger than the ${MAX_LOCAL_FILE_MB} MB structured import limit.`);
    }
    totalBytes += file.size;
    if (totalBytes > MAX_LOCAL_TOTAL_BYTES) {
      throw new DocumentImportError(`The structured upload is larger than the ${MAX_LOCAL_TOTAL_MB} MB batch limit.`);
    }
    if (isZipFileName(file.name)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      signal?.throwIfAborted();
      const unpacked = await unpackZipForIngest(bytes, file.name, isPriorYear1040Text, budget);
      batchWarnings.push(...unpacked.warnings);
      if (unpacked.files.length === 0) throw new DocumentImportError("ZIP contains no supported documents");
      for (const member of unpacked.files) {
        if (member.kind === "prior_year_1040" || !isStructuredFileName(member.filename)) return null;
        const mimeType = mimeForStructuredName(member.filename);
        if (!mimeType || mimeType === "application/zip") return null;
        expandedBytes += member.content.byteLength;
        if (expanded.length + 1 > budget.maxEntries || expandedBytes > budget.maxTotalBytes) {
          throw new ZipSafetyError("ZIP exceeds the cumulative unpacked file or size limit");
        }
        expanded.push(structuredDocument(member.filename, mimeType, member.content, uploadIndex));
      }
      continue;
    }
    const mimeType = mimeForStructuredName(file.name);
    if (!mimeType || mimeType === "application/zip") return null;
    const content = new Uint8Array(await file.arrayBuffer());
    expandedBytes += content.byteLength;
    if (expanded.length + 1 > budget.maxEntries || expandedBytes > budget.maxTotalBytes) {
      throw new ZipSafetyError("Expanded files exceed the cumulative unpacked file or size limit");
    }
    expanded.push(structuredDocument(file.name, mimeType, content, uploadIndex));
  }
  importWarnings?.push(...batchWarnings);
  return expanded;
}

export async function classifyBatchForLocalIngest(files: readonly File[], signal?: AbortSignal): Promise<"local" | "requires_server"> {
  if (!hasLocalIngestCandidateBatch(files)) return "requires_server";
  if (!files.some((file) => isZipFileName(file.name))) return "local";
  try {
    const expanded = await expandLocalStructuredFiles(files, signal);
    return expanded && expanded.length > 0 ? "local" : "requires_server";
  } catch {
    return "requires_server";
  }
}

export async function runLocalDeterministicIngest(
  files: readonly File[],
  options: ReturnOptions,
  signal?: AbortSignal,
  onProgress?: (progress: IngestProgress) => void,
): Promise<LocalIngestOutcome> {
  const zipBudget = createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);
  const zipWarnings: IngestPipelineResult["importWarnings"] = [];
  const expanded = await expandLocalStructuredFiles(files, signal, zipBudget, zipWarnings);
  if (!expanded || expanded.length === 0) return { kind: "requires_server" };

  const total = expanded.length;
  const pdfSources = new WeakMap<object, PdfSource>();
  const sink: StructuredImportSink = {
    capitalLots: [],
    capitalAcquisitions: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    importWarnings: [...zipWarnings],
    tabularIncomeIdentities: new WeakMap(),
    sources: new WeakMap(),
    sourceFormats: new WeakMap(),
    pdfSources,
    carryforwardTaxInput: {},
    carryforwards: [],
    carryforwardKeys: new Set<string>(),
    taxYear: options.taxYear,
    filingStatus: options.filingStatus,
    brokerIdentities: new WeakMap<object, string>(),
    fileStats: new Map(),
  };
  const rowBudget: RowBudget = { max: MAX_LOCAL_STRUCTURED_ROWS, used: 0 };
  let documentIndex = 0;
  let prepared = 0;
  for (const doc of expanded) {
    signal?.throwIfAborted();
    documentIndex++;
    if (!(await importStructuredDocument(doc, documentIndex, sink, rowBudget, zipBudget))) return { kind: "requires_server" };
    prepared++;
    onProgress?.({ stage: "preparing", completed: prepared, total });
  }
  signal?.throwIfAborted();
  onProgress?.({ stage: "reading", completed: total, total });
  sink.importWarnings.push(
    ...crossFormatDuplicateWarnings({
      pdfInts: [],
      pdfDivs: [],
      pdfLots: [],
      structuredInts: sink.structured1099Ints,
      structuredDivs: sink.structured1099Divs,
      structuredLots: sink.capitalLots,
      brokerIdentities: sink.brokerIdentities,
      pdfLabel: () => "a PDF import",
      structuredLabel: (record) => sink.sources?.get(record)?.filename ?? "a structured import",
      structuredFormat: (record) => sink.sourceFormats?.get(record),
    }),
  );

  assertCapitalLotLimit(sink.capitalLots);
  assertCapitalLotLimit(sink.capitalAcquisitions ?? []);
  const incomingCarryforward = sink.carryforwardTaxInput ?? {};
  const { spouseForm8606: _nonJointSpouseBasis, ...nonJointCarryforward } = incomingCarryforward;
  const carryforwardFields = options.filingStatus === "mfj" ? incomingCarryforward : nonJointCarryforward;
  const taxInput = TaxReturnInputSchema.parse({
    ...carryforwardFields,
    taxYear: options.taxYear,
    filingStatus: options.filingStatus,
    roundingMode: options.roundingMode,
    state: options.state,
    ...(options.filingStatus === "mfj" && options.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
    w2s: [],
    form1099Ints: sink.structured1099Ints,
    form1099Divs: sink.structured1099Divs,
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    capitalLots: sink.capitalLots,
    capitalAcquisitions: sink.capitalAcquisitions,
  });
  const result = await calculateReturnAsync(taxInput);
  signal?.throwIfAborted();

  const fileIntake = Array.from(sink.fileStats?.values() ?? [], (entry) => ({
    filename: entry.filename,
    sourceKind: entry.recordCount === 0 && entry.duplicateSuppressedCount > 0 ? ("skipped" as const) : ("deterministic" as const),
    pageCount: 0,
    extractedPages: 0,
    recordCount: entry.recordCount,
    duplicateSuppressedCount: entry.duplicateSuppressedCount,
    unreadPages: [],
    forms: [...entry.forms],
  }));

  return {
    kind: "local",
    data: {
      taxInput,
      result,
      audit: [],
      recordSources: {
        w2s: {},
        form1099Ints: indexSources(sink.structured1099Ints, pdfSources),
        form1099Divs: indexSources(sink.structured1099Divs, pdfSources),
        capitalLots: indexSources(sink.capitalLots, pdfSources),
      },
      importWarnings: sink.importWarnings,
      fileIntake,
      totalCostUsd: 0,
    },
  };
}
