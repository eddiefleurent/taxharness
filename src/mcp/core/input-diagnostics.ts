export { findUnknownKeys, safeKeyLabel, taxInputJsonSchema, unknownKeyIssues } from "../../pipeline/input/unknown-keys.js";

import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { filingReadiness, warningReadinessPolicy } from "../../tax/index.js";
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
const MIXED_RETURN_WAGE_SUSPECT_CENTS = 200_000;
const NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS = 10_000;

function hasCentScaleAmount(input: TaxReturnInput): boolean {
  const isCentScale = (cents: number | undefined) =>
    cents !== undefined && Number.isSafeInteger(cents) && Math.abs(cents) >= WHOLE_DOLLAR_SUSPECT_CENTS;
  if (
    input.w2s.some(
      (w2) => isCentScale(w2.box1WagesCents) || isCentScale(w2.box2FedWithheldCents) || isCentScale(w2.box16StateWagesCents),
    ) ||
    input.form1099Ints.some((f) => isCentScale(f.box1InterestCents) || isCentScale(f.box3UsTreasuryInterestCents)) ||
    input.form1099Divs.some((f) => isCentScale(f.box1aOrdinaryDividendsCents) || isCentScale(f.usTreasuryDividendCents)) ||
    input.form1099Rs.some((f) => isCentScale(f.box1GrossDistributionCents) || isCentScale(f.box2aTaxableAmountCents)) ||
    input.ssa1099s.some((f) => isCentScale(f.box5NetBenefitsCents)) ||
    input.form1099Necs.some((f) => isCentScale(f.box1NonemployeeCompensationCents)) ||
    input.form1099Miscs.some(
      (f) =>
        isCentScale(f.box1RentsCents) ||
        isCentScale(f.box2RoyaltiesCents) ||
        isCentScale(f.box3OtherIncomeCents) ||
        isCentScale(f.box5FishingBoatProceedsCents) ||
        isCentScale(f.box6MedicalHealthCarePaymentsCents),
    ) ||
    input.form1099Gs.some((f) => isCentScale(f.box1UnemploymentCents)) ||
    input.form1099Ks.some((f) => isCentScale(f.box1aGrossAmountCents)) ||
    input.formW2Gs.some((f) => isCentScale(f.box1GrossWinningsCents)) ||
    input.capitalLots.some((lot) => isCentScale(lot.proceedsCents) || isCentScale(lot.costBasisCents)) ||
    (input.scheduleCBusinesses ?? []).some((b) => isCentScale(b.grossReceiptsCents)) ||
    (input.form1098s ?? []).some((f) => isCentScale(f.box1MortgageInterestCents) || isCentScale(f.box10PropertyTaxesCents))
  ) {
    return true;
  }
  return (
    isCentScale(input.scheduleCNetProfitCents) ||
    isCentScale(input.spouseScheduleCNetProfitCents) ||
    isCentScale(input.scheduleEOrdinaryIncomeCents) ||
    isCentScale(input.additionalIncomeCents) ||
    isCentScale(input.gamblingWinningsCents) ||
    isCentScale(input.itemizedDeductionsCents) ||
    isCentScale(input.scheduleA?.mortgageInterestCents) ||
    isCentScale(input.scheduleA?.stateAndLocalTaxesCents) ||
    isCentScale(input.scheduleA?.realEstateTaxesCents) ||
    isCentScale(input.scheduleA?.charitableCashCents)
  );
}

export function unitSanityHints(input: TaxReturnInput): string[] {
  const hasCentScale = hasCentScaleAmount(input);
  const hints: string[] = [];
  let flaggedCount = 0;
  const suspectWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < WHOLE_DOLLAR_SUSPECT_CENTS;
  const suspectNonWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS;
  const flag = (label: string, cents: number | undefined, predicate: (value: number) => boolean = suspectNonWage) => {
    if (cents === undefined || !predicate(cents)) return;
    flaggedCount += 1;
    if (hints.length < MAX_UNIT_HINTS) {
      hints.push(`${label} is ${formatUsd(cents)} — confirm amounts are in integer cents, not whole dollars`);
    }
  };
  const suspectW2Box1 = (w2: TaxReturnInput["w2s"][number]): boolean => {
    if (!suspectWage(w2.box1WagesCents)) return false;
    if (!hasCentScale) return true;
    const sameW2CentScale =
      w2.box2FedWithheldCents >= WHOLE_DOLLAR_SUSPECT_CENTS || (w2.box16StateWagesCents ?? 0) >= WHOLE_DOLLAR_SUSPECT_CENTS;
    return sameW2CentScale || w2.box1WagesCents < MIXED_RETURN_WAGE_SUSPECT_CENTS;
  };
  input.w2s.forEach((w2, index) => {
    if (!suspectW2Box1(w2)) return;
    flag(`W-2 #${index + 1} box1WagesCents`, w2.box1WagesCents, suspectWage);
    flag(`W-2 #${index + 1} box2FedWithheldCents`, w2.box2FedWithheldCents, suspectWage);
  });
  if (!hasCentScale) {
    const nonWageFields: Array<[string, number | undefined]> = [
      ...input.form1099Ints.flatMap(
        (form, index): Array<[string, number | undefined]> => [
          [`1099-INT #${index + 1} box1InterestCents`, form.box1InterestCents],
          [`1099-INT #${index + 1} box3UsTreasuryInterestCents`, form.box3UsTreasuryInterestCents],
        ],
      ),
      ...input.form1099Divs.flatMap(
        (form, index): Array<[string, number | undefined]> => [
          [`1099-DIV #${index + 1} box1aOrdinaryDividendsCents`, form.box1aOrdinaryDividendsCents],
          [`1099-DIV #${index + 1} usTreasuryDividendCents`, form.usTreasuryDividendCents],
        ],
      ),
      ...input.form1099Necs.map((nec, index): [string, number | undefined] => [
        `1099-NEC #${index + 1} box1NonemployeeCompensationCents`,
        nec.box1NonemployeeCompensationCents,
      ]),
      ...input.form1099Miscs.flatMap(
        (form, index): Array<[string, number | undefined]> => [
          [`1099-MISC #${index + 1} box1RentsCents`, form.box1RentsCents],
          [`1099-MISC #${index + 1} box2RoyaltiesCents`, form.box2RoyaltiesCents],
          [`1099-MISC #${index + 1} box3OtherIncomeCents`, form.box3OtherIncomeCents],
          [`1099-MISC #${index + 1} box5FishingBoatProceedsCents`, form.box5FishingBoatProceedsCents],
          [`1099-MISC #${index + 1} box6MedicalHealthCarePaymentsCents`, form.box6MedicalHealthCarePaymentsCents],
        ],
      ),
      ...input.form1099Gs.map((form, index): [string, number | undefined] => [
        `1099-G #${index + 1} box1UnemploymentCents`,
        form.box1UnemploymentCents,
      ]),
      ...input.form1099Ks.map((form, index): [string, number | undefined] => [
        `1099-K #${index + 1} box1aGrossAmountCents`,
        form.box1aGrossAmountCents,
      ]),
      ...input.formW2Gs.map((form, index): [string, number | undefined] => [
        `W-2G #${index + 1} box1GrossWinningsCents`,
        form.box1GrossWinningsCents,
      ]),
      ...input.capitalLots.flatMap(
        (lot, index): Array<[string, number | undefined]> => [
          [`capitalLots #${index + 1} proceedsCents`, lot.proceedsCents],
          [`capitalLots #${index + 1} costBasisCents`, lot.costBasisCents],
        ],
      ),
      ["scheduleCNetProfitCents", input.scheduleCNetProfitCents > 0 ? input.scheduleCNetProfitCents : undefined],
      ["scheduleEOrdinaryIncomeCents", input.scheduleEOrdinaryIncomeCents > 0 ? input.scheduleEOrdinaryIncomeCents : undefined],
      ["additionalIncomeCents", input.additionalIncomeCents > 0 ? input.additionalIncomeCents : undefined],
      ["gamblingWinningsCents", input.gamblingWinningsCents],
    ];
    const hasStrongDollarSignal = flaggedCount > 0 || nonWageFields.some(([, cents]) => cents !== undefined && suspectNonWage(cents));
    if (hasStrongDollarSignal) {
      for (const [label, cents] of nonWageFields) flag(label, cents, suspectWage);
    }
  }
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
  const readiness = filingReadiness(input, result);
  const attachFieldPath = (reason: SanitizedDiagnostic): BlockingReason => {
    const fieldPath = fieldPathFor(reason.code);
    return { ...reason, ...(fieldPath ? { fieldPath } : {}) };
  };
  const blockingReasons = sanitizeDiagnostics(readiness.reasons, sanitize).map(attachFieldPath);
  const manualSteps = sanitizeDiagnostics(readiness.manualSteps, sanitize).map(attachFieldPath);
  return { filingReadiness: readiness.status, blockingReasons, manualSteps };
}
