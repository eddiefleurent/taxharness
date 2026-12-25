export { findUnknownKeys, safeKeyLabel, taxInputJsonSchema, unknownKeyIssues } from "../../pipeline/input/unknown-keys.js";

import { evaluateExportReadiness } from "../../export/index.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { warningReadinessPolicy } from "../../tax/index.js";
import { type SanitizedDiagnostic, sanitizeDiagnostics } from "./sanitize.js";

export interface BlockingReason {
  code: string;
  message: string;
  fieldPath?: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

interface ReadinessReport {
  filingReadiness: "ready" | "draft";
  blockingReasons: BlockingReason[];
  manualSteps: BlockingReason[];
}

const MAX_UNIT_HINTS = 25;
const WHOLE_DOLLAR_SUSPECT_CENTS = 1_000_000;
export function unitSanityHints(input: TaxReturnInput): string[] {
  const hints: string[] = [];
  let flaggedCount = 0;
  const suspect = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < WHOLE_DOLLAR_SUSPECT_CENTS;
  const flag = (label: string, cents: number | undefined) => {
    if (cents === undefined || !suspect(cents)) return;
    flaggedCount += 1;
    if (hints.length < MAX_UNIT_HINTS) {
      hints.push(`${label} is ${formatUsd(cents)} — confirm amounts are in integer cents, not whole dollars`);
    }
  };
  input.w2s.forEach((w2, index) => {
    flag(`W-2 #${index + 1} box1WagesCents`, w2.box1WagesCents);
    if (suspect(w2.box1WagesCents)) flag(`W-2 #${index + 1} box2FedWithheldCents`, w2.box2FedWithheldCents);
  });
  input.form1099Ints.forEach((form, index) => {
    flag(`1099-INT #${index + 1} box1InterestCents`, form.box1InterestCents);
    flag(`1099-INT #${index + 1} box3UsTreasuryInterestCents`, form.box3UsTreasuryInterestCents);
  });
  input.form1099Divs.forEach((form, index) => {
    flag(`1099-DIV #${index + 1} box1aOrdinaryDividendsCents`, form.box1aOrdinaryDividendsCents);
    flag(`1099-DIV #${index + 1} usTreasuryDividendCents`, form.usTreasuryDividendCents);
  });
  input.form1099Necs.forEach((nec, index) => {
    flag(`1099-NEC #${index + 1} box1NonemployeeCompensationCents`, nec.box1NonemployeeCompensationCents);
  });
  input.form1099Miscs.forEach((form, index) => {
    flag(`1099-MISC #${index + 1} box1RentsCents`, form.box1RentsCents);
    flag(`1099-MISC #${index + 1} box2RoyaltiesCents`, form.box2RoyaltiesCents);
    flag(`1099-MISC #${index + 1} box3OtherIncomeCents`, form.box3OtherIncomeCents);
    flag(`1099-MISC #${index + 1} box5FishingBoatProceedsCents`, form.box5FishingBoatProceedsCents);
    flag(`1099-MISC #${index + 1} box6MedicalHealthCarePaymentsCents`, form.box6MedicalHealthCarePaymentsCents);
  });
  input.form1099Gs.forEach((form, index) => {
    flag(`1099-G #${index + 1} box1UnemploymentCents`, form.box1UnemploymentCents);
  });
  input.form1099Ks.forEach((form, index) => {
    flag(`1099-K #${index + 1} box1aGrossAmountCents`, form.box1aGrossAmountCents);
  });
  input.formW2Gs.forEach((form, index) => {
    flag(`W-2G #${index + 1} box1GrossWinningsCents`, form.box1GrossWinningsCents);
  });
  input.capitalLots.forEach((lot, index) => {
    flag(`capitalLots #${index + 1} proceedsCents`, lot.proceedsCents);
    flag(`capitalLots #${index + 1} costBasisCents`, lot.costBasisCents);
  });
  flag("scheduleCNetProfitCents", input.scheduleCNetProfitCents > 0 ? input.scheduleCNetProfitCents : undefined);
  flag("scheduleEOrdinaryIncomeCents", input.scheduleEOrdinaryIncomeCents > 0 ? input.scheduleEOrdinaryIncomeCents : undefined);
  flag("additionalIncomeCents", input.additionalIncomeCents > 0 ? input.additionalIncomeCents : undefined);
  flag("gamblingWinningsCents", input.gamblingWinningsCents);
  if (flaggedCount > 0) {
    hints.push(
      `Summary: ${flaggedCount} amount(s) look like whole dollars rather than integer cents — convert dollars to cents (e.g. $85,000 = 8500000) and confirm every flagged field.`,
    );
  }
  return hints;
}

const BLOCKER_FIELD_PATHS: ReadonlyMap<string, string> = new Map([
  ["W2_CODE_W_HSA_COVERAGE_MISSING", "hsa"],
  ["FORM_1099G_STATE_REFUND_REVIEW", "priorYearStateRefundWorksheet"],
  ["FORM_8615_PARENT_INFO_MISSING", "form8615"],
  ["FORM_8615_SIBLING_PREFERENTIAL_REVIEW", "form8615.otherChildrenPreferentialIncome"],
]);

export function fieldPathFor(code: string): string | undefined {
  const mapped = BLOCKER_FIELD_PATHS.get(code);
  if (mapped !== undefined) return mapped;
  if (code === "CENTS_ESTIMATE") return "roundingMode";
  if (code.startsWith("DEPENDENT_CREDIT_")) return "federalDependentCredits";
  if (code === "W2_OWNER_UNCONFIRMED" || code === "W2_STATE_MISSING") return "w2s";
  if (warningReadinessPolicy(code)?.disposition === "confirmable") return "reviewedWarnings";
  return undefined;
}

export function readinessReport(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  sanitize: (message: string) => string,
): ReadinessReport {
  const { readiness } = evaluateExportReadiness(input, result, { parsedInput: input });
  const attachFieldPath = (reason: SanitizedDiagnostic): BlockingReason => {
    const fieldPath = fieldPathFor(reason.code);
    return { ...reason, ...(fieldPath ? { fieldPath } : {}) };
  };
  const blockingReasons = sanitizeDiagnostics(readiness.reasons, sanitize).map(attachFieldPath);
  const manualSteps = sanitizeDiagnostics(readiness.manualSteps, sanitize).map(attachFieldPath);
  return { filingReadiness: readiness.status, blockingReasons, manualSteps };
}
