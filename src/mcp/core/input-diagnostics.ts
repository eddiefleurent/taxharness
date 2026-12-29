export { findUnknownKeys, safeKeyLabel, taxInputJsonSchema, unknownKeyIssues } from "../../pipeline/input/unknown-keys.js";

import {
  attachedIrsFormSet,
  evaluateExportReadiness,
  hasFormTemplateForYear,
  SUPPORTING_FORMS,
  supportingTemplateKey,
  triggeredSupportingForms,
} from "../../export/index.js";
import type { EngineWarning } from "../../tax/core/engine-warning.js";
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
const MIXED_RETURN_WAGE_SUSPECT_CENTS = 100_000;
const NON_WAGE_CENT_SCALE_CENTS = 100_000;
const NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS = 10_000;

function hasNonWageAmountAtLeast(input: TaxReturnInput, thresholdCents: number): boolean {
  const atLeast = (cents: number | undefined) => cents !== undefined && Number.isSafeInteger(cents) && Math.abs(cents) >= thresholdCents;
  if (
    input.form1099Ints.some((f) => atLeast(f.box1InterestCents) || atLeast(f.box3UsTreasuryInterestCents)) ||
    input.form1099Divs.some((f) => atLeast(f.box1aOrdinaryDividendsCents) || atLeast(f.usTreasuryDividendCents)) ||
    input.form1099Rs.some((f) => atLeast(f.box1GrossDistributionCents) || atLeast(f.box2aTaxableAmountCents)) ||
    input.ssa1099s.some((f) => atLeast(f.box5NetBenefitsCents)) ||
    input.form1099Necs.some((f) => atLeast(f.box1NonemployeeCompensationCents)) ||
    input.form1099Miscs.some(
      (f) =>
        atLeast(f.box1RentsCents) ||
        atLeast(f.box2RoyaltiesCents) ||
        atLeast(f.box3OtherIncomeCents) ||
        atLeast(f.box5FishingBoatProceedsCents) ||
        atLeast(f.box6MedicalHealthCarePaymentsCents),
    ) ||
    input.form1099Gs.some((f) => atLeast(f.box1UnemploymentCents)) ||
    input.form1099Ks.some((f) => atLeast(f.box1aGrossAmountCents)) ||
    input.formW2Gs.some((f) => atLeast(f.box1GrossWinningsCents)) ||
    input.capitalLots.some((lot) => atLeast(lot.proceedsCents) || atLeast(lot.costBasisCents)) ||
    (input.scheduleCBusinesses ?? []).some((b) => atLeast(b.grossReceiptsCents)) ||
    (input.form1098s ?? []).some((f) => atLeast(f.box1MortgageInterestCents) || atLeast(f.box10PropertyTaxesCents))
  ) {
    return true;
  }
  return (
    atLeast(input.scheduleCNetProfitCents) ||
    atLeast(input.spouseScheduleCNetProfitCents) ||
    atLeast(input.scheduleEOrdinaryIncomeCents) ||
    atLeast(input.additionalIncomeCents) ||
    atLeast(input.gamblingWinningsCents) ||
    atLeast(input.itemizedDeductionsCents) ||
    atLeast(input.scheduleA?.mortgageInterestCents) ||
    atLeast(input.scheduleA?.stateAndLocalTaxesCents) ||
    atLeast(input.scheduleA?.realEstateTaxesCents) ||
    atLeast(input.scheduleA?.charitableCashCents)
  );
}

function hasCentScaleAmount(input: TaxReturnInput): boolean {
  const isCentScale = (cents: number | undefined) =>
    cents !== undefined && Number.isSafeInteger(cents) && Math.abs(cents) >= WHOLE_DOLLAR_SUSPECT_CENTS;
  return (
    input.w2s.some(
      (w2) =>
        isCentScale(w2.box1WagesCents) ||
        isCentScale(w2.box2FedWithheldCents) ||
        isCentScale(w2.box3SsWagesCents) ||
        isCentScale(w2.box5MedicareWagesCents) ||
        isCentScale(w2.box16StateWagesCents),
    ) || hasNonWageAmountAtLeast(input, WHOLE_DOLLAR_SUSPECT_CENTS)
  );
}

export function unitSanityHints(input: TaxReturnInput): string[] {
  const hasCentScale = hasCentScaleAmount(input);
  const hints: string[] = [];
  let flaggedCount = 0;
  const suspectWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < WHOLE_DOLLAR_SUSPECT_CENTS;
  const suspectNonWage = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < NON_WAGE_WHOLE_DOLLAR_SUSPECT_CENTS;
  const suspectLotUnderNonWageScale = (cents: number) => Number.isSafeInteger(cents) && cents > 0 && cents < NON_WAGE_CENT_SCALE_CENTS;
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
      w2.box2FedWithheldCents >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      w2.box3SsWagesCents >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      (w2.box5MedicareWagesCents ?? 0) >= WHOLE_DOLLAR_SUSPECT_CENTS ||
      (w2.box16StateWagesCents ?? 0) >= WHOLE_DOLLAR_SUSPECT_CENTS;
    return sameW2CentScale || w2.box1WagesCents < MIXED_RETURN_WAGE_SUSPECT_CENTS;
  };
  input.w2s.forEach((w2, index) => {
    if (!suspectW2Box1(w2)) return;
    flag(`W-2 #${index + 1} box1WagesCents`, w2.box1WagesCents, suspectWage);
    flag(`W-2 #${index + 1} box2FedWithheldCents`, w2.box2FedWithheldCents, suspectWage);
  });
  if (!hasCentScale && !hasNonWageAmountAtLeast(input, NON_WAGE_CENT_SCALE_CENTS)) {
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
      ["scheduleCNetProfitCents", input.scheduleCNetProfitCents > 0 ? input.scheduleCNetProfitCents : undefined],
      ["scheduleEOrdinaryIncomeCents", input.scheduleEOrdinaryIncomeCents > 0 ? input.scheduleEOrdinaryIncomeCents : undefined],
      ["additionalIncomeCents", input.additionalIncomeCents > 0 ? input.additionalIncomeCents : undefined],
      ["gamblingWinningsCents", input.gamblingWinningsCents],
    ];
    const capitalLotFields: Array<[string, number | undefined]> = input.capitalLots.flatMap(
      (lot, index): Array<[string, number | undefined]> => [
        [`capitalLots #${index + 1} proceedsCents`, lot.proceedsCents],
        [`capitalLots #${index + 1} costBasisCents`, lot.costBasisCents],
      ],
    );
    const hasStrongDollarSignal =
      flaggedCount > 0 ||
      nonWageFields.some(([, cents]) => cents !== undefined && suspectNonWage(cents)) ||
      capitalLotFields.some(([, cents]) => cents !== undefined && suspectNonWage(cents));
    for (const [label, cents] of nonWageFields) flag(label, cents, suspectNonWage);
    const lotPredicate = hasStrongDollarSignal ? suspectLotUnderNonWageScale : suspectNonWage;
    for (const [label, cents] of capitalLotFields) flag(label, cents, lotPredicate);
  }
  if (flaggedCount > 0) {
    hints.push(
      `Summary: ${flaggedCount} amount(s) look like whole dollars rather than integer cents — convert dollars to cents (e.g. $85,000 = 8500000) and confirm every flagged field.`,
    );
  }
  return hints;
}

export const STATE_SUPERSEDED_BY_PART_YEAR_CODE = "STATE_SUPERSEDED_BY_PART_YEAR_STATES";

export function partYearStateSupersessionWarning(
  input: Pick<TaxReturnInput, "state" | "partYearStates">,
  existingWarnings: readonly { code: string }[] = [],
): { code: string; message: string } | null {
  const entries = input.partYearStates;
  if (!entries || entries.length === 0 || input.state === "none") return null;
  if (entries.some((entry) => entry.state === input.state)) return null;
  if (existingWarnings.some((warning) => warning.code === "STATE_NOT_IN_PART_YEAR_STATES")) return null;
  const listed = entries.map((entry) => entry.state).join(", ");
  return {
    code: STATE_SUPERSEDED_BY_PART_YEAR_CODE,
    message: `partYearStates (${listed}) replaces full-year state (${input.state}), so no ${input.state} return is calculated. Add ${input.state} to partYearStates (e.g. residency: "full_year" or "part_year") to include it, or set state to "none".`,
  };
}

export function mcpReturnWarnings<T extends { code: string; message: string }>(
  input: Pick<TaxReturnInput, "state" | "partYearStates">,
  warnings: readonly T[],
): Array<{ code: string; message: string }> {
  const extra = partYearStateSupersessionWarning(input, warnings);
  return extra ? [...warnings, extra] : [...warnings];
}

export function stateScopeHints(input: Pick<TaxReturnInput, "state" | "partYearStates">): string[] {
  const warning = partYearStateSupersessionWarning(input);
  return warning ? [warning.message] : [];
}

const BLOCKER_FIELD_PATHS: ReadonlyMap<string, string> = new Map([
  ["W2_CODE_W_HSA_COVERAGE_MISSING", "hsa"],
  ["FORM_1099G_STATE_REFUND_REVIEW", "priorYearStateRefundWorksheet"],
  ["FORM_8615_PARENT_INFO_MISSING", "form8615"],
  ["FORM_8615_SIBLING_PREFERENTIAL_REVIEW", "form8615.otherChildrenPreferentialIncome"],
  ["FORM_2210_UNDERPAYMENT_REVIEW", "form2210"],
  ["FORM_2210_PENALTY_UNRESOLVED", "form2210"],
  ["MFS_SPOUSE_ITEMIZING_CHECK", "spouseItemizes"],
  ["FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW", "privateActivityBondAmtConfirmed"],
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

function warningTargetFieldPath(warning: EngineWarning): string | undefined {
  const target = warning.target;
  if (!target?.group) return undefined;
  const base = target.index !== undefined ? `${target.group}[${target.index}]` : target.group;
  return target.field ? `${base}.${target.field}` : base;
}

function warningFieldPathsByCode(warnings: readonly EngineWarning[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const warning of warnings) {
    if (paths.has(warning.code)) continue;
    const path = warningTargetFieldPath(warning);
    if (path) paths.set(warning.code, path);
  }
  return paths;
}

export function attachBlockerFieldPaths(
  items: readonly SanitizedDiagnostic[],
  warningPaths?: ReadonlyMap<string, string>,
): BlockingReason[] {
  return items.map((item) => {
    const fieldPath = warningPaths?.get(item.code) ?? fieldPathFor(item.code);
    return { ...item, ...(fieldPath ? { fieldPath } : {}) };
  });
}

function autoAttachedManualSteps(input: TaxReturnInput, result: TaxCalculationResult, triggered: readonly string[]): SanitizedDiagnostic[] {
  const steps: SanitizedDiagnostic[] = [];
  if (triggered.includes("f1040s1a")) {
    const def = SUPPORTING_FORMS.f1040s1a;
    const mapper = def.mapByYear?.[input.taxYear] ?? def.map;
    for (const step of mapper(input, result).manualSteps) {
      if (step.code.startsWith("SCHEDULE_1A_VEHICLE_VIN")) steps.push(step);
    }
  }
  return steps;
}

export function readinessReport(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  sanitize: (message: string) => string,
): ReadinessReport {
  const triggered = triggeredSupportingForms(input, result, { parsedInput: input }).filter((key) =>
    hasFormTemplateForYear(input.taxYear, supportingTemplateKey(key)),
  );
  const { readiness } = evaluateExportReadiness(input, result, { parsedInput: input, attachedForms: attachedIrsFormSet(triggered) });
  const warningPaths = warningFieldPathsByCode(result.warnings);
  const blockingReasons = attachBlockerFieldPaths(sanitizeDiagnostics(readiness.reasons, sanitize), warningPaths);
  const baseSteps = [...readiness.manualSteps, ...autoAttachedManualSteps(input, result, triggered)];
  const manualSteps = attachBlockerFieldPaths(sanitizeDiagnostics(baseSteps, sanitize), warningPaths);
  return { filingReadiness: readiness.status, blockingReasons, manualSteps };
}
