import { type nativeReturnBudget, verifyStatementTotals } from "../ai/index.js";
import { rereadCrossfootPages } from "./crossfoot-repair.js";
import type { PageWorkItem } from "./native-pdf/native-pdf-pages.js";
import { resolveSupplementalDetail } from "./native-pdf/native-pdf-supplemental.js";
import type { DetailRepair, IngestPipelineDeps, PageStageResult } from "./types.js";

function applyInheritedAccounts(
  verifiedPages: ReadonlySet<number>,
  kept: readonly { detail?: { accountLast4?: string }; account?: string; pageIndex: number }[],
): void {
  for (const row of kept) {
    if (row.detail && verifiedPages.has(row.pageIndex) && row.account) row.detail.accountLast4 ??= row.account;
  }
}

export async function repairDocumentPages(input: {
  items: readonly PageWorkItem[];
  resultMap: Map<PageWorkItem, PageStageResult>;
  supplemental: Map<PageWorkItem, DetailRepair>;
  pending: Map<PageWorkItem, DetailRepair>;
  deps: IngestPipelineDeps;
  pageDeps: IngestPipelineDeps;
  budget: ReturnType<typeof nativeReturnBudget>;
  taxYear: number;
  onPageSpan: (item: PageWorkItem, span: PageStageResult["pageSpan"]) => void;
}): Promise<void> {
  const { items, resultMap, supplemental, pending, deps, pageDeps, budget, taxYear, onPageSpan } = input;
  await resolveSupplementalDetail(items, resultMap, supplemental, pending, pageDeps, (item, result) => onPageSpan(item, result.pageSpan));
  const verifyItems = () =>
    verifyStatementTotals(
      items.flatMap((item) => {
        const page = resultMap.get(item)?.nativePage;
        return page ? [{ page, pageIndex: item.pageIndex }] : [];
      }),
      new Set(items.filter((item) => pending.has(item)).map((item) => item.pageIndex)),
    );
  for (let round = 0; round <= 2 && items.some((item) => pending.has(item)); round++) {
    const { verifiedPages, kept } = verifyItems();
    const targets = items.filter((item) => pending.has(item) && !verifiedPages.has(item.pageIndex));
    if (!targets.length) {
      applyInheritedAccounts(verifiedPages, kept);
      break;
    }
    for (const item of targets) {
      const repair = pending.get(item);
      if (!repair) continue;
      pending.delete(item);
      let warning: string | undefined;
      if (round === 2) {
        warning = "still needs verification after two repair rounds.";
      } else {
        pageDeps.signal?.throwIfAborted();
        try {
          await deps.beforeModelRepair?.();
        } catch {
          pageDeps.signal?.throwIfAborted();
          warning = "needs human review because the spend check blocked verification.";
        }
      }
      if (warning) {
        const unresolved = resultMap.get(item);
        if (!unresolved) continue;
        delete unresolved.nativePage;
        unresolved.pagesNeedingReview = 1;
        unresolved.audit.needsHumanReview = true;
        unresolved.audit.outcome = "unresolved";
        unresolved.importWarnings.push({ filename: `Document ${item.documentIndex}`, message: `Page ${item.pageIndex + 1} ${warning}` });
        continue;
      }
      const result = await repair.resume();
      resultMap.set(item, result);
      onPageSpan(item, result.pageSpan);
    }
  }
  if (items.some((item) => pending.has(item))) {
    const { verifiedPages, kept } = verifyItems();
    applyInheritedAccounts(verifiedPages, kept);
  }
  for (const item of items) {
    if (!pending.has(item)) continue;
    const result = resultMap.get(item);
    if (!result) continue;
    result.audit.detailGate = "deferred_verified";
  }
  await rereadCrossfootPages(items, resultMap, pageDeps, budget, taxYear);
}
