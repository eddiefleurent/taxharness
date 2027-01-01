import { type SanitizedDiagnostic, sanitizeDiagnostics as sanitizePipelineDiagnostics } from "../../pipeline/input/sanitize.js";
import { STATIC_DIAGNOSTIC_MESSAGES } from "../../redaction/diagnostic-catalog.js";
import { warningReadinessPolicy } from "../../tax/index.js";

export {
  type ComplexityLimits,
  collectCallerLabels,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  type SanitizedDiagnostic,
  sanitizeDiagnosticMessage,
  sanitizeIssues,
} from "../../pipeline/input/sanitize.js";

export function sanitizeDiagnostics(
  items: readonly { code: string; message: string; confirmable?: boolean; confirmLabel?: string }[],
  sanitize: (message: string) => string,
): SanitizedDiagnostic[] {
  return sanitizePipelineDiagnostics(items, sanitize, STATIC_DIAGNOSTIC_MESSAGES).map((entry, index) => {
    const instruction = warningReadinessPolicy(entry.code)?.manualStep;
    return instruction !== undefined && items[index]?.message === instruction ? { ...entry, message: instruction } : entry;
  });
}
