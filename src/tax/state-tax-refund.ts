import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";

type PriorYearStateRefundInput = Pick<
  TaxReturnInput,
  | "taxYear"
  | "filingStatus"
  | "priorYearItemizedDeductions"
  | "priorYearSaltPaidCents"
  | "priorYearSaltCapCents"
  | "priorYearItemizedExcessOverStandardCents"
  | "priorYearStateRefundWorksheet"
>;

interface ResolvedPriorYearStateRefundWorksheet {
  itemizedDeductions?: boolean;
  saltPaidCents?: number;
  saltCapCents?: number;
  itemizedExcessOverStandardCents?: number;
}

function resolvePriorYearStateRefundWorksheet(input: PriorYearStateRefundInput): ResolvedPriorYearStateRefundWorksheet {
  const nested = input.priorYearStateRefundWorksheet;
  return {
    itemizedDeductions: nested?.itemizedDeductions ?? nested?.priorYearItemizedDeductions ?? input.priorYearItemizedDeductions,
    saltPaidCents: nested?.saltPaidCents ?? nested?.priorYearSaltPaidCents ?? input.priorYearSaltPaidCents,
    saltCapCents: nested?.saltCapCents ?? nested?.priorYearSaltCapCents ?? input.priorYearSaltCapCents,
    itemizedExcessOverStandardCents:
      nested?.itemizedExcessOverStandardCents ??
      nested?.priorYearItemizedExcessOverStandardCents ??
      input.priorYearItemizedExcessOverStandardCents,
  };
}

const PRE_OBBBA_SALT_CAP_BY_STATUS: Partial<Record<string, number>> = { mfs: 500_000 };

function saltCapFloorCents(filingStatus: PriorYearStateRefundInput["filingStatus"]): number {
  return PRE_OBBBA_SALT_CAP_BY_STATUS[filingStatus] ?? 1_000_000;
}

function defaultSaltCapCents(input: PriorYearStateRefundInput): number | undefined {
  if (input.taxYear === undefined || input.taxYear > 2025) return undefined;
  return saltCapFloorCents(input.filingStatus);
}

function effectiveSaltCapCents(input: PriorYearStateRefundInput, worksheet: ResolvedPriorYearStateRefundWorksheet): number | undefined {
  if (worksheet.saltCapCents !== undefined) return worksheet.saltCapCents;
  if (worksheet.saltPaidCents === undefined) return undefined;
  if (input.taxYear !== undefined && input.taxYear >= 2026) {
    const floorCents = saltCapFloorCents(input.filingStatus);
    return worksheet.saltPaidCents <= floorCents ? floorCents : undefined;
  }
  return defaultSaltCapCents(input);
}

export function isMissingPriorYearSaltCapFor2026(input: PriorYearStateRefundInput): boolean {
  if (input.taxYear === undefined || input.taxYear < 2026) return false;
  const worksheet = resolvePriorYearStateRefundWorksheet(input);
  if (worksheet.itemizedDeductions !== true) return false;
  if (worksheet.saltPaidCents === undefined || worksheet.itemizedExcessOverStandardCents === undefined) return false;
  if (worksheet.saltCapCents !== undefined) return false;
  return worksheet.saltPaidCents > saltCapFloorCents(input.filingStatus);
}

export function hasConfirmedPriorYearStateRefundWorksheet(input: PriorYearStateRefundInput): boolean {
  const worksheet = resolvePriorYearStateRefundWorksheet(input);
  if (worksheet.itemizedDeductions === false) return true;
  if (worksheet.itemizedDeductions !== true) return false;
  if (worksheet.itemizedExcessOverStandardCents === undefined) return false;
  if (worksheet.saltPaidCents === undefined) return false;
  if (effectiveSaltCapCents(input, worksheet) === undefined) return false;
  return true;
}

export function taxableStateTaxRefundCentsForTotal(input: PriorYearStateRefundInput, totalBox2Cents: number): number {
  if (totalBox2Cents <= 0) return 0;
  if (!hasConfirmedPriorYearStateRefundWorksheet(input)) return 0;
  const worksheet = resolvePriorYearStateRefundWorksheet(input);
  if (worksheet.itemizedDeductions === false) return 0;
  const saltCapCents = effectiveSaltCapCents(input, worksheet);
  const saltExcessCents =
    worksheet.saltPaidCents !== undefined && saltCapCents !== undefined
      ? Math.max(0, sumSafeCents([worksheet.saltPaidCents, -saltCapCents]))
      : 0;
  const afterSaltCapCents = Math.max(0, sumSafeCents([totalBox2Cents, -saltExcessCents]));
  const excess = worksheet.itemizedExcessOverStandardCents ?? afterSaltCapCents;
  return Math.min(afterSaltCapCents, excess, totalBox2Cents);
}

export function taxableStateTaxRefundCents(input: PriorYearStateRefundInput & Pick<TaxReturnInput, "form1099Gs">): number {
  const totalBox2Cents = sumSafeCents(input.form1099Gs.map((form) => form.box2StateLocalRefundCents ?? 0));
  return taxableStateTaxRefundCentsForTotal(input, totalBox2Cents);
}
