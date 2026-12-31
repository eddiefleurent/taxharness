import type { AmendmentReport } from "./form-1040x.js";

export function statesMissingPaymentHistory(report: AmendmentReport, statePayments: Readonly<Record<string, unknown>> = {}): string[] {
  return report.states
    .filter((s) => s.changed && s.settlement !== null && !Object.hasOwn(statePayments, s.code))
    .filter((s) => report.warnings.some((w) => w.startsWith(`Missing amendment.statePayments.${s.code}:`)))
    .map((s) => s.code);
}
