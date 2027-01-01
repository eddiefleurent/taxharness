import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { ScheduleEPropertyInput, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import {
  applyScheduleEDepreciation,
  hasConfirmedPriorYearStateRefundWorksheet,
  taxableStateTaxRefundCentsForTotal,
} from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

interface TxfScheduleCAdjustments {
  primaryDepreciationCents: number;
  spouseDepreciationCents: number;
  primaryHomeOfficeCents: number;
  spouseHomeOfficeCents: number;
  primaryExtraCents: number;
  spouseExtraCents: number;
}

interface TxfScheduleEDepreciationResult {
  properties: ScheduleEPropertyInput[] | undefined;
  additionalRentalCents: number;
}

export function txfScheduleCAdjustments(result: TaxCalculationResult | undefined, includesSpouse: boolean): TxfScheduleCAdjustments {
  const form4562 = result?.federal.form4562;
  const form8829 = result?.federal.individualBreaks?.form8829;
  const primaryDepreciationCents = Math.max(0, form4562?.primaryScheduleCDepreciationCents ?? 0);
  const spouseDepreciationCents = includesSpouse ? Math.max(0, form4562?.spouseScheduleCDepreciationCents ?? 0) : 0;
  const primaryHomeOfficeCents = form8829?.owner === "primary" ? Math.max(0, form8829.deductionCents) : 0;
  const spouseHomeOfficeCents = form8829?.owner === "spouse" ? Math.max(0, form8829.deductionCents) : 0;
  return {
    primaryDepreciationCents,
    spouseDepreciationCents,
    primaryHomeOfficeCents,
    spouseHomeOfficeCents,
    primaryExtraCents: sumSafeCents([primaryDepreciationCents, primaryHomeOfficeCents, includesSpouse ? 0 : spouseHomeOfficeCents]),
    spouseExtraCents: includesSpouse ? sumSafeCents([spouseDepreciationCents, spouseHomeOfficeCents]) : 0,
  };
}

export function txfScheduleEWithDepreciation(
  input: TaxReturnInput,
  result: TaxCalculationResult | undefined,
): TxfScheduleEDepreciationResult {
  const { passiveInput, additionalRentalCents } = applyScheduleEDepreciation(input, result?.federal.form4562, 0);
  return { properties: passiveInput.scheduleEProperties, additionalRentalCents };
}

function priorYearStateRefundInput(input: TaxReturnInputDraft) {
  return {
    taxYear: input.taxYear,
    filingStatus: input.filingStatus ?? "mfj",
    priorYearItemizedDeductions: input.priorYearItemizedDeductions,
    priorYearSaltPaidCents: input.priorYearSaltPaidCents,
    priorYearSaltCapCents: input.priorYearSaltCapCents,
    priorYearItemizedExcessOverStandardCents: input.priorYearItemizedExcessOverStandardCents,
    priorYearStateRefundWorksheet: input.priorYearStateRefundWorksheet,
  };
}

export function txfTaxableStateRefundCents(input: TaxReturnInputDraft, result?: TaxCalculationResult): number {
  if (result) return Math.max(0, result.federal.taxableStateTaxRefundCents ?? 0);
  const filingStatus = input.filingStatus ?? "mfj";
  const includesSpouse = taxParamsFor(input.taxYear, filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = includesSpouse ? (input.form1099Gs ?? []) : (input.form1099Gs ?? []).filter((form) => form.owner !== "spouse");
  const totalBox2Cents = sumSafeCents(included.map((form) => form.box2StateLocalRefundCents ?? 0));
  const rawTaxableCents = taxableStateTaxRefundCentsForTotal(priorYearStateRefundInput(input), totalBox2Cents);
  return makeLineMath(input.roundingMode ?? "cents").line(rawTaxableCents);
}

export function txf1099GStateRefundNotice(input: TaxReturnInputDraft, rawBox2Cents: number, taxableCents: number): string | null {
  if (rawBox2Cents <= 0 || taxableCents === rawBox2Cents) return null;
  const rawTaxableCents = taxableStateTaxRefundCentsForTotal(priorYearStateRefundInput(input), rawBox2Cents);
  if (taxableCents === 0) {
    if (rawTaxableCents === 0) {
      if (!hasConfirmedPriorYearStateRefundWorksheet(priorYearStateRefundInput(input))) {
        return `Form 1099-G Box 2 state/local tax refund (${formatUsd(rawBox2Cents)}) is omitted from TXF pending prior-year state refund worksheet confirmation; confirm whether any portion is taxable under the tax-benefit rule before entering it in desktop tax software.`;
      }
      return `Form 1099-G Box 2 state/local tax refund (${formatUsd(rawBox2Cents)}) is non-taxable under the tax-benefit rule and omitted from TXF; verify it is not re-entered as taxable income in desktop tax software.`;
    }
    return `Form 1099-G Box 2 state/local tax refund (${formatUsd(rawBox2Cents)}) is rounded to ${formatUsd(0)} and omitted from TXF; verify Schedule 1 Line 1 in desktop tax software.`;
  }
  if (rawTaxableCents < rawBox2Cents) {
    return `Form 1099-G Box 2 state/local tax refund (${formatUsd(rawBox2Cents)}) is reduced to ${formatUsd(taxableCents)} in TXF N260 under the tax-benefit rule; verify Schedule 1 Line 1 in desktop tax software and do not re-enter gross Box 2.`;
  }
  return `Form 1099-G Box 2 state/local tax refund (${formatUsd(rawBox2Cents)}) is rounded to ${formatUsd(taxableCents)} in TXF N260; verify Schedule 1 Line 1 in desktop tax software.`;
}
