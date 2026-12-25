import { documentMimeType } from "../../security/document-format.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import {
  applyPriorReturnSummaryToInput,
  isPriorYear1040Text,
  type PriorYearReturnSummary,
  parsePriorYear1040Text,
  priorSummaryToDiffContext,
} from "../../tax/index.js";
import { applyCarryforwardFileTexts, type PriorYearCarryforwardSummary } from "../../workspace/carryforward.js";
import { openSectionAndFocus } from "../shared/anchor-focus.js";
import { readCarryforwardFileBatch } from "./carryforward-files.js";
import type { CarryforwardUploadStatus } from "./upload-types.js";

export { openSectionAndFocus, priorSummaryToDiffContext };

interface Prior1040TextReadResult {
  matched: PriorYearReturnSummary | null;
  remaining: File[];
  status: CarryforwardUploadStatus | null;
}

export function isPrior1040CandidateFile(file: { name: string; type?: string }): boolean {
  const lower = file.name.trim().toLowerCase();
  return lower.endsWith(".txt") || lower.endsWith(".md") || file.type === "text/plain" || file.type === "text/markdown";
}

export function priorSummaryFromCarryforward(cf: PriorYearCarryforwardSummary): PriorYearReturnSummary {
  const deferredWashBasis = cf.deferredWashSaleBasisCents ?? 0;
  return {
    source: "carryforward_json",
    ...(cf.priorTaxYear !== undefined ? { priorTaxYear: cf.priorTaxYear } : {}),
    ...(cf.filingStatus !== undefined ? { filingStatus: cf.filingStatus } : {}),
    agiCents: cf.priorYearAgiCents,
    totalTaxCents: cf.priorYearFederalTaxCents,
    shortTermLossCarryforwardCents: cf.shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents: cf.longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: cf.qbiLossCarryforwardCents,
    charitableCarryoverCents: cf.charitableContributionCarryoverCents,
    ...(deferredWashBasis > 0 ? { deferredWashSaleBasisCents: deferredWashBasis } : {}),
    ...(cf.deferredWashSaleLots && cf.deferredWashSaleLots.length > 0 ? { deferredWashSaleLots: cf.deferredWashSaleLots } : {}),
    detectedPayers: [],
    hadBrokerage:
      cf.shortTermLossCarryforwardCents > 0 ||
      cf.longTermLossCarryforwardCents > 0 ||
      deferredWashBasis > 0 ||
      (cf.deferredWashSaleLots?.length ?? 0) > 0,
    hadBankInterest: false,
    hadSideGig: cf.qbiLossCarryforwardCents > 0,
    hadRetirement: (cf.traditionalIraBasisCarryforwardCents ?? 0) > 0 || (cf.spouseForm8606BasisCarryforwardCents ?? 0) > 0,
  };
}

function formatPrior1040Status(summary: PriorYearReturnSummary): string {
  const parts: string[] = [];
  if (summary.agiCents !== undefined) parts.push(`AGI ${formatUsd(summary.agiCents)}`);
  if (summary.totalTaxCents !== undefined) parts.push(`total tax ${formatUsd(summary.totalTaxCents)}`);
  if (summary.shortTermLossCarryforwardCents > 0) parts.push(`ST loss ${formatUsd(summary.shortTermLossCarryforwardCents)}`);
  if (summary.longTermLossCarryforwardCents > 0) parts.push(`LT loss ${formatUsd(summary.longTermLossCarryforwardCents)}`);
  if (summary.detectedPayers.length > 0) parts.push(`${summary.detectedPayers.length} payer(s)`);
  const yearLabel = summary.priorTaxYear ? `${summary.priorTaxYear} ` : "";
  const detail = parts.length > 0 ? parts.join(", ") : "summary extracted";
  return `Imported ${yearLabel}Form 1040 summary (${detail}).`;
}

const MAX_PRIOR_1040_TEXT_BYTES = 2 * 1024 * 1024;

export async function readPrior1040TextFiles(files: readonly File[]): Promise<Prior1040TextReadResult> {
  const remaining: File[] = [];
  let matched: PriorYearReturnSummary | null = null;
  let status: CarryforwardUploadStatus | null = null;

  for (const file of files) {
    if (!isPrior1040CandidateFile(file)) {
      remaining.push(file);
      continue;
    }
    if (file.size > MAX_PRIOR_1040_TEXT_BYTES) {
      if (documentMimeType(file.name)) remaining.push(file);
      else status = { kind: "error", message: `${file.name} is larger than the 2 MB limit for a prior-year Form 1040 text file.` };
      continue;
    }
    let text = "";
    try {
      text = await file.text();
    } catch {
      remaining.push(file);
      continue;
    }
    if (!isPriorYear1040Text(text)) {
      remaining.push(file);
      continue;
    }
    const parsed = parsePriorYear1040Text(text);
    if (!parsed.ok) {
      status = { kind: "error", message: `${file.name}: ${parsed.error}` };
      continue;
    }
    matched = parsed.summary;
    status = {
      kind: "success",
      message: formatPrior1040Status(parsed.summary),
      ...(parsed.warnings.length > 0 ? { warnings: parsed.warnings } : {}),
    };
  }

  return { matched, remaining, status };
}

export async function applyPrior1040TextBatch(
  files: readonly File[],
  getLatest: () => {
    taxInput: TaxReturnInputDraft | null;
    options: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode">;
  },
): Promise<Prior1040TextReadResult & { nextInput: TaxReturnInputDraft | null }> {
  const result = await readPrior1040TextFiles(files);
  if (!result.matched) return { ...result, nextInput: null };
  const { taxInput, options } = getLatest();
  const expectedYear = Number(taxInput?.taxYear ?? options.taxYear) - 1;
  if (result.matched.priorTaxYear !== expectedYear) {
    return {
      ...result,
      matched: null,
      nextInput: null,
      status: { kind: "error", message: `Expected a ${expectedYear} Form 1040. No prior-year amounts were applied.` },
    };
  }
  const base = taxInput ?? { ...options, w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
  return { ...result, nextInput: applyPriorReturnSummaryToInput(base, result.matched) };
}

export async function applyCarryforwardJsonBatch(
  jsonFiles: readonly File[],
  getLatest: () => {
    taxInput: TaxReturnInputDraft | null;
    options: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode">;
  },
): Promise<
  | { ok: true; nextInput: TaxReturnInputDraft; status: CarryforwardUploadStatus; summary: PriorYearReturnSummary | null }
  | { ok: false; status: CarryforwardUploadStatus }
> {
  const read = await readCarryforwardFileBatch(jsonFiles);
  if (!read.ok) return { ok: false, status: { kind: "error", message: read.message } };
  const { taxInput, options } = getLatest();
  const out = applyCarryforwardFileTexts(taxInput, options, read.entries);
  if (!out.ok) return { ok: false, status: { kind: "error", message: out.message } };
  return {
    ok: true,
    nextInput: out.nextInput,
    status: { kind: "success", message: out.message, ...(out.warnings.length > 0 ? { warnings: out.warnings } : {}) },
    summary: out.carryforward ? priorSummaryFromCarryforward(out.carryforward) : null,
  };
}
