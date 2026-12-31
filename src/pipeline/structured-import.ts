import type { IncomeIdentities } from "../parsers/index.js";
import {
  countLines,
  createZipBudget,
  DocumentImportError,
  documentMimeType,
  type IngestMimeType,
  IngestRowLimitError,
  type PriorYearCarryforward,
  parseCapitalCsv,
  parseCarryforwardJsonExtras,
  parseExcel1099,
  parsePriorYearCarryforward,
  parseTxf,
  REJECTED_VINTAGES_WARNING,
  type RowBudget,
  spendRows,
  unpackZipForIngest,
  type ZipBudget,
} from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int, TaxReturnInputDraft, TaxYear } from "../tax/core/schemas.js";
import { isPriorYear1040Text } from "../tax/prior-return-summary.js";
import {
  hasVerifiedLotIdentity,
  isMaskedAccountId,
  reconcileTxfLots,
  type SourceFormat,
  type StructuredSource,
  structuredLotKey,
} from "./dedupe.js";
import { recordStructuredFileIntake, type StructuredFileIntakeStats } from "./dedupe-intake-stats.js";
import { pushImportWarning } from "./import-warnings.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import {
  carryforwardWarnings,
  distinctDigestWarning,
  establishedBrokerIdentity,
  mergeCarryforwardExtras,
  reconcileStructuredIncome,
  rememberStructuredDigest,
  type StructuredIncomeSink,
  structuredDigestDrop,
  trackTxfCrossFileMatches,
  unverifiedDigestWarning,
} from "./structured-digest.js";
import type { IngestDocument, IngestPipelineResult, PdfSource, PipelineMimeType } from "./types.js";

export { type SourceFormat, type StructuredSource, structuredLotKey } from "./dedupe.js";

const STRUCTURED_BY_EXTENSION: ReadonlySet<IngestMimeType> = new Set<IngestMimeType>([
  "application/zip",
  "application/x-txf",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
const SPREADSHEET_TYPES: ReadonlySet<PipelineMimeType> = new Set<PipelineMimeType>([
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
const STRUCTURED_IMPORT_TYPES: ReadonlySet<PipelineMimeType> = new Set<PipelineMimeType>([
  "application/json",
  "text/csv",
  "application/x-txf",
  ...SPREADSHEET_TYPES,
]);

const isJsonFilename = (filename: string): boolean => /\.json$/i.test(filename.trim());

function withDocumentType(doc: IngestDocument, mimeType: PipelineMimeType): IngestDocument {
  const { txfReferenceProfile, ...common } = doc;
  return mimeType === "application/x-txf" || mimeType === "application/zip"
    ? { ...common, mimeType, ...(txfReferenceProfile ? { txfReferenceProfile } : {}) }
    : { ...common, mimeType };
}

export async function* expandDocuments(
  documents: IngestDocument[],
  zipBudget?: ZipBudget,
  importWarnings?: IngestPipelineResult["importWarnings"],
): AsyncGenerator<IngestDocument> {
  const budget = zipBudget ?? createZipBudget();
  for (const [inputIndex, doc] of documents.entries()) {
    const uploadIndex = doc.uploadIndex ?? inputIndex;
    if (doc.mimeType === "application/json" || isJsonFilename(doc.filename)) {
      yield { ...withDocumentType(doc, "application/json"), uploadIndex };
      continue;
    }
    const extensionType = documentMimeType(doc.filename);
    const mimeType = extensionType && STRUCTURED_BY_EXTENSION.has(extensionType) ? extensionType : doc.mimeType;
    if (mimeType !== "application/zip") {
      yield STRUCTURED_IMPORT_TYPES.has(mimeType) ? { ...withDocumentType(doc, mimeType), uploadIndex } : withDocumentType(doc, mimeType);
      continue;
    }
    if (typeof doc.content === "string") throw new DocumentImportError("ZIP requires binary content");
    const unpacked = await unpackZipForIngest(doc.content, doc.filename, isPriorYear1040Text, budget);
    const members: IngestDocument[] = [];
    for (const { filename, content, kind } of unpacked.files) {
      const type =
        kind === "prior_year_1040" ? "text/markdown" : isJsonFilename(filename) ? "application/json" : documentMimeType(filename);
      if (type) {
        const memberUploadIndex = kind !== "prior_year_1040" && STRUCTURED_IMPORT_TYPES.has(type) ? uploadIndex : undefined;
        members.push({ ...withDocumentType(doc, type), filename, content, uploadIndex: memberUploadIndex });
      }
    }
    if (members.length === 0) throw new DocumentImportError("ZIP contains no supported documents");
    for (const warning of unpacked.warnings) pushImportWarning(importWarnings, warning.filename, warning.message);
    yield* members;
  }
}

export interface StructuredImportSink extends StructuredIncomeSink {
  capitalLots: CapitalLot[];
  structured1099Ints: Form1099Int[];
  structured1099Divs: Form1099Div[];
  txfRecordCounts: Map<string, number>;
  duplicatesDropped: number;
  importWarnings: IngestPipelineResult["importWarnings"];
  sources?: WeakMap<object, StructuredSource>;
  sourceFormats?: WeakMap<object, SourceFormat>;
  pdfSources?: WeakMap<object, PdfSource>;
  lifecycles?: RecordLifecycles;
  tabularIncomeIdentities?: IncomeIdentities;
  pdfIncomeIdentities?: IncomeIdentities;
  carryforwardTaxInput?: Partial<TaxReturnInputDraft>;
  carryforwards?: PriorYearCarryforward[];
  carryforwardKeys?: Set<string>;
  taxYear?: TaxYear;
  lotKeyCounts?: Map<string, number>;
  structuredDigests?: Map<string, number>;
  structuredDigestIdentities?: Map<string, string>;
  accountIds?: WeakMap<object, string>;
  fileStats?: Map<string, StructuredFileIntakeStats>;
}
const TEXT_ENCODER = new TextEncoder();

export async function contentDigest(content: string | Uint8Array): Promise<string> {
  const bytes =
    typeof content === "string"
      ? TEXT_ENCODER.encode((content.charCodeAt(0) === 0xfeff ? content.slice(1) : content).replace(/\r\n/g, "\n"))
      : content;
  const view =
    bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", view));
  return `${bytes.length}:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function importStructuredDocument(
  doc: IngestDocument,
  documentIndex: number,
  sink: StructuredImportSink,
  rowBudget?: RowBudget,
  zipBudget?: ZipBudget,
): Promise<boolean> {
  const { capitalLots, structured1099Ints, structured1099Divs, importWarnings } = sink;
  const warn = (message: string) => pushImportWarning(importWarnings, doc.filename, message);
  const identify = <T extends { id: string }>(record: T): T => ({ ...record, id: `import-${documentIndex}-${record.id}` });
  const push = <T extends { id: string }>(record: T, target: T[], format: SourceFormat): void => {
    const identified = identify(record);
    sink.sources?.set(identified, { filename: doc.filename, documentIndex, format });
    sink.sourceFormats?.set(identified, format);
    if (doc.uploadIndex !== undefined) sink.pdfSources?.set(identified, { uploadIndex: doc.uploadIndex });
    const identity = sink.tabularIncomeIdentities?.get(record);
    if (identity && (identity.taxYear === undefined || identity.taxYear === sink.taxYear))
      sink.tabularIncomeIdentities?.set(identified, identity);
    target.push(identified);
  };
  const pushFreshLot = (lot: CapitalLot, format: SourceFormat, brokerIdentity?: string): void => {
    lot.id = `import-${documentIndex}-${lot.id}`;
    sink.sources?.set(lot, { filename: doc.filename, documentIndex, format });
    sink.sourceFormats?.set(lot, format);
    if (doc.uploadIndex !== undefined) sink.pdfSources?.set(lot, { uploadIndex: doc.uploadIndex, format });
    if (brokerIdentity !== undefined) sink.brokerIdentities?.set(lot, brokerIdentity);
    capitalLots.push(lot);
  };
  const pushIncome = (ints: readonly Form1099Int[], divs: readonly Form1099Div[], format: SourceFormat): void => {
    const income = reconcileStructuredIncome(ints, divs, format, sink, doc.filename);
    const dropped = ints.length + divs.length - income.ints.length - income.divs.length;
    const forms = [...(income.ints.length > 0 ? ["1099_int"] : []), ...(income.divs.length > 0 ? ["1099_div"] : [])];
    recordStructuredFileIntake(sink.fileStats, doc.filename, {
      recordCount: income.ints.length + income.divs.length,
      duplicateSuppressedCount: Math.max(0, dropped),
      forms,
    });
    for (const form of income.ints) push(form, structured1099Ints, format);
    for (const form of income.divs) push(form, structured1099Divs, format);
  };
  const pushLots = (lots: readonly CapitalLot[], format: SourceFormat, retainDuplicateLots = false, brokerIdentity?: string): void => {
    sink.lotKeyCounts ??= new Map<string, number>();
    const previous = sink.lotKeyCounts;
    if (previous.size === 0) {
      for (const lot of lots) {
        const key = structuredLotKey(lot);
        previous.set(key, (previous.get(key) ?? 0) + 1);
        pushFreshLot(lot, format, brokerIdentity);
      }
      if (lots.length > 0) recordStructuredFileIntake(sink.fileStats, doc.filename, { recordCount: lots.length, forms: ["1099_b"] });
      return;
    }
    const current = new Map<string, number>();
    let dropped = 0;
    let maskedKept = 0;
    let unverifiedKept = 0;
    for (const lot of lots) {
      const key = structuredLotKey(lot);
      const occurrence = current.get(key) ?? 0;
      current.set(key, occurrence + 1);
      const duplicate = occurrence < (previous.get(key) ?? 0);
      if (duplicate) {
        if (!retainDuplicateLots && hasVerifiedLotIdentity(lot)) {
          dropped++;
          continue;
        }
        if (!retainDuplicateLots && isMaskedAccountId(lot.accountId)) maskedKept++;
        else if (!retainDuplicateLots) unverifiedKept++;
      }
      pushFreshLot(lot, format, brokerIdentity);
    }
    for (const [key, count] of current) previous.set(key, Math.max(previous.get(key) ?? 0, count));
    const keptCount = lots.length - dropped;
    recordStructuredFileIntake(sink.fileStats, doc.filename, {
      recordCount: keptCount,
      duplicateSuppressedCount: dropped,
      ...(keptCount > 0 ? { forms: ["1099_b"] } : {}),
    });
    if (maskedKept > 0) {
      warn(
        `${maskedKept} lot(s) in ${doc.filename} match an earlier lot except for a masked account identifier. TaxHarness kept them because a masked identifier cannot establish the same account. Compare the source files before filing.`,
      );
    }
    if (unverifiedKept > 0) {
      warn(
        `${unverifiedKept} lot(s) in ${doc.filename} match an earlier lot but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
      );
    }
    if (dropped === 0) return;
    sink.duplicatesDropped += dropped;
    warn(
      `${dropped} lot(s) in ${doc.filename} duplicate lots from an earlier CSV or spreadsheet and were dropped. Check that the uploaded files do not overlap.`,
    );
  };
  if (doc.mimeType === "application/json" || isJsonFilename(doc.filename)) {
    const input = typeof doc.content === "string" ? doc.content : new TextDecoder().decode(doc.content);
    if (rowBudget) spendRows(rowBudget, countLines(input));
    try {
      const { stripped, extras } = parseCarryforwardJsonExtras(input);
      const parsed = parsePriorYearCarryforward(stripped);
      const dedupKey = JSON.stringify([parsed.carryforward, extras.foreignTaxCreditVintages ?? null, extras.carryoverLedger ?? null]);
      sink.carryforwardKeys ??= new Set<string>();
      if (sink.carryforwardKeys.has(dedupKey)) {
        sink.duplicatesDropped += 1;
        recordStructuredFileIntake(sink.fileStats, doc.filename, { duplicateSuppressedCount: 1 });
        return true;
      }
      sink.carryforwardKeys.add(dedupKey);
      sink.carryforwards ??= [];
      for (const message of carryforwardWarnings(parsed.carryforward, sink.carryforwards[0], sink.taxYear)) warn(message);
      sink.carryforwards.push(parsed.carryforward);
      sink.carryforwardTaxInput = mergeCarryforwardExtras(sink.carryforwardTaxInput ?? {}, parsed.carryforward, extras, sink.taxYear);
      recordStructuredFileIntake(sink.fileStats, doc.filename, { recordCount: 1, forms: ["carryforward"] });
      for (const message of parsed.warnings) warn(message);
      if (extras.rejectedVintages) warn(REJECTED_VINTAGES_WARNING);
    } catch (error) {
      throw new DocumentImportError(error instanceof Error ? error.message : "Invalid carryforward JSON document", { cause: error });
    }
    return true;
  }
  const checkStructuredDigest = (
    rawDigest: string,
    identity: string,
  ): { dropped: boolean; retainDuplicateLots: boolean; digestMatched: boolean } => {
    const isTxf = doc.mimeType === "application/x-txf";
    const recordLabel = isTxf ? "records" : "lots";
    const sourceLabel = isTxf ? "TXF" : "CSV or spreadsheet";
    const seen = structuredDigestDrop(sink, rawDigest, identity);
    if (seen && "droppedCount" in seen) {
      sink.duplicatesDropped += seen.droppedCount;
      recordStructuredFileIntake(sink.fileStats, doc.filename, { duplicateSuppressedCount: seen.droppedCount });
      warn(
        `${seen.droppedCount} record(s) in ${doc.filename} duplicate ${recordLabel} from an earlier ${sourceLabel} upload with identical content and were dropped.`,
      );
      return { dropped: true, retainDuplicateLots: false, digestMatched: true };
    }
    if (seen && "distinctBroker" in seen) warn(distinctDigestWarning(doc.filename, recordLabel));
    if (seen && "unverifiedBroker" in seen) warn(unverifiedDigestWarning(doc.filename, recordLabel));
    const digestMatched = Boolean(seen && ("distinctBroker" in seen || "unverifiedBroker" in seen));
    return {
      dropped: false,
      retainDuplicateLots: Boolean(seen && ("distinctBroker" in seen || ("unverifiedBroker" in seen && identity === ""))),
      digestMatched,
    };
  };
  if (SPREADSHEET_TYPES.has(doc.mimeType)) {
    if (typeof doc.content === "string") throw new DocumentImportError("Spreadsheet requires binary content");
    const rawDigest = await contentDigest(doc.content);
    const identity = establishedBrokerIdentity(doc);
    const check = checkStructuredDigest(rawDigest, identity);
    if (check.dropped) return true;
    const { retainDuplicateLots } = check;
    try {
      const broker = doc.brokerHint || doc.filename.replace(/^.*\//, "").replace(/\.xlsx?$/i, "") || "Brokerage";
      const parsed = await parseExcel1099(doc.content, {
        broker,
        filename: doc.filename,
        rowBudget,
        zipBudget,
        incomeIdentities: sink.tabularIncomeIdentities,
      });
      pushLots(parsed.capitalLots, "spreadsheet", retainDuplicateLots, identity);
      pushIncome(parsed.form1099Ints, parsed.form1099Divs, "spreadsheet");
      rememberStructuredDigest(
        sink,
        rawDigest,
        identity,
        parsed.capitalLots.length + parsed.form1099Ints.length + parsed.form1099Divs.length,
      );
      for (const message of parsed.warnings) warn(message);
    } catch (error) {
      if (error instanceof IngestRowLimitError) throw error;
      throw new DocumentImportError(error instanceof Error ? error.message : "Invalid spreadsheet", { cause: error });
    }
    return true;
  }
  if (doc.mimeType === "text/csv" || doc.mimeType === "application/x-txf") {
    const input = typeof doc.content === "string" ? doc.content : new TextDecoder().decode(doc.content);
    const parserBudget = rowBudget ? { ...rowBudget } : undefined;
    if (rowBudget) spendRows(rowBudget, countLines(input));
    try {
      if (doc.mimeType === "application/x-txf") {
        const rawDigest = `txf:${doc.txfReferenceProfile ?? "v042"}:${await contentDigest(input)}`;
        const identity = establishedBrokerIdentity(doc, input);
        const check = checkStructuredDigest(rawDigest, identity);
        if (check.dropped) return true;
        const parsed = parseTxf(input, { broker: doc.brokerHint, referenceProfile: doc.txfReferenceProfile, rowBudget: parserBudget });
        sink.lotKeyCounts ??= new Map<string, number>();
        const reconciledLots = reconcileTxfLots(parsed.capitalLots, sink.lotKeyCounts);
        if (reconciledLots.dropped > 0) {
          sink.duplicatesDropped += reconciledLots.dropped;
          warn(
            `${reconciledLots.dropped} lot(s) in ${doc.filename} duplicate lots from an earlier upload and were dropped. ` +
              "Check that the uploaded files do not overlap.",
          );
        }
        const txfMatchWarning = trackTxfCrossFileMatches(
          reconciledLots.kept,
          parsed.form1099Ints,
          parsed.form1099Divs,
          sink.txfRecordCounts,
          doc.filename,
        );
        if (txfMatchWarning && !check.digestMatched) warn(txfMatchWarning);
        for (const lot of reconciledLots.kept) pushFreshLot(lot, "txf", identity !== "" ? identity : undefined);
        for (const record of parsed.form1099Ints) push(record, structured1099Ints, "txf");
        for (const record of parsed.form1099Divs) push(record, structured1099Divs, "txf");
        const txfForms = [
          ...(reconciledLots.kept.length > 0 ? ["1099_b"] : []),
          ...(parsed.form1099Ints.length > 0 ? ["1099_int"] : []),
          ...(parsed.form1099Divs.length > 0 ? ["1099_div"] : []),
        ];
        recordStructuredFileIntake(sink.fileStats, doc.filename, {
          recordCount: reconciledLots.kept.length + parsed.form1099Ints.length + parsed.form1099Divs.length,
          duplicateSuppressedCount: reconciledLots.dropped,
          forms: txfForms,
        });
        rememberStructuredDigest(
          sink,
          rawDigest,
          identity,
          parsed.capitalLots.length + parsed.form1099Ints.length + parsed.form1099Divs.length,
        );
        for (const message of parsed.warnings) warn(message);
      } else {
        const rawDigest = await contentDigest(input);
        const identity = establishedBrokerIdentity(doc, input, parserBudget);
        const check = checkStructuredDigest(rawDigest, identity);
        if (check.dropped) return true;
        const { retainDuplicateLots } = check;
        const broker = doc.brokerHint || doc.filename.replace(/\.csv$/i, "") || "Brokerage";
        const parsed = parseCapitalCsv(input, broker, doc.filename, {
          incomeIdentities: sink.tabularIncomeIdentities,
          rowBudget: parserBudget,
        });
        pushLots(parsed.capitalLots, "csv", retainDuplicateLots, identity);
        pushIncome(parsed.form1099Ints ?? [], parsed.form1099Divs ?? [], "csv");
        rememberStructuredDigest(
          sink,
          rawDigest,
          identity,
          parsed.capitalLots.length + (parsed.form1099Ints?.length ?? 0) + (parsed.form1099Divs?.length ?? 0),
        );
        for (const message of parsed.warnings) warn(message);
      }
    } catch (error) {
      if (error instanceof IngestRowLimitError) throw error;
      throw new DocumentImportError(error instanceof Error ? error.message : "Invalid structured document", { cause: error });
    }
    return true;
  }
  return false;
}
