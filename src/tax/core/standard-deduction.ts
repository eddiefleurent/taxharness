import { roundToWholeDollarsCents, sumSafeCents } from "./money.js";
import { type ReturnTaxParams, taxParamsFor } from "./params.js";
import type { RoundingMode, TaxReturnInput } from "./schemas.js";

interface TaxpayerAgeFacts {
  primaryAge?: number;
  spouseAge?: number;
  primaryBlind?: boolean;
  spouseBlind?: boolean;
  primaryClaimable?: boolean;
  spouseClaimable?: boolean;
  earnedIncomeCents?: number;
  roundingMode?: RoundingMode;
  w2WagesCents?: number;
  w2s?: readonly { owner?: string; box1WagesCents?: number }[];
  form1099Necs?: readonly { owner?: string; box1NonemployeeCompensationCents?: number }[];
  scheduleCNetProfitCents?: number;
  scheduleFNetProfitCents?: number;
  spouseScheduleCNetProfitCents?: number;
  scheduleCOwner?: string;
  deductibleHalfSeTaxCents?: number;
  obbbDeductions?: { primaryAge65OrOlder?: boolean; spouseAge65OrOlder?: boolean };
  hsa?: { age55OrOlder?: boolean; spouseAge55OrOlder?: boolean };
}

export function isPrimaryAtLeastAge(input: TaxpayerAgeFacts, minAge: number): boolean {
  if (input.primaryAge !== undefined) return input.primaryAge >= minAge;
  if (minAge === 65) return input.obbbDeductions?.primaryAge65OrOlder === true;
  if (minAge === 55) return input.hsa?.age55OrOlder === true || input.obbbDeductions?.primaryAge65OrOlder === true;
  return false;
}

export function isSpouseAtLeastAge(input: TaxpayerAgeFacts, minAge: number): boolean {
  if (input.spouseAge !== undefined) return input.spouseAge >= minAge;
  if (minAge === 65) return input.obbbDeductions?.spouseAge65OrOlder === true;
  if (minAge === 55) return input.hsa?.spouseAge55OrOlder === true || input.obbbDeductions?.spouseAge65OrOlder === true;
  return false;
}

export function countTaxpayersAtLeastAge(input: TaxpayerAgeFacts, minAge: number, includesSpouse: boolean): number {
  return (isPrimaryAtLeastAge(input, minAge) ? 1 : 0) + (includesSpouse && isSpouseAtLeastAge(input, minAge) ? 1 : 0);
}

function agedBoxCount(input: TaxpayerAgeFacts, params: ReturnTaxParams): number {
  return countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages);
}

function blindBoxCount(input: TaxpayerAgeFacts, params: ReturnTaxParams): number {
  return (input.primaryBlind ? 1 : 0) + (params.includesSpouseWages && input.spouseBlind ? 1 : 0);
}

function agedAdditionalStandardDeductionCents(input: TaxpayerAgeFacts, params: ReturnTaxParams): number {
  const boxes = sumSafeCents([agedBoxCount(input, params), blindBoxCount(input, params)]);
  return boxes * params.federal.agedAdditionalStandardDeductionCents[params.filingStatus];
}

function dependentEarnedIncomeCents(input: TaxpayerAgeFacts, params: ReturnTaxParams): number {
  if (input.earnedIncomeCents !== undefined) return Math.max(0, input.earnedIncomeCents);
  const includesSpouse = params.includesSpouseWages;
  const included = (owner?: string) => owner === undefined || owner === "primary" || (includesSpouse && owner === "spouse");
  const wages =
    input.w2WagesCents !== undefined
      ? input.w2WagesCents
      : input.roundingMode === "wholeDollar"
        ? roundToWholeDollarsCents(sumSafeCents((input.w2s ?? []).filter((w) => included(w.owner)).map((w) => w.box1WagesCents ?? 0)))
        : sumSafeCents((input.w2s ?? []).filter((w) => included(w.owner)).map((w) => w.box1WagesCents ?? 0));
  const scheduleC = sumSafeCents([
    included(input.scheduleCOwner) ? (input.scheduleCNetProfitCents ?? 0) : 0,
    includesSpouse ? (input.spouseScheduleCNetProfitCents ?? 0) : 0,
    input.scheduleFNetProfitCents ?? 0,
  ]);
  return Math.max(0, sumSafeCents([wages, scheduleC, -(input.deductibleHalfSeTaxCents ?? 0)]));
}

export function federalStandardDeductionFor(input: TaxpayerAgeFacts, params: ReturnTaxParams): number {
  const base = params.federal.standardDeductionCents;
  const claimable =
    input.primaryClaimable === true || (input.spouseClaimable === true && params.federal.spouseClaimableLimitsStandard === true);
  const limitedBase = claimable
    ? Math.min(
        base,
        Math.max(
          params.federal.dependentStandardDeduction.minimumCents,
          sumSafeCents([dependentEarnedIncomeCents(input, params), params.federal.dependentStandardDeduction.earnedAddonCents]),
        ),
      )
    : base;
  return sumSafeCents([limitedBase, agedAdditionalStandardDeductionCents(input, params)]);
}

export function federalStandardDeductionForReturn(
  input: TaxpayerAgeFacts & Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">,
): number {
  return federalStandardDeductionFor(input, taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true));
}
