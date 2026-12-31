import { z } from "zod";
import { sumSafeCents } from "./core/money.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft } from "./core/schemas.js";
import type { FiledPacketDraft } from "./filed-packet-evidence.js";
import type { PriorHints } from "./interview/plan.js";
import type { PriorReturnDiffContext } from "./quick-check-types.js";

interface DeferredWashSalePosition {
  acquisitionId: string;
  lossLotId: string;
  securityKey: string;
  microShares: number;
  basisAdjustmentCents: number;
  tackedAcquiredDate: string;
  replacementAcquiredDate?: string | undefined;
}

const DeferredWashSalePositionSchema = z.strictObject({
  acquisitionId: z.string().trim().min(1).max(160),
  lossLotId: z.string().trim().max(160),
  securityKey: z.string().trim().min(1).max(160),
  microShares: z.number().int().min(1),
  basisAdjustmentCents: z.number().int().min(0),
  tackedAcquiredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  replacementAcquiredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export interface PriorYearReturnSummary {
  source: "form_1040_text" | "native_pdf" | "carryforward_json";
  priorTaxYear?: number;
  filingStatus?: FilingStatus;
  dependentCount?: number;
  agiCents?: number;
  totalTaxCents?: number;
  shortTermLossCarryforwardCents: number;
  longTermLossCarryforwardCents: number;
  qbiLossCarryforwardCents: number;
  charitableCarryoverCents: number;
  deferredWashSaleBasisCents?: number;
  deferredWashSaleLots?: DeferredWashSalePosition[];
  detectedPayers: string[];
  hadBrokerage: boolean;
  hadBankInterest: boolean;
  hadSideGig: boolean;
  hadRetirement: boolean;
}

export const PriorYearReturnSummarySchema = z.strictObject({
  source: z.enum(["form_1040_text", "native_pdf", "carryforward_json"]),
  priorTaxYear: z.number().int().min(2000).max(2100).optional(),
  filingStatus: z.enum(FILING_STATUSES).optional(),
  dependentCount: z.number().int().min(0).max(100).optional(),
  agiCents: z.number().int().optional(),
  totalTaxCents: z.number().int().min(0).optional(),
  shortTermLossCarryforwardCents: z.number().int().min(0),
  longTermLossCarryforwardCents: z.number().int().min(0),
  qbiLossCarryforwardCents: z.number().int().min(0),
  charitableCarryoverCents: z.number().int().min(0),
  deferredWashSaleBasisCents: z.number().int().min(0).optional(),
  deferredWashSaleLots: z.array(DeferredWashSalePositionSchema).max(500).optional(),
  detectedPayers: z.array(z.string().trim().min(1).max(120)).max(200),
  hadBrokerage: z.boolean(),
  hadBankInterest: z.boolean(),
  hadSideGig: z.boolean(),
  hadRetirement: z.boolean(),
});

export const PriorSummaryInputSchema = z.strictObject({
  source: z.enum(["form_1040_text", "native_pdf", "carryforward_json"]).optional(),
  priorTaxYear: z.number().int().min(2000).max(2100).optional(),
  filingStatus: z.enum(FILING_STATUSES).optional(),
  dependentCount: z.number().int().min(0).max(100).optional(),
  agiCents: z.number().int().optional(),
  totalTaxCents: z.number().int().min(0).optional(),
  shortTermLossCarryforwardCents: z.number().int().min(0).optional(),
  longTermLossCarryforwardCents: z.number().int().min(0).optional(),
  qbiLossCarryforwardCents: z.number().int().min(0).optional(),
  charitableCarryoverCents: z.number().int().min(0).optional(),
  deferredWashSaleBasisCents: z.number().int().min(0).optional(),
  deferredWashSaleLots: z.array(DeferredWashSalePositionSchema).max(500).optional(),
  detectedPayers: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  payers: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  hadBrokerage: z.boolean().optional(),
  hadBankInterest: z.boolean().optional(),
  hadSideGig: z.boolean().optional(),
  hadRetirement: z.boolean().optional(),
});

export type PriorSummaryInput = z.infer<typeof PriorSummaryInputSchema>;

export function normalizePriorSummary(input: PriorSummaryInput): PriorYearReturnSummary {
  const shortTermLossCarryforwardCents = input.shortTermLossCarryforwardCents ?? 0;
  const longTermLossCarryforwardCents = input.longTermLossCarryforwardCents ?? 0;
  const hasDeferredWash = (input.deferredWashSaleBasisCents ?? 0) > 0 || Boolean(input.deferredWashSaleLots?.length);
  return {
    source: input.source ?? "form_1040_text",
    ...(input.priorTaxYear !== undefined ? { priorTaxYear: input.priorTaxYear } : {}),
    ...(input.filingStatus ? { filingStatus: input.filingStatus } : {}),
    ...(input.dependentCount !== undefined ? { dependentCount: input.dependentCount } : {}),
    ...(input.agiCents !== undefined ? { agiCents: input.agiCents } : {}),
    ...(input.totalTaxCents !== undefined ? { totalTaxCents: input.totalTaxCents } : {}),
    shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: input.qbiLossCarryforwardCents ?? 0,
    charitableCarryoverCents: input.charitableCarryoverCents ?? 0,
    ...(input.deferredWashSaleBasisCents !== undefined && input.deferredWashSaleBasisCents > 0
      ? { deferredWashSaleBasisCents: input.deferredWashSaleBasisCents }
      : {}),
    ...(input.deferredWashSaleLots && input.deferredWashSaleLots.length > 0 ? { deferredWashSaleLots: input.deferredWashSaleLots } : {}),
    detectedPayers: input.detectedPayers ?? input.payers ?? [],
    hadBrokerage: input.hadBrokerage ?? (shortTermLossCarryforwardCents > 0 || longTermLossCarryforwardCents > 0 || hasDeferredWash),
    hadBankInterest: input.hadBankInterest ?? false,
    hadSideGig: input.hadSideGig ?? false,
    hadRetirement: input.hadRetirement ?? false,
  };
}

export function priorSummaryFromFiledPacket(draft: FiledPacketDraft): PriorYearReturnSummary {
  const carry = draft.carryovers;
  const charity = carry?.charitableVintages?.map((v) => v.amountCents) ?? [];
  const deferred = carry?.deferredWashSaleLots;
  const hasFiledBrokerageLine = draft.lines.some(
    (row) =>
      row.form === "Schedule D" ||
      row.form === "Form 8949" ||
      (row.form === "Form 1040" && /^7a?$/i.test(row.line.trim()) && row.amountCents !== 0) ||
      (row.form === "Schedule B" && row.line.trim() === "6" && row.amountCents > 0),
  );
  return normalizePriorSummary({
    source: "native_pdf",
    ...(draft.taxYear !== undefined && { priorTaxYear: draft.taxYear }),
    ...(carry?.safeHarbor?.priorYearFilingStatus && { filingStatus: carry.safeHarbor.priorYearFilingStatus }),
    ...(carry?.safeHarbor?.priorYearAgiCents !== undefined && { agiCents: carry.safeHarbor.priorYearAgiCents }),
    ...(carry?.safeHarbor?.priorYearTaxCents !== undefined && { totalTaxCents: carry.safeHarbor.priorYearTaxCents }),
    ...(carry?.shortTermLossCarryforwardCents !== undefined && { shortTermLossCarryforwardCents: carry.shortTermLossCarryforwardCents }),
    ...(carry?.longTermLossCarryforwardCents !== undefined && { longTermLossCarryforwardCents: carry.longTermLossCarryforwardCents }),
    ...(carry?.qbiLossCarryforwardCents !== undefined && { qbiLossCarryforwardCents: carry.qbiLossCarryforwardCents }),
    ...(charity.length && { charitableCarryoverCents: sumSafeCents(charity) }),
    ...(deferred?.length && {
      deferredWashSaleLots: deferred,
      deferredWashSaleBasisCents: sumSafeCents(deferred.map((lot) => lot.basisAdjustmentCents)),
    }),
    ...(hasFiledBrokerageLine ? { hadBrokerage: true } : {}),
  });
}

export function priorSummaryToDiffContext(summary: PriorYearReturnSummary | null | undefined): PriorReturnDiffContext | null {
  if (!summary) return null;
  return {
    ...(summary.priorTaxYear !== undefined ? { priorTaxYear: summary.priorTaxYear } : {}),
    ...(summary.filingStatus ? { filingStatus: summary.filingStatus } : {}),
    ...(summary.dependentCount !== undefined ? { dependentCount: summary.dependentCount } : {}),
    payers: summary.detectedPayers,
    hadBrokerage: summary.hadBrokerage,
    hadBankInterest: summary.hadBankInterest,
    hadSideGig: summary.hadSideGig,
    hadRetirement: summary.hadRetirement,
  };
}

export function priorSummaryToHints(
  summary: PriorYearReturnSummary | null | undefined,
): (PriorHints & { priorTaxYear: number }) | undefined {
  if (!summary || summary.priorTaxYear === undefined) return undefined;
  return {
    priorTaxYear: summary.priorTaxYear,
    hadBankInterest: summary.hadBankInterest,
    hadRetirement: summary.hadRetirement,
    hadSideGig: summary.hadSideGig,
    hadBrokerage: summary.hadBrokerage,
  };
}

const title = /\b(?:form\s*1040(?:\s*-\s*sr)?(?!\s*-\s*(?:es|x|nr|v|pr|ss)\b)|u\.?s\.?\s+individual income tax return)\b/i;
const excluded = /\b(?:instructions\s+for\s+form\s*1040|form\s*1040\s*-\s*(?:es|x|nr|v|pr|ss))\b/i;
const hallmark = /\b(?:adjusted gross income|filing status|total tax|line\s*11a?|omb\s*(?:no\.?\s*)?1545-0074)\b/i;
const caseSensitivePayers = new Set(["Ally", "Chase", "Discover", "Stripe", "Marcus"]);
const payers = [
  "Fidelity",
  "Charles Schwab",
  "Vanguard",
  "Robinhood",
  "E*TRADE",
  "Morgan Stanley",
  "Interactive Brokers",
  "Merrill",
  "Chase",
  "Bank of America",
  "Wells Fargo",
  "Citibank",
  "Ally",
  "Marcus",
  "Wealthfront",
  "Betterment",
  "Coinbase",
  "Kraken",
  "Capital One",
  "American Express",
  "Discover",
  "SoFi",
  "Stripe",
  "PayPal",
  "Venmo",
  "Uber",
  "Lyft",
  "Upwork",
  "Etsy",
  "Airbnb",
];
const statuses: ReadonlyArray<[RegExp, FilingStatus]> = [
  [/married\s+filing\s+jointly/i, "mfj"],
  [/married\s+filing\s+separately/i, "mfs"],
  [/head\s+of\s+household/i, "hoh"],
  [/single/i, "single"],
];

export function isPriorYear1040Text(text: string): boolean {
  if (excluded.test(text)) return false;
  return title.test(text) && hallmark.test(text);
}

function amount(raw: string): number | undefined {
  const cleaned = raw.trim().replace(/\$/g, "").replace(/,/g, "");
  const match = /^(\()?(-?)(\d+)(?:\.(\d{1,2}))?(\))?$/.exec(cleaned);
  if (!match || Boolean(match[1]) !== Boolean(match[5]) || (match[1] && match[2])) return undefined;
  const magnitude = BigInt(match[3] ?? "0") * 100n + BigInt((match[4] ?? "").padEnd(2, "0") || "0");
  if (magnitude > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return sumSafeCents([Number(magnitude) * (match[1] || match[2] ? -1 : 1)]);
}

function valueAfter(text: string, label: RegExp, rejectLineNumber?: number): number | undefined {
  for (const line of text.split(/\r?\n/)) {
    const match = label.exec(line);
    if (!match) continue;
    const rest = line.slice(match.index + match[0].length).replace(/\*\*/g, "");
    if (/\b(?:to|for|in|year)\s+(?:20\d{2})\s*(?:\|\s*)?$/i.test(rest)) continue;
    const candidate = /(?:^|[\s:|.$])((?:\(\s*\$?\s*\d[\d,]*(?:\.\d{1,2})?\s*\)|-?\$?\d[\d,]*(?:\.\d{1,2})?))\s*(?:\|\s*)?$/.exec(rest);
    if (candidate) {
      const token = (candidate[1] ?? "").replace(/\s/g, "");
      const hasMoneyCue = /[$.,()-]/.test(token) || /[:|]/.test(rest.slice(0, candidate.index + 1));
      if (!hasMoneyCue && rejectLineNumber !== undefined && Number(token) === rejectLineNumber) continue;
      if (!hasMoneyCue && /^\s*\.{2,}\s*\d{1,2}[a-z]?\s*$/i.test(rest)) continue;
      const parsed = amount(token);
      if (parsed !== undefined) return parsed;
    }
  }
  return undefined;
}

function statusFrom(text: string): FilingStatus | undefined {
  const found = new Set<FilingStatus>();
  for (const line of text.split(/\r?\n/)) {
    for (const [pattern, status] of statuses) {
      const match = pattern.exec(line);
      if (!match) continue;
      const before = line.slice(0, match.index);
      if (/(?:\[\s*[xX✓]\s*\]|☒|☑|(?:^|\s)[xX✓])\s*$/.test(before) || /filing\s+status\s*[:|]\s*\**\s*$/i.test(before)) found.add(status);
    }
  }
  return found.size === 1 ? [...found][0] : undefined;
}

function dependentsFrom(text: string): number | undefined {
  const explicit = /\b(?:number\s+of\s+dependents|dependents)\**\s*[:|]\s*\**\s*(\d+)\b/i.exec(text);
  if (explicit) return Math.min(100, Number(explicit[1]));
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*(?:#{1,6}\s*)?(?:\*\*)?dependents\b/i.test(line));
  if (start < 0) return undefined;
  let count = 0;
  for (const line of lines.slice(start + 1, start + 30)) {
    if (/^\s*(?:#{1,6}\s+|(?:income|standard deduction|signature|tax and credits)\b)/i.test(line)) break;
    if (/^\s*\d+[.)]\s+(?:enter|check|see|if|attach|list)\b/i.test(line)) continue;
    if (
      /\b\d{3}-\d{2}-\d{4}\b/.test(line) ||
      (/^\s*\|\s*[^|\s][^|]*\|[^|]+\|/.test(line) &&
        !/first name|last name|social security|relationship|\bnone\b|\bn\/a\b|^\s*\|[\s:|-]+\|/i.test(line))
    )
      count++;
  }
  return Math.min(count, 100);
}

function extractPriorTaxYear(text: string, titleMatch: RegExpExecArray): number | undefined {
  const nearby = text
    .slice(Math.max(0, titleMatch.index - 60), titleMatch.index + titleMatch[0].length + 60)
    .replace(/\(\s*rev\.?\s*[^)]*\)/gi, " ")
    .replace(/\b20\d{2}\s+[A-Z][a-z]+\s+(?:St|Ave|Rd|Dr|Blvd|Ln|Way|Ct|Pl)\b/g, " ");
  const year = /\b(201[89]|202[0-6])\b/.exec(nearby);
  return year ? Number(year[1]) : undefined;
}

function detectPayers(text: string): string[] {
  return payers.filter((payer) => {
    const escaped = payer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const flags = caseSensitivePayers.has(payer) ? "" : "i";
    return new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, flags).test(text);
  });
}

export function parsePriorYear1040Text(
  text: string,
): { ok: true; summary: PriorYearReturnSummary; warnings: string[] } | { ok: false; error: string } {
  if (!isPriorYear1040Text(text)) return { ok: false, error: "Document is not a recognized Form 1040 return." };
  const titleMatch = title.exec(text);
  if (!titleMatch) return { ok: false, error: "Document is not a recognized Form 1040 return." };
  const priorTaxYear = extractPriorTaxYear(text, titleMatch);
  const filingStatus = statusFrom(text);
  const dependentCount = dependentsFrom(text);
  const agi = valueAfter(text, /(?:\bline\s*11a?\b|\badjusted gross income\b)/i, 11);
  const totalTax = valueAfter(text, /(?:\bline\s*24\b|\btotal tax\b)/i, 24);
  const capital = valueAfter(text, /\bline\s*7a?\b(?:\s+capital gain(?: or loss)?|\s*[:|])|\bcapital gain or \(loss\)\b/i, 7);
  const interest = valueAfter(text, /\bline\s*2b\b(?:\s+taxable interest|\s*[:|])|\btaxable interest\b/i);
  const retirement = valueAfter(text, /\bline\s*[45][ab]\b(?:\s+[^\d:|]*|\s*[:|])|\b(?:ira distributions|pensions and annuities)\b/i);
  const carry = (label: RegExp): number => Math.abs(valueAfter(text, label) ?? 0);
  const shortTermLossCarryforwardCents = carry(/\bshort[ -]term (?:capital )?loss carry(?:over|forward)\b/i);
  const longTermLossCarryforwardCents = carry(/\blong[ -]term (?:capital )?loss carry(?:over|forward)\b/i);
  const summary: PriorYearReturnSummary = {
    source: "form_1040_text",
    ...(priorTaxYear !== undefined ? { priorTaxYear } : {}),
    ...(filingStatus ? { filingStatus } : {}),
    ...(dependentCount !== undefined ? { dependentCount } : {}),
    ...(agi !== undefined ? { agiCents: agi } : {}),
    ...(totalTax !== undefined && totalTax >= 0 ? { totalTaxCents: totalTax } : {}),
    shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: carry(/\b(?:qbi|qualified business income) loss carry(?:over|forward)\b/i),
    charitableCarryoverCents: carry(/\bcharitable (?:contribution )?carry(?:over|forward)\b/i),
    detectedPayers: detectPayers(text),
    hadBrokerage:
      /\b(?:schedule\s*d|form\s*8949|1099\s*-\s*b|schedule\s*b[^\n]*dividends)\b/i.test(text) ||
      (capital ?? 0) !== 0 ||
      shortTermLossCarryforwardCents > 0 ||
      longTermLossCarryforwardCents > 0,
    hadBankInterest: /\bschedule\s*b[^\n]*interest\b/i.test(text) || (interest ?? 0) > 0,
    hadSideGig: /\b(?:schedule\s*c|1099\s*-\s*nec)\b/i.test(text),
    hadRetirement: /\b1099\s*-\s*r\b/i.test(text) || (retirement !== undefined && retirement !== 0),
  };
  return { ok: true, summary, warnings: [] };
}

export function applyPriorReturnSummaryToInput(existing: TaxReturnInputDraft, summary: PriorYearReturnSummary): TaxReturnInputDraft;
export function applyPriorReturnSummaryToInput(existing: Record<string, unknown>, summary: PriorYearReturnSummary): Record<string, unknown>;
export function applyPriorReturnSummaryToInput(
  existing: Record<string, unknown>,
  summary: PriorYearReturnSummary,
): Record<string, unknown> {
  const st =
    (existing.priorShortTermLossCarryforwardCents ?? 0) === 0 && summary.shortTermLossCarryforwardCents > 0
      ? { priorShortTermLossCarryforwardCents: summary.shortTermLossCarryforwardCents }
      : {};
  const lt =
    (existing.priorLongTermLossCarryforwardCents ?? 0) === 0 && summary.longTermLossCarryforwardCents > 0
      ? { priorLongTermLossCarryforwardCents: summary.longTermLossCarryforwardCents }
      : {};
  const qbi =
    (existing.priorQbiLossCarryforwardCents ?? 0) === 0 && summary.qbiLossCarryforwardCents > 0
      ? { priorQbiLossCarryforwardCents: summary.qbiLossCarryforwardCents }
      : {};
  const form = existing.form2210;
  const formRecord = typeof form === "object" && form !== null && !Array.isArray(form) ? form : undefined;
  const existingTax = formRecord && "priorYearTaxCents" in formRecord ? formRecord.priorYearTaxCents : undefined;
  const existingAgi = formRecord && "priorYearAgiCents" in formRecord ? formRecord.priorYearAgiCents : undefined;
  const existingStatus = formRecord && "priorYearFilingStatus" in formRecord ? formRecord.priorYearFilingStatus : undefined;
  const summaryFilingStatus = summary.filingStatus;
  const hasTax = existingTax !== undefined || summary.totalTaxCents !== undefined;
  const needs2210 =
    (form === undefined || formRecord !== undefined) &&
    hasTax &&
    ((summary.totalTaxCents !== undefined && existingTax === undefined) ||
      (summary.agiCents !== undefined && existingAgi === undefined) ||
      (summaryFilingStatus !== undefined && existingStatus === undefined));
  const priorYearFilingStatus = existingStatus ?? summaryFilingStatus;
  return {
    ...existing,
    ...st,
    ...lt,
    ...qbi,
    ...(needs2210
      ? {
          form2210: {
            ...formRecord,
            priorYearTaxCents: existingTax === undefined ? summary.totalTaxCents : existingTax,
            ...(existingAgi !== undefined
              ? { priorYearAgiCents: existingAgi }
              : summary.agiCents !== undefined
                ? { priorYearAgiCents: summary.agiCents }
                : {}),
            ...(priorYearFilingStatus !== undefined ? { priorYearFilingStatus } : {}),
          },
        }
      : {}),
  };
}
