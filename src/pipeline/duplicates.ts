import type { IncomeIdentities } from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { saleMatchKey } from "./cross-format-warnings.js";
import type { IngestPipelineResult, PdfSource } from "./types.js";

export { crossFormatDuplicateWarnings, MAX_CROSS_FORMAT_WARNINGS } from "./cross-format-warnings.js";

const MAX_PDF_SALE_OVERLAP_WARNINGS = 10;

export function dedupeBrokerIncome<T extends Form1099Int | Form1099Div>(
  records: readonly T[],
  valueKey: (record: T) => string,
  pdfIdentities: IncomeIdentities,
  tabularIdentities: IncomeIdentities,
): T[] {
  const pdfCounts = new Map<string, number>();
  const tabularMatches = new Map<string, T[]>();
  for (const record of records) {
    const pdfIdentity = pdfIdentities.get(record);
    const identity = pdfIdentity ?? tabularIdentities.get(record);
    if (!identity) continue;
    const key = JSON.stringify([identity.account, valueKey({ ...record, payer: identity.payer })]);
    if (pdfIdentity) {
      pdfCounts.set(key, (pdfCounts.get(key) ?? 0) + 1);
    } else {
      const matches = tabularMatches.get(key) ?? [];
      matches.push(record);
      tabularMatches.set(key, matches);
    }
  }
  const dropped = new Set<T>();
  for (const [key, matches] of tabularMatches) {
    const only = matches.length === 1 ? matches[0] : undefined;
    if (only && pdfCounts.get(key) === 1) dropped.add(only);
  }
  return records.filter((record) => !dropped.has(record));
}

export interface PdfSalePage {
  documentIndex: number;
  pageIndex: number;
  source?: PdfSource;
  identity: string;
}

function pdfPageLabel(page: PdfSalePage): string {
  const physicalPage = page.source?.physicalPage;
  const position = physicalPage === undefined ? `section ${page.pageIndex + 1}` : `page ${physicalPage}`;
  return `PDF document ${page.documentIndex}, ${position}`;
}

export function pdfSaleOverlapWarnings(retainedPages: ReadonlyMap<CapitalLot, PdfSalePage>): IngestPipelineResult["importWarnings"] {
  const groups = new Map<string, Set<PdfSalePage>>();
  for (const [lot, page] of retainedPages) {
    const key = saleMatchKey(lot);
    const pages = groups.get(key) ?? new Set<PdfSalePage>();
    pages.add(page);
    groups.set(key, pages);
  }

  const warnings: IngestPipelineResult["importWarnings"] = [];
  const warnedPairs = new Set<string>();
  const review =
    "TaxHarness kept every lot. Compare the capital lots against the PDFs before filing. " +
    "If they include the same sale, reprocess with statements that list it once.";
  for (const group of groups.values()) {
    const match = matchingPagePair(group);
    if (!match) continue;
    const [first, second] = match;
    const firstLabel = pdfPageLabel(first);
    const secondLabel = pdfPageLabel(second);
    const pair = JSON.stringify([firstLabel, secondLabel].sort());
    if (warnedPairs.has(pair)) continue;
    if (warnings.length === MAX_PDF_SALE_OVERLAP_WARNINGS) {
      warnings.push({ filename: "1099-B", message: `More possible PDF sales overlaps need review. ${review}` });
      break;
    }
    warnedPairs.add(pair);
    warnings.push({
      filename: "1099-B",
      message: `Possible PDF sales overlap between ${firstLabel} and ${secondLabel}. ${review}`,
      sources: [first.source, second.source].filter((source) => source !== undefined),
    });
  }
  return warnings;
}

function matchingPagePair(pages: ReadonlySet<PdfSalePage>): [PdfSalePage, PdfSalePage] | undefined {
  const ordered = [...pages];
  for (const [index, first] of ordered.entries()) {
    for (let next = index + 1; next < ordered.length; next++) {
      const second = ordered[next];
      if (second && first.identity !== second.identity && !samePdfLocation(first, second)) return [first, second];
    }
  }
  return undefined;
}

function samePdfLocation(left: PdfSalePage, right: PdfSalePage): boolean {
  if (left.documentIndex !== right.documentIndex) return false;
  const leftPhysical = left.source?.physicalPage;
  const rightPhysical = right.source?.physicalPage;
  return leftPhysical === undefined || rightPhysical === undefined ? left.pageIndex === right.pageIndex : leftPhysical === rightPhysical;
}
