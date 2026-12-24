import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { type FilingReadiness, type FilingReadinessOptions, type FilingReadinessReason, filingReadiness } from "../tax/index.js";
import { readinessHeaders } from "./readiness-headers.js";

export const EXPORT_BLOCKED_ERROR = "export_blocked_not_ready";

export interface ExportBlockedBody {
  error: typeof EXPORT_BLOCKED_ERROR;
  status: FilingReadiness["status"];
  reasons: FilingReadiness["reasons"];
  manualSteps: FilingReadiness["manualSteps"];
}

export type ExportGateResult =
  { ok: true; readiness: FilingReadiness; headers: Record<string, string> } | { ok: false; readiness: FilingReadiness; response: Response };

export function exportBlockedResponse(readiness: FilingReadiness): Response {
  const body: ExportBlockedBody = {
    error: EXPORT_BLOCKED_ERROR,
    status: readiness.status,
    reasons: readiness.reasons,
    manualSteps: readiness.manualSteps,
  };
  return new Response(JSON.stringify(body), {
    status: 422,
    headers: { ...readinessHeaders(readiness), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function evaluateExportGate(
  input: TaxReturnInputDraft | undefined,
  result: TaxCalculationResult,
  additionalReasons: readonly FilingReadinessReason[] = [],
  options?: FilingReadinessOptions,
): ExportGateResult {
  const readiness = filingReadiness(input, result, additionalReasons, options);
  const headers = readinessHeaders(readiness);
  if (readiness.status !== "ready") {
    return { ok: false, readiness, response: exportBlockedResponse(readiness) };
  }
  return { ok: true, readiness, headers };
}
