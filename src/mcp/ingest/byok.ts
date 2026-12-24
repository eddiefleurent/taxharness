import { DocumentImportError, ZipSafetyError } from "../../parsers/index.js";
import { CapitalLotLimitError } from "../../pipeline/capital-lot-limit.js";
import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import {
  buildOpenRouterIngestDeps,
  type IngestDocument,
  IngestPageLimitError,
  type IngestPipelineDeps,
  IngestRowLimitError,
  ingestDocuments,
  LOCAL_INGEST_CONCURRENCY,
  MissingOpenRouterKeyError,
  type OpenRouterAiTransport,
  type PdfSource,
} from "../../pipeline/index.js";
import { mergeDraftBatch, RECORD_KINDS } from "../../pipeline/return-merge.js";
import { MAX_OWNER_NAMES, parseKnownNames } from "../../redaction/index.js";
import { type IngestLimits, PdfPageCountError } from "../../security/index.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  CapitalLotSchema,
  type FilingStatus,
  Form1099DivSchema,
  Form1099IntSchema,
  type StateCode,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../core/sanitize.js";
import { inputAfterEdit } from "../workspace/binding.js";
import type { IngestWarning } from "./fs.js";
import type { StructuredRecordMeta, StructuredRecordProvenance } from "./merge.js";
import { createHeadlessPdfPageRenderer } from "./pdf-render.js";

const MISSING_KEY_ERROR =
  "OPENROUTER_API_KEY is not set in the local MCP server environment. Set OPENROUTER_API_KEY in the server process environment before calling taxharness_ingest_files with useByokAi: true. Never pass API keys in tool arguments.";

const MAX_NAMES_CHARS = 8192;

function parseOwnerNameField(
  raw: unknown,
  field: "primaryNames" | "spouseNames",
): { ok: true; names: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, names: [] };
  if (typeof raw === "string") {
    if (raw.length > MAX_NAMES_CHARS)
      return { ok: false, error: `Invalid ${field}: names exceed maximum length (${MAX_NAMES_CHARS} characters).` };
    return { ok: true, names: parseKnownNames(raw) };
  }
  if (Array.isArray(raw)) {
    if (!raw.every((item): item is string => typeof item === "string")) {
      return { ok: false, error: `Invalid ${field}: expected a string or array of strings.` };
    }
    const joined = raw.join("\n");
    if (joined.length > MAX_NAMES_CHARS) {
      return { ok: false, error: `Invalid ${field}: names exceed maximum length (${MAX_NAMES_CHARS} characters).` };
    }
    return { ok: true, names: parseKnownNames(joined) };
  }
  return { ok: false, error: `Invalid ${field}: expected a string or array of strings.` };
}

export function parseByokOwnerNames(
  rawArgs: Record<string, unknown>,
): { ok: true; primaryNames: string[]; spouseNames: string[] } | { ok: false; error: string } {
  const primary = parseOwnerNameField(rawArgs.primaryNames, "primaryNames");
  if (!primary.ok) return primary;
  const spouse = parseOwnerNameField(rawArgs.spouseNames, "spouseNames");
  if (!spouse.ok) return spouse;
  if (primary.names.length + spouse.names.length > MAX_OWNER_NAMES) {
    return { ok: false, error: `Too many owner names: combined primaryNames and spouseNames cannot exceed ${MAX_OWNER_NAMES}.` };
  }
  return { ok: true, primaryNames: primary.names, spouseNames: spouse.names };
}

const EXTRA_ARRAY_COUNT_FIELDS = ["scheduleK1s", "isoExercises", "esppTransfers"] as const;
const EXTRA_OBJECT_COUNT_FIELDS = ["form8962", "acceleratedDeathBenefits", "form982"] as const;
const ALL_PARSED_COUNT_FIELDS = [...RECORD_KINDS, ...EXTRA_ARRAY_COUNT_FIELDS, "form8863", ...EXTRA_OBJECT_COUNT_FIELDS] as const;

export function formCountsOf(input: Record<string, unknown>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const field of RECORD_KINDS) counts[field] = Array.isArray(input[field]) ? input[field].length : 0;
  for (const field of EXTRA_ARRAY_COUNT_FIELDS) counts[field] = Array.isArray(input[field]) ? input[field].length : 0;
  const form8863 = input.form8863;
  counts.form8863 = isRecord(form8863) && Array.isArray(form8863.students) ? form8863.students.length : 0;
  for (const field of EXTRA_OBJECT_COUNT_FIELDS) counts[field] = isRecord(input[field]) ? 1 : 0;
  return counts;
}

function extractKeptPdfRecords<T extends object>(
  merged: readonly unknown[] | undefined,
  baseCount: number,
  sources: Partial<Record<number, PdfSource>> | undefined,
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  pdfFilenames: ReadonlyMap<number, string>,
  fallbackLabel: string,
  pdfLabels: WeakMap<object, string>,
): T[] {
  if (!merged || merged.length <= baseCount) return [];
  const kept: T[] = [];
  for (let index = baseCount; index < merged.length; index++) {
    const parsed = schema.safeParse(merged[index]);
    if (!parsed.success) continue;
    const uploadIndex = sources?.[index]?.uploadIndex;
    const label = uploadIndex !== undefined ? (pdfFilenames.get(uploadIndex) ?? fallbackLabel) : fallbackLabel;
    pdfLabels.set(parsed.data, label);
    kept.push(parsed.data);
  }
  return kept;
}

function attachStructuredMeta(
  records: readonly object[],
  provenance: ReadonlyMap<number, StructuredRecordMeta> | undefined,
  target: WeakMap<object, StructuredRecordMeta>,
): void {
  if (!provenance) return;
  for (const [index, meta] of provenance.entries()) {
    const record = records[index];
    if (record) target.set(record, meta);
  }
}

export function validateByokArgs(
  rawArgs: Record<string, unknown>,
  dryRun: boolean,
): { ok: true; useByokAi: boolean } | { ok: false; error: string } {
  if (rawArgs.useByokAi !== undefined && typeof rawArgs.useByokAi !== "boolean") {
    return { ok: false, error: "Invalid useByokAi: must be a boolean." };
  }
  const useByokAi = rawArgs.useByokAi === true;
  if (!useByokAi) return { ok: true, useByokAi: false };
  if (dryRun) return { ok: false, error: "useByokAi cannot be combined with dryRun." };
  if (rawArgs.pdfPages !== undefined) return { ok: false, error: "useByokAi cannot be combined with pdfPages." };
  if (!process.env.OPENROUTER_API_KEY?.trim()) return { ok: false, error: MISSING_KEY_ERROR };
  return { ok: true, useByokAi: true };
}

function mapByokError(err: unknown): string {
  if (err instanceof MissingOpenRouterKeyError) return MISSING_KEY_ERROR;
  if (err instanceof IngestPageLimitError) return `PDF batch exceeds the maximum page limit (${err.maxPages} pages).`;
  if (err instanceof PdfPageCountError) {
    if (err.reason === "encrypted") {
      return "PDF unlock failed. Set TAXHARNESS_PDF_PASSWORD privately in your local server environment, or use an unrestricted copy. Never send passwords in chat or tool arguments.";
    }
    if (err.reason === "unsupported_xfa") return "Unsupported XFA PDF form cannot be extracted.";
    return "PDF is unreadable or malformed and could not be extracted.";
  }
  if (err instanceof IngestRowLimitError) return "Ingest exceeds the maximum structured row limit.";
  if (err instanceof ZipSafetyError) return "ZIP exceeds the cumulative unpacked file or size limit.";
  if (err instanceof CapitalLotLimitError) return err.message;
  if (err instanceof DocumentImportError) return "Document is unreadable or unsupported for BYOK extraction.";
  return "BYOK PDF extraction failed.";
}

interface ByokIngestSuccess {
  ok: true;
  merged: Record<string, unknown>;
  totalCostUsd: number;
  pagesNeedingReview: number;
  duplicatesDropped: number;
  warnings: IngestWarning[];
  priorReturnSummary?: PriorYearReturnSummary;
  extractedCounts: Record<string, number>;
  form1098sCount: number;
}

export async function runByokPdfIngest(args: {
  pdfDocs: readonly IngestDocument[];
  baseDraft: Record<string, unknown>;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  state: StateCode;
  primaryNames?: string[];
  spouseNames?: string[];
  limits: Required<IngestLimits>;
  transport?: OpenRouterAiTransport;
  ingestFn?: typeof ingestDocuments;
  renderPageImage?: IngestPipelineDeps["renderPageImage"];
  structuredProvenance?: StructuredRecordProvenance;
  signal?: AbortSignal;
}): Promise<ByokIngestSuccess | { ok: false; error: string }> {
  if (args.signal?.aborted) return { ok: false, error: "BYOK PDF extraction aborted." };
  if (args.pdfDocs.length === 0) {
    return {
      ok: true,
      merged: args.baseDraft,
      totalCostUsd: 0,
      pagesNeedingReview: 0,
      duplicatesDropped: 0,
      warnings: [],
      extractedCounts: {},
      form1098sCount: 0,
    };
  }
  const renderer = args.renderPageImage ? undefined : createHeadlessPdfPageRenderer(args.pdfDocs);
  const deps = buildOpenRouterIngestDeps(
    process.env,
    {
      filingStatus: args.filingStatus,
      state: args.state,
      ...(args.primaryNames?.length ? { primaryNames: args.primaryNames } : {}),
      ...(args.spouseNames?.length ? { spouseNames: args.spouseNames } : {}),
      defaultConcurrency: LOCAL_INGEST_CONCURRENCY,
      ...(args.signal ? { signal: args.signal } : {}),
    },
    args.transport,
    args.renderPageImage ?? renderer?.renderPageImage,
    args.limits,
  );
  try {
    const parsedBase = TaxReturnInputSchema.safeParse(args.baseDraft);
    if (!parsedBase.success) return { ok: false, error: "Base draft is invalid before BYOK merge." };
    const run = args.ingestFn ?? ingestDocuments;
    const ingested = await run([...args.pdfDocs], `mcp-byok-${crypto.randomUUID()}`, args.taxYear, deps);
    const batchMerged = mergeDraftBatch(
      { taxInput: parsedBase.data, audit: [], importWarnings: [], totalCostUsd: 0 },
      {
        taxInput: ingested.taxInput,
        audit: ingested.audit,
        records: ingested.recordSources,
        importWarnings: ingested.importWarnings,
        totalCostUsd: ingested.totalCostUsd,
      },
    );
    const pdfFilenames = new Map<number, string>();
    for (const [index, doc] of args.pdfDocs.entries()) pdfFilenames.set(doc.uploadIndex ?? index, doc.filename);
    const fallbackPdfLabel = args.pdfDocs[0]?.filename ?? "a PDF import";
    const pdfLabels = new WeakMap<object, string>();
    const keptPdfInts = extractKeptPdfRecords(
      batchMerged.taxInput.form1099Ints,
      parsedBase.data.form1099Ints.length,
      batchMerged.records.form1099Ints,
      Form1099IntSchema,
      pdfFilenames,
      fallbackPdfLabel,
      pdfLabels,
    );
    const keptPdfDivs = extractKeptPdfRecords(
      batchMerged.taxInput.form1099Divs,
      parsedBase.data.form1099Divs.length,
      batchMerged.records.form1099Divs,
      Form1099DivSchema,
      pdfFilenames,
      fallbackPdfLabel,
      pdfLabels,
    );
    const keptPdfLots = extractKeptPdfRecords(
      batchMerged.taxInput.capitalLots,
      parsedBase.data.capitalLots.length,
      batchMerged.records.capitalLots,
      CapitalLotSchema,
      pdfFilenames,
      fallbackPdfLabel,
      pdfLabels,
    );
    const structuredMeta = new WeakMap<object, StructuredRecordMeta>();
    attachStructuredMeta(parsedBase.data.form1099Ints, args.structuredProvenance?.form1099Ints, structuredMeta);
    attachStructuredMeta(parsedBase.data.form1099Divs, args.structuredProvenance?.form1099Divs, structuredMeta);
    attachStructuredMeta(parsedBase.data.capitalLots, args.structuredProvenance?.capitalLots, structuredMeta);
    const hasSameBatchStructured =
      (args.structuredProvenance?.form1099Ints.size ?? 0) +
        (args.structuredProvenance?.form1099Divs.size ?? 0) +
        (args.structuredProvenance?.capitalLots.size ?? 0) >
      0;
    const crossWarnings =
      keptPdfInts.length + keptPdfDivs.length + keptPdfLots.length > 0 &&
      parsedBase.data.form1099Ints.length + parsedBase.data.form1099Divs.length + parsedBase.data.capitalLots.length > 0
        ? crossFormatDuplicateWarnings({
            incremental: !hasSameBatchStructured,
            pdfInts: keptPdfInts,
            pdfDivs: keptPdfDivs,
            pdfLots: keptPdfLots,
            structuredInts: parsedBase.data.form1099Ints,
            structuredDivs: parsedBase.data.form1099Divs,
            structuredLots: parsedBase.data.capitalLots,
            pdfLabel: (record) => pdfLabels.get(record) ?? fallbackPdfLabel,
            structuredLabel: (record) => structuredMeta.get(record)?.filename ?? "the existing draft",
            structuredFormat: (record) => structuredMeta.get(record)?.format,
          })
        : [];
    const extractedCounts = formCountsOf({ ...ingested.taxInput });
    delete extractedCounts.form1098s;
    extractedCounts.isoExercises = ingested.taxInput.isoExercises?.length ?? ingested.isoExercises?.length ?? 0;
    extractedCounts.esppTransfers = ingested.esppTransfers?.length ?? 0;
    const byokLabels = new Set<string>([...(args.primaryNames ?? []), ...(args.spouseNames ?? [])]);
    collectCallerLabels(ingested.taxInput, byokLabels);
    const sanitizeByok = createDiagnosticSanitizer([...byokLabels]);
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    const cleanMessage = (msg: string): string => sanitizeByok(apiKey ? msg.replaceAll(apiKey, "[REDACTED]") : msg);
    const seenWarnings = new Set<string>();
    const warnings: IngestWarning[] = [];
    for (const w of [...batchMerged.importWarnings, ...crossWarnings]) {
      const cleaned = { filename: cleanMessage(w.filename), message: cleanMessage(w.message) };
      const key = JSON.stringify([cleaned.filename, cleaned.message]);
      if (seenWarnings.has(key)) continue;
      seenWarnings.add(key);
      warnings.push(cleaned);
    }
    return {
      ok: true,
      merged: inputAfterEdit(args.baseDraft, batchMerged.taxInput),
      totalCostUsd: ingested.totalCostUsd,
      pagesNeedingReview: ingested.pagesNeedingReview,
      duplicatesDropped: ingested.duplicatesDropped + batchMerged.stats.duplicatesSkipped,
      warnings,
      ...(ingested.priorReturnSummary ? { priorReturnSummary: ingested.priorReturnSummary } : {}),
      extractedCounts,
      form1098sCount: ingested.taxInput.form1098s?.length ?? ingested.form1098s?.length ?? 0,
    };
  } catch (err) {
    if (args.signal?.aborted) return { ok: false, error: "BYOK PDF extraction aborted." };
    return { ok: false, error: mapByokError(err) };
  } finally {
    await renderer?.close();
  }
}

export function combineParsedCounts(
  baseCounts: Record<string, number>,
  extractedCounts?: Record<string, number>,
  form1098sCount = 0,
): Record<string, number> {
  if (!extractedCounts) return baseCounts;
  const combined: Record<string, number> = { ...baseCounts };
  for (const field of ALL_PARSED_COUNT_FIELDS) combined[field] = (combined[field] ?? 0) + (extractedCounts[field] ?? 0);
  combined.form1098s = (combined.form1098s ?? 0) + form1098sCount;
  return combined;
}
