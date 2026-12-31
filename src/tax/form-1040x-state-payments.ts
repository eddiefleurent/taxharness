import type { AmendmentReport } from "./form-1040x.js";

export function statesMissingPaymentHistory(report: AmendmentReport, statePayments?: Readonly<Record<string, unknown>>): string[] {
  return report.states
    .filter((s) => s.missingPaymentHistory === true && (statePayments === undefined || !Object.hasOwn(statePayments, s.code)))
    .map((s) => s.code);
}
