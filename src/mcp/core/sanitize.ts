import { STATIC_DIAGNOSTIC_MESSAGES } from "../../redaction/diagnostic-catalog.js";

export {
  type ComplexityLimits,
  collectCallerLabels,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  sanitizeDiagnosticMessage,
  sanitizeIssues,
} from "../../pipeline/input/sanitize.js";

const MAX_SANITIZED_DIAGNOSTICS = 200;
export interface SanitizedDiagnostic {
  code: string;
  message: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

export function sanitizeDiagnostics(
  items: readonly { code: string; message: string; confirmable?: boolean; confirmLabel?: string }[],
  sanitize: (message: string) => string,
): SanitizedDiagnostic[] {
  return items.slice(0, MAX_SANITIZED_DIAGNOSTICS).map(({ code, message, confirmable, confirmLabel }) => {
    const staticMessage = Object.hasOwn(STATIC_DIAGNOSTIC_MESSAGES, code) ? STATIC_DIAGNOSTIC_MESSAGES[code] : undefined;
    return {
      code,
      message: staticMessage ?? sanitize(message),
      ...(confirmable !== undefined ? { confirmable } : {}),
      ...(confirmLabel !== undefined ? { confirmLabel: sanitize(confirmLabel) } : {}),
    };
  });
}
