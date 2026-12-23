import type { FilingReadiness } from "../tax/index.js";

export function readinessHeaders(
  readiness: Pick<FilingReadiness, "status" | "reasons"> & { manualSteps?: FilingReadiness["manualSteps"] },
  stateFallbacks?: readonly string[],
): Record<string, string> {
  const fallbacks = stateFallbacks ?? [
    ...new Set((readiness.manualSteps ?? []).map((step) => step.code).filter((code) => code.startsWith("STATE_ACROFORM_"))),
  ];
  return {
    "X-TaxHarness-Readiness": readiness.status,
    "X-TaxHarness-Readiness-Reasons": readiness.reasons.map((reason) => reason.code).join(","),
    ...(fallbacks.length > 0 ? { "X-TaxHarness-State-Fallbacks": fallbacks.join(",") } : {}),
  };
}
