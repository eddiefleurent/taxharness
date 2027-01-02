import { RECORD_KINDS } from "../pipeline/return-merge.js";
import { isRecord } from "../tax/core/guards.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";

const CARRYOVER_INVALIDATING_FIELDS = [
  "filingStatus",
  "priorShortTermLossCarryforwardCents",
  "priorLongTermLossCarryforwardCents",
  "priorQbiLossCarryforwardCents",
  "priorQbiSstbLossCarryforwardCents",
  "priorYearAmtCreditCents",
  "priorForeignTaxCreditCarryforwardCents",
  "priorForeignGeneralTaxCreditCarryforwardCents",
  "priorForeignBranchTaxCreditCarryforwardCents",
  "priorYearSuspendedPassiveLossCents",
  "priorYearNonActivePassiveLossCents",
  "form8606",
  "spouseForm8606",
  "nolCarryforward",
  "foreignTaxCreditVintages",
  ...RECORD_KINDS,
  "form1099Qs",
] as const;

function safeCentValue(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function sumRecordFieldCents(items: unknown, field: string): number[] {
  if (!Array.isArray(items)) return [];
  const values: number[] = [];
  for (const item of items) {
    if (isRecord(item)) values.push(safeCentValue(item[field]));
  }
  return values;
}

function reportedPrivateActivityBondCents(input: Record<string, unknown>): number {
  return sumSafeCents([
    safeCentValue(input.privateActivityBondInterestCents),
    ...sumRecordFieldCents(input.form1099Ints, "box9PrivateActivityBondInterestCents"),
    ...sumRecordFieldCents(input.form1099Divs, "box13SpecifiedPrivateActivityBondInterestCents"),
  ]);
}

function carryoverLedgerData(ledger: unknown): Record<string, unknown> | undefined {
  if (!isRecord(ledger)) return undefined;
  const { reviewed: _reviewed, ...data } = ledger;
  return data;
}

function reviewedWarningsBasis(input: Record<string, unknown>): Record<string, unknown> {
  const {
    reviewedWarnings: _reviewedWarnings,
    form2210: _form2210,
    privateActivityBondAmtConfirmed: _pabConfirmed,
    privateActivityBondExcludedCents: _pabExcluded,
    carryoverLedger,
    ...fields
  } = input;
  const ledgerData = carryoverLedgerData(carryoverLedger);
  return ledgerData ? { ...fields, carryoverLedger: ledgerData } : fields;
}

const FORM_2210_BOX_E_WARNING = "FORM_2210_BOX_E_ALLOCATION_ESTIMATE";

function form2210BoxEBasis(input: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!isRecord(input.form2210)) return undefined;
  const { priorYearTaxCents, priorYearAgiCents, priorYearFilingStatus, priorYearJointTaxAllocationRatio } = input.form2210;
  if (
    priorYearTaxCents === undefined &&
    priorYearAgiCents === undefined &&
    priorYearFilingStatus === undefined &&
    priorYearJointTaxAllocationRatio === undefined
  ) {
    return undefined;
  }
  return { priorYearTaxCents, priorYearAgiCents, priorYearFilingStatus, priorYearJointTaxAllocationRatio };
}

export function staleReviewedWarningCodes(previous: Record<string, unknown> | null, next: Record<string, unknown>): ReadonlySet<string> {
  if (previous === null) return new Set();
  if (!structuralEqual(form2210BoxEBasis(previous), form2210BoxEBasis(next))) {
    return new Set([FORM_2210_BOX_E_WARNING]);
  }
  return new Set();
}

function filterStaleReviewedWarnings(reviewed: unknown, stale: ReadonlySet<string>): unknown[] | null | undefined {
  if (stale.size === 0 || !Array.isArray(reviewed)) return undefined;
  const remaining = reviewed.filter((code) => typeof code !== "string" || !stale.has(code));
  if (remaining.length === reviewed.length) return undefined;
  return remaining.length > 0 ? remaining : null;
}

export function sameReviewedWarningsBasis(previous: Record<string, unknown> | null, next: Record<string, unknown>): boolean {
  if (previous === null) return false;
  return structuralEqual(reviewedWarningsBasis(previous), reviewedWarningsBasis(next));
}

function shouldInvalidateCarryoverReview(previous: Record<string, unknown>, next: Record<string, unknown>): boolean {
  if (!structuralEqual(carryoverLedgerData(previous.carryoverLedger), carryoverLedgerData(next.carryoverLedger))) return true;
  for (const field of CARRYOVER_INVALIDATING_FIELDS) {
    if (!structuralEqual(previous[field], next[field])) return true;
  }
  return false;
}

export function structuralEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!structuralEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const leftEntries = Object.entries(a);
  const rightMap = new Map(Object.entries(b));
  for (const [key, leftVal] of leftEntries) {
    if (leftVal === undefined) {
      if (rightMap.get(key) !== undefined) return false;
      continue;
    }
    if (!Object.hasOwn(b, key) || !structuralEqual(leftVal, rightMap.get(key))) return false;
  }
  for (const [key, rightVal] of rightMap) {
    if (rightVal !== undefined && !Object.hasOwn(a, key)) return false;
  }
  return true;
}

export function invalidateMergedAttestations(
  previous: TaxReturnInputDraft,
  merged: TaxReturnInputDraft,
  invalidateCarryover: boolean,
): void {
  delete merged.reviewedWarnings;
  if (reportedPrivateActivityBondCents(merged) !== reportedPrivateActivityBondCents(previous)) {
    delete merged.privateActivityBondAmtConfirmed;
  }
  if (invalidateCarryover && merged.carryoverLedger?.reviewed === true) {
    merged.carryoverLedger = { ...merged.carryoverLedger, reviewed: false };
  }
}

export function isScheduleAPopulated(input: Record<string, unknown>): boolean {
  const scheduleA = isRecord(input.scheduleA) ? input.scheduleA : undefined;
  if (!scheduleA) return false;
  return (
    (typeof scheduleA.mortgageInterestCents === "number" && scheduleA.mortgageInterestCents > 0) ||
    (typeof scheduleA.realEstateTaxesCents === "number" && scheduleA.realEstateTaxesCents > 0) ||
    (typeof scheduleA.mortgageAverageBalanceCents === "number" && scheduleA.mortgageAverageBalanceCents > 0) ||
    (typeof scheduleA.mortgageInsurancePremiumsCents === "number" && scheduleA.mortgageInsurancePremiumsCents > 0)
  );
}

export function inputAfterEdit<T extends Record<string, unknown>>(previous: Record<string, unknown> | null, next: T): T {
  const dropReviewedWarnings = next.reviewedWarnings !== undefined && !sameReviewedWarningsBasis(previous, next);
  const prunedReviewed = dropReviewedWarnings
    ? undefined
    : filterStaleReviewedWarnings(next.reviewedWarnings, staleReviewedWarningCodes(previous, next));
  const dropPabConfirmed =
    previous !== null &&
    next.privateActivityBondAmtConfirmed !== undefined &&
    reportedPrivateActivityBondCents(previous) !== reportedPrivateActivityBondCents(next);
  const resetCarryoverReviewed =
    previous !== null &&
    isRecord(next.carryoverLedger) &&
    next.carryoverLedger.reviewed === true &&
    shouldInvalidateCarryoverReview(previous, next);
  const dropStaleForm1098s =
    previous !== null &&
    next.form1098s !== undefined &&
    isScheduleAPopulated(previous) &&
    !isScheduleAPopulated(next) &&
    structuralEqual(previous.form1098s, next.form1098s);
  if (!dropReviewedWarnings && prunedReviewed === undefined && !dropPabConfirmed && !resetCarryoverReviewed && !dropStaleForm1098s) {
    return next;
  }
  const result: T = { ...next };
  if (dropReviewedWarnings || prunedReviewed === null) delete result.reviewedWarnings;
  else if (prunedReviewed !== undefined) Object.assign(result, { reviewedWarnings: prunedReviewed });
  if (dropPabConfirmed) delete result.privateActivityBondAmtConfirmed;
  if (resetCarryoverReviewed && isRecord(result.carryoverLedger)) {
    Object.assign(result, { carryoverLedger: { ...result.carryoverLedger, reviewed: false } });
  }
  if (dropStaleForm1098s) delete result.form1098s;
  return result;
}

export function applyInteractiveReturnEdit(
  previous: TaxReturnInputDraft | null,
  next: TaxReturnInputDraft,
  stashedForm1098s?: TaxReturnInputDraft["form1098s"],
): { taxInput: TaxReturnInputDraft; stashedForm1098s?: TaxReturnInputDraft["form1098s"] } {
  const restored =
    stashedForm1098s && next.form1098s === undefined && isScheduleAPopulated(next) ? { ...next, form1098s: stashedForm1098s } : next;
  const edited = inputAfterEdit(previous, restored);
  const droppedForm1098s =
    previous?.form1098s !== undefined &&
    edited.form1098s === undefined &&
    isScheduleAPopulated(previous) &&
    !isScheduleAPopulated(edited) &&
    structuralEqual(previous.form1098s, restored.form1098s);
  return droppedForm1098s ? { taxInput: edited, stashedForm1098s: previous.form1098s } : { taxInput: edited };
}

export function clearedReviewedWarnings(before: Record<string, unknown>, after: Record<string, unknown>) {
  const codes = (input: Record<string, unknown>): unknown[] => (Array.isArray(input.reviewedWarnings) ? input.reviewedWarnings : []);
  const kept = new Set(codes(after));
  const cleared = codes(before).filter((code) => !kept.has(code));
  return cleared.length > 0 ? { clearedReviewedWarnings: cleared } : {};
}
