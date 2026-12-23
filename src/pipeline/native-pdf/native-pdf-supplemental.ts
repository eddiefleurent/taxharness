import { accountOf, normalizePayerName } from "../../ai/index.js";
import type { DetailRepair, IngestPipelineDeps, PageStageResult } from "../types.js";

interface SupplementalItem {
  documentIndex: number;
  pageIndex: number;
}

type SummaryRow = { payerOrEmployerName?: string | null; accountLast4?: string | null; voided?: boolean | null };

function isImportable(row: object): boolean {
  if ("voided" in row && row.voided === true) return false;
  return Object.entries(row).some(([key, value]) => key.endsWith("Cents") && typeof value === "number" && value !== 0);
}

function payerOf(row: SummaryRow): string {
  const name = typeof row.payerOrEmployerName === "string" ? row.payerOrEmployerName : "";
  const normalized = normalizePayerName(name);
  return normalized === "" || normalized === "unknown" ? "" : normalized;
}

function deferredCoverage(
  results: Map<SupplementalItem, PageStageResult>,
  items: readonly SupplementalItem[],
  supplemental: Map<SupplementalItem, DetailRepair>,
  deferred: ReadonlyMap<SupplementalItem, unknown>,
): boolean {
  const payers = new Set<string>();
  const accounts = new Set<string>();
  const years = new Set<number>();
  let hasInterest = false;
  let hasDividend = false;
  for (const item of items) {
    if (supplemental.has(item) || deferred.has(item)) continue;
    const result = results.get(item);
    const page = result?.nativePage;
    if (!page || page.legibility === "illegible" || result.extractionFailure) continue;
    const ints = page.form1099Ints ?? [];
    const divs = page.form1099Divs ?? [];
    if (!ints.length && !divs.length) continue;
    if (page.taxYear == null) return false;
    years.add(page.taxYear);
    if (ints.some(isImportable)) hasInterest = true;
    if (divs.some(isImportable)) hasDividend = true;
    for (const row of [...ints, ...divs]) {
      const payer = payerOf(row);
      const account = accountOf(row);
      if (!payer || !account) return false;
      payers.add(payer);
      accounts.add(account);
    }
  }
  return hasInterest && hasDividend && payers.size === 1 && accounts.size === 1 && years.size === 1;
}

export async function resolveSupplementalDetail<T extends SupplementalItem>(
  items: readonly T[],
  results: Map<T, PageStageResult>,
  supplemental: Map<T, DetailRepair>,
  deferred: ReadonlyMap<T, unknown>,
  deps: Pick<IngestPipelineDeps, "signal" | "beforeModelRepair">,
  onResult: (item: T, result: PageStageResult) => void,
): Promise<void> {
  const targets = items.filter((item) => supplemental.has(item));
  if (!targets.length) return;
  const summarized = deferredCoverage(results, items, supplemental, deferred);
  for (const item of targets) {
    const repair = supplemental.get(item);
    if (!repair) continue;
    supplemental.delete(item);
    if (summarized) continue;
    deps.signal?.throwIfAborted();
    try {
      await deps.beforeModelRepair?.();
    } catch {
      deps.signal?.throwIfAborted();
      const unresolved = results.get(item);
      if (!unresolved) continue;
      unresolved.pagesNeedingReview = 1;
      unresolved.audit = {
        ...unresolved.audit,
        skippedAsNoise: false,
        outcome: "unresolved",
        needsHumanReview: true,
        detailGate: "supplemental_extracted",
      };
      delete unresolved.audit.skipReason;
      unresolved.importWarnings.push({
        filename: `Document ${item.documentIndex}`,
        message: `Page ${item.pageIndex + 1} needs human review because the spend check blocked extraction.`,
      });
      continue;
    }
    const result = await repair.resume();
    results.set(item, result);
    onResult(item, result);
  }
}
