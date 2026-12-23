import type { Form3921Record, Form3922Record } from "../ai/index.js";
import type { PageAuditRecord } from "./types.js";

type Warning = { filename: string; message: string };

export function incompleteEquityWarnings(form3921s: readonly Form3921Record[], form3922s: readonly Form3922Record[]): Warning[] {
  const warnings: Warning[] = [];
  const incomplete3921 = form3921s.filter((record) => record.pricesIncomplete).length;
  if (incomplete3921 > 0) {
    warnings.push({
      filename: "Form 3921",
      message:
        `${incomplete3921} Form 3921 record(s) are missing the exercise price, fair market value, or share count. ` +
        "The ISO bargain element was not computed ($0.00 used). Enter the missing boxes before you file.",
    });
  }
  const incomplete3922 = form3922s.filter((record) => record.pricesIncomplete).length;
  if (incomplete3922 > 0) {
    warnings.push({
      filename: "Form 3922",
      message:
        `${incomplete3922} Form 3922 record(s) are missing the purchase price, fair market value, or share count. ` +
        "The ESPP discount was not computed ($0.00 used). Enter the missing boxes before you file.",
    });
  }
  return warnings;
}

export function skippedSummaryWarnings(
  audit: readonly PageAuditRecord[],
  imported: { interestOrDividendForms: number; digitalAssetLots: number },
): Warning[] {
  const skipped = (reason: PageAuditRecord["skipReason"]) => audit.filter((page) => page.skipReason === reason).length;
  const warnings: Warning[] = [];
  const rollups = skipped("rollup_total");
  if (rollups > 0 && imported.interestOrDividendForms === 0) {
    warnings.push({
      filename: "Rollup totals",
      message:
        `${rollups} combined 1099-INT/1099-DIV totals page(s) were skipped as rollups and no itemized 1099-INT or ` +
        "1099-DIV records were imported. Interest and dividends may be missing. Review before filing.",
    });
  }
  const summaries = skipped("digital_asset_summary");
  if (summaries > 0 && imported.digitalAssetLots === 0) {
    warnings.push({
      filename: "Digital asset summary",
      message:
        `${summaries} Form 1099-DA summary page(s) were skipped and no digital asset lots were imported. ` +
        "Upload the per-transaction detail or a crypto CSV, or crypto gains may be missing. Review before filing.",
    });
  }
  return warnings;
}

export function nativeDuplicateLotWarning(
  documentIndex: number,
  pageIndex: number,
  kind: "1099_b" | "crypto",
  droppedCount: number,
): Warning {
  const form = kind === "crypto" ? "Form 1099-DA" : "Form 1099-B";
  const countLabel = droppedCount === 1 ? `1 duplicate ${form} lot` : `${droppedCount} duplicate ${form} lots`;
  const verb = droppedCount === 1 ? "was collapsed as an identical duplicate" : "were collapsed as identical duplicates";
  return {
    filename: `Document ${documentIndex}`,
    message:
      `Page ${pageIndex + 1} of document ${documentIndex}: ${countLabel} from native PDF extraction ` +
      `${verb} and not imported twice. Verify totals on the source page before filing.`,
  };
}

export interface UnsupportedFormEntry {
  label: string;
  pages: number[];
}

type UnsupportedFormTracker = Map<string, UnsupportedFormEntry>;

function normalizeUnsupportedFormKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

export function recordUnsupportedForms(tracker: UnsupportedFormTracker, forms: readonly string[], pageNumber: number): void {
  for (const raw of forms) {
    const label = raw.trim() || "tax form";
    const key = normalizeUnsupportedFormKey(label);
    const existing = tracker.get(key);
    if (existing) {
      if (!existing.pages.includes(pageNumber)) existing.pages.push(pageNumber);
    } else {
      tracker.set(key, { label, pages: [pageNumber] });
    }
  }
}

export function flushUnsupportedFormWarnings(tracker: UnsupportedFormTracker, documentIndex: number): Warning[] {
  const warnings: Warning[] = [];
  for (const { label, pages } of tracker.values()) {
    const sorted = [...pages].sort((a, b) => a - b);
    const location = sorted.length === 1 ? `page ${sorted[0]}` : `pages ${sorted.join(", ")}`;
    warnings.push({
      filename: `Document ${documentIndex}`,
      message:
        `Unsupported tax form detected (${label}) on ${location} of document ${documentIndex}. ` +
        "This form is not included in the tax calculation. Review before filing.",
    });
  }
  tracker.clear();
  return warnings;
}
