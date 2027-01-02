export { DOCUMENT_TYPES, documentMimeType, type IngestMimeType, PAGE_BREAK_PATTERN } from "../security/document-format.js";
export { parseFiled1040Amount, parseFiled1040LinesFromText } from "../tax/filed-1040-text.js";
export { canonicalExecutionTimestamp } from "./acquisition-csv.js";
export {
  type BrokerDialect,
  type CapitalCsvResult,
  detectBrokerDialect,
  isCapitalHeaderRow,
  parseBrokerCsv,
  parseCapitalCsv,
  type ReadCsvOptions,
  readCsv,
} from "./broker-csv.js";
export {
  buildCarryforwardFromReturn,
  CARRYFORWARD_SCHEMA_VERSION,
  CarryforwardImportError,
  type CarryforwardParseResult,
  carryforwardConflictFields,
  computeSafeHarbor,
  type MergeCarryforwardOptions,
  mergeCarryforwardIntoTaxInput,
  type PriorYearCarryforward,
  parsePriorYearCarryforward,
  type SafeHarborSummary,
  SUPPORTED_CARRYFORWARD_SCHEMA_VERSIONS,
  totalCapitalLossCarryforwardCents,
} from "./carryforward.js";
export {
  type CarryforwardHydrationExtras,
  extractScalarsFromLedger,
  extractVintagesFromLedger,
  type ForeignTaxVintageDraft,
  parseCarryforwardJsonExtras,
  REJECTED_LEDGER_WARNING,
  REJECTED_VINTAGES_WARNING,
  rejectedExtrasWarnings,
  stripCarryforwardExtras,
} from "./carryforward-schemas.js";
export { type ExcelImportResult, parseExcel1099, WorkbookError } from "./excel.js";
export { type IncomeIdentities, type IncomeIdentity, incomeIdentity } from "./income-identity.js";
export { type LayoutMode, reconstructLayoutPages } from "./pdf-layout-grid.js";
export { type PdfTextPagesLimits, pdfTextPages } from "./pdf-text-pages.js";
export {
  countLines,
  createRowBudget,
  DEFAULT_PARSER_BOUNDS,
  IngestRowLimitError,
  type ParserBounds,
  ParserLimitError,
  type RowBudget,
  resolveParserBounds,
  spendRows,
} from "./row-limit.js";
export { type ParseTxfOptions, parseTxf, type TxfReferenceProfile } from "./txf.js";
export {
  createZipBudget,
  DEFAULT_ZIP_LIMITS,
  inspectZipEntries,
  isSupportedArchiveEntryName,
  isSupportedDocumentName,
  isZipEntryName,
  MAX_ZIP_NESTING_DEPTH,
  type SkippedZipEntry,
  type UnpackedFile,
  type UnpackedZipResult,
  unpackZip,
  unpackZipWithSkipped,
  type ZipBudget,
  type ZipEntryInfo,
  type ZipLimits,
  ZipSafetyError,
  type ZipSkipReason,
  zipContainsEntry,
} from "./zip.js";
export {
  type ClassifiedZipArchive,
  type ClassifiedZipMember,
  type ExpandedZipArchive,
  type ExpandedZipMember,
  formatSkippedZipTextWarning,
  formatSkippedZipWarning,
  unpackZipForIngest,
  unpackZipRecursive,
  type ZipWarning,
} from "./zip-archive.js";

export class DocumentImportError extends Error {
  override name = "DocumentImportError";
}
export {
  BROKER_DISPLAY_NAMES,
  type BrokerExportFormat,
  type BrokerExportIssue,
  type BrokerExportValidation,
  type BrokerValidateOptions,
  brokerFromName,
  VALIDATED_BROKERS,
  type ValidatedBroker,
  validateBrokerCsv,
  validateBrokerRows,
  validateBrokerTxf,
} from "./broker-export-validate.js";
