import type { IncomeIdentities, PriorYearCarryforward } from "../parsers/index.js";
import type {
  CapitalAcquisition,
  CapitalLot,
  FilingStatus,
  Form1099Div,
  Form1099Int,
  TaxReturnInputDraft,
  TaxYear,
} from "../tax/core/schemas.js";
import type { FileIntakeSourceKind, FileIntakeTelemetry, StructuredFileIntakeStats } from "./dedupe-intake-stats.js";
import type { StructuredSource } from "./import-reconcile.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import type { IngestPipelineResult, PageAuditRecord, PdfSource } from "./types.js";

export type { FileIntakeSourceKind, FileIntakeTelemetry, StructuredFileIntakeStats } from "./dedupe-intake-stats.js";

export function createStructuredIngestSink(input: {
  taxYear: TaxYear;
  filingStatus?: FilingStatus;
  importWarnings: IngestPipelineResult["importWarnings"];
  sources: WeakMap<object, StructuredSource>;
  pdfSources: WeakMap<object, PdfSource>;
  lifecycles: RecordLifecycles;
  accountIds: WeakMap<object, string>;
}): {
  capitalLots: CapitalLot[];
  capitalAcquisitions: CapitalAcquisition[];
  structured1099Ints: Form1099Int[];
  structured1099Divs: Form1099Div[];
  importWarnings: IngestPipelineResult["importWarnings"];
  txfRecordCounts: Map<string, number>;
  duplicatesDropped: number;
  sources: WeakMap<object, StructuredSource>;
  pdfSources: WeakMap<object, PdfSource>;
  lifecycles: RecordLifecycles;
  pdfIncomeIdentities: IncomeIdentities;
  tabularIncomeIdentities: IncomeIdentities;
  carryforwardTaxInput: Partial<TaxReturnInputDraft>;
  carryforwards: PriorYearCarryforward[];
  carryforwardKeys: Set<string>;
  taxYear: TaxYear;
  filingStatus?: FilingStatus;
  accountIds: WeakMap<object, string>;
  brokerIdentities: WeakMap<object, string>;
  fileStats: Map<string, StructuredFileIntakeStats>;
} {
  return {
    capitalLots: [],
    capitalAcquisitions: [],
    structured1099Ints: [],
    structured1099Divs: [],
    importWarnings: input.importWarnings,
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    sources: input.sources,
    pdfSources: input.pdfSources,
    lifecycles: input.lifecycles,
    pdfIncomeIdentities: new WeakMap(),
    tabularIncomeIdentities: new WeakMap(),
    carryforwardTaxInput: {},
    carryforwards: [],
    carryforwardKeys: new Set<string>(),
    taxYear: input.taxYear,
    ...(input.filingStatus !== undefined ? { filingStatus: input.filingStatus } : {}),
    accountIds: input.accountIds,
    brokerIdentities: new WeakMap<object, string>(),
    fileStats: new Map<string, StructuredFileIntakeStats>(),
  };
}
export interface ClassifiedIntakeFailure {
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
}

const FAILURE_CATALOG: Readonly<Record<string, { message: string; retryable: boolean }>> = {
  encrypted_pdf: { message: "PDF is password-protected. Print it to an unlocked PDF or use a broker CSV export.", retryable: false },
  unreadable_pdf: { message: "PDF could not be read. Re-export a clean copy or enter the amounts manually.", retryable: false },
  unsupported_xfa_pdf: {
    message: "Dynamic XFA PDF is not supported. Print or save it as a static PDF and upload again.",
    retryable: false,
  },
  unsupported_file_type: { message: "Unsupported file type. Upload PDF, CSV, TXF, Excel, ZIP, text, or JSON files.", retryable: false },
  payload_too_large: { message: "File exceeds the upload size limit. Compress or split it, then upload again.", retryable: false },
  too_many_pages: { message: "Document exceeds the page limit. Split it into smaller batches and retry.", retryable: false },
  too_many_rows: { message: "Spreadsheet or CSV exceeds the row limit. Split it into smaller exports and retry.", retryable: false },
  zip_unsafe: { message: "ZIP archive could not be unpacked safely. Extract files locally and upload individually.", retryable: false },
  invalid_document: { message: "Document could not be parsed. Verify the file is not blank or corrupted.", retryable: false },
};

export function classifyIntakeFailure(code: string | null | undefined): ClassifiedIntakeFailure {
  const normalized = code?.trim() || "error";
  const entry = Object.hasOwn(FAILURE_CATALOG, normalized) ? FAILURE_CATALOG[normalized] : undefined;
  if (entry) {
    return { errorCode: normalized, errorMessage: entry.message, retryable: entry.retryable };
  }
  return { errorCode: "error", errorMessage: "Extraction failed for this file. Retry or enter the amounts manually.", retryable: true };
}

export function buildFileIntakeTelemetry(input: {
  audit: readonly PageAuditRecord[];
  structuredStats?: ReadonlyMap<string, StructuredFileIntakeStats>;
  filenames?: readonly string[];
  duplicatesByFilename?: ReadonlyMap<string, number>;
}): FileIntakeTelemetry[] {
  const orderedNames: string[] = [];
  const seen = new Set<string>();
  const register = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  };
  for (const record of input.audit) register(record.filename);
  if (input.structuredStats) {
    for (const name of input.structuredStats.keys()) register(name);
  }
  if (input.filenames) {
    for (const name of input.filenames) register(name);
  }

  const auditByFile = new Map<string, PageAuditRecord[]>();
  for (const record of input.audit) {
    const list = auditByFile.get(record.filename) ?? [];
    list.push(record);
    auditByFile.set(record.filename, list);
  }

  const out: FileIntakeTelemetry[] = [];
  for (const filename of orderedNames) {
    const structured = input.structuredStats?.get(filename);
    const pages = auditByFile.get(filename) ?? [];
    const extraDupes = input.duplicatesByFilename?.get(filename) ?? 0;

    if (structured && pages.length === 0) {
      const duplicateSuppressedCount = structured.duplicateSuppressedCount + extraDupes;
      const sourceKind: FileIntakeSourceKind = structured.recordCount === 0 && duplicateSuppressedCount > 0 ? "skipped" : "deterministic";
      out.push({
        filename,
        sourceKind,
        pageCount: 0,
        extractedPages: 0,
        recordCount: structured.recordCount,
        duplicateSuppressedCount,
        unreadPages: [],
        forms: [...structured.forms],
      });
      continue;
    }

    if (pages.length === 0) {
      out.push({
        filename,
        sourceKind: "deterministic",
        pageCount: 0,
        extractedPages: 0,
        recordCount: 0,
        duplicateSuppressedCount: extraDupes,
        unreadPages: [],
        forms: [],
      });
      continue;
    }

    let extractedPages = 0;
    let recordCount = structured?.recordCount ?? 0;
    let skippedPages = 0;
    let failedPages = 0;
    let firstFailureCode: string | undefined;
    let allPriorDeterministic = true;
    const unreadSet = new Set<number>();
    const forms = new Set<string>(structured ? [...structured.forms] : []);

    for (const page of pages) {
      if (page.recordsExtracted > 0) {
        extractedPages += 1;
        recordCount += page.recordsExtracted;
      }
      if (page.skippedAsNoise) skippedPages += 1;
      if (page.skipReason !== "prior_year_1040") allPriorDeterministic = false;
      if (page.extractionFailure) {
        failedPages += 1;
        if (!firstFailureCode) firstFailureCode = page.extractionFailure;
      }
      if (page.extractionFailure || page.needsHumanReview) {
        unreadSet.add(page.pageIndex + 1);
      }
      const form = page.triage.formType;
      if (form !== "noise" && form !== "tax_data") forms.add(form);
      else if (page.skipReason === "prior_year_1040") forms.add("prior_year_1040");
    }

    const unreadPages = [...unreadSet].sort((a, b) => a - b);
    const duplicateSuppressedCount = (structured?.duplicateSuppressedCount ?? 0) + extraDupes;

    let sourceKind: FileIntakeSourceKind;
    let failure: ClassifiedIntakeFailure | undefined;
    if (failedPages === pages.length && recordCount === 0) {
      sourceKind = "error";
      failure = classifyIntakeFailure(firstFailureCode);
    } else if (allPriorDeterministic) {
      sourceKind = "deterministic";
    } else if (skippedPages === pages.length && recordCount === 0 && unreadPages.length === 0) {
      sourceKind = "skipped";
    } else {
      sourceKind = "transcribed_pdf";
    }

    out.push({
      filename,
      sourceKind,
      pageCount: pages.length,
      extractedPages,
      recordCount,
      duplicateSuppressedCount,
      unreadPages,
      forms: [...forms],
      ...(failure ? { errorCode: failure.errorCode, errorMessage: failure.errorMessage, retryable: failure.retryable } : {}),
    });
  }

  return out;
}
