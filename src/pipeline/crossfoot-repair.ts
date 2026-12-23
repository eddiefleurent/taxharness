import {
  buildExtractUserPrompt,
  buildNativeExtractorRequestBody,
  diffNativePages,
  type nativeReturnBudget,
  parseNativeTranscription,
  resolveNativePdfModels,
  rethrowGatewayRedirect,
  transcribe,
  verifyStatementTotals,
  verifyW2Identities,
} from "../ai/index.js";
import { crossfootBoxes } from "./crossfoot.js";
import type { PageWorkItem } from "./native-pdf/native-pdf-pages.js";
import type { IngestPipelineDeps, PageStageResult } from "./types.js";

export async function rereadCrossfootPages(
  items: readonly PageWorkItem[],
  results: Map<PageWorkItem, PageStageResult>,
  deps: IngestPipelineDeps,
  budget: ReturnType<typeof nativeReturnBudget>,
  taxYear: number,
) {
  const pages = items.flatMap((item) => {
    const page = results.get(item)?.nativePage;
    return page ? [{ page, pageIndex: item.pageIndex }] : [];
  });
  const { mismatches } = verifyStatementTotals(pages, undefined, true);
  const model = deps.nativePdfModels?.escalation ?? resolveNativePdfModels().escalation;
  for (const item of items) {
    const result = results.get(item);
    const page = result?.nativePage;
    if (!result || !page || !item.nativePdf) continue;
    if (!mismatches.has(item.pageIndex) && !crossfootBoxes(page).length && !verifyW2Identities(page.w2s ?? [], taxYear).length) continue;
    if (result.audit.detailGate === "deferred_repaired" || result.audit.escalated) continue;
    deps.signal?.throwIfAborted();
    const blocked = (reason: string) => {
      result.pagesNeedingReview = 1;
      result.audit.needsHumanReview = true;
      result.importWarnings.push({
        filename: `Document ${item.documentIndex}`,
        message: `Page ${item.pageIndex + 1}: Crossfoot verification skipped because ${reason}. Review the printed amounts.`,
      });
    };
    if (!budget.available()) {
      blocked("the extraction budget was exhausted");
      continue;
    }
    try {
      await deps.beforeModelRepair?.();
    } catch {
      deps.signal?.throwIfAborted();
      blocked("the spend check failed");
      continue;
    }
    const prompt = buildExtractUserPrompt({ taxYear, pageNumber: item.pageIndex + 1, totalPages: item.nativePdf.pageCount });
    const body = buildNativeExtractorRequestBody(
      await item.nativePdf.pageUrl(item.pageIndex),
      `${prompt}\nIndependent re-read: transcribe all rows, amounts, categories and explicitly printed counts. Do not infer missing values or adjust amounts to force agreement.`,
      model,
    );
    const { result: reread, telemetry } = await transcribe(body, model, "escalation", deps.extractorConfig, parseNativeTranscription);
    budget.charge(telemetry);
    result.telemetry.push(telemetry);
    result.costUsd += telemetry.estimatedCostUsd;
    result.audit.totalCostUsd = result.costUsd;
    result.audit.escalated = true;
    await deps.onModelPageTelemetry?.([telemetry]);
    deps.signal?.throwIfAborted();
    if (telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, deps.extractorConfig.redirectFence);
    if (reread && diffNativePages(page, reread.page).length) {
      result.importWarnings.push({
        filename: `Document ${item.documentIndex}`,
        message: `Page ${item.pageIndex + 1}: The independent re-read differs. Original values were preserved; compare against the printed page.`,
      });
    }
  }
}
