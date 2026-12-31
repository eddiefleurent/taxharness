import { sumSafeCents } from "../../tax/core/money.js";
import type { ScheduleEPropertyInput, TaxReturnInput } from "../../tax/core/schemas.js";
import { applyScheduleEDepreciation } from "../../tax/index.js";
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
  const spouseHomeOfficeCents = includesSpouse && form8829?.owner === "spouse" ? Math.max(0, form8829.deductionCents) : 0;
  return {
    primaryDepreciationCents,
    spouseDepreciationCents,
    primaryHomeOfficeCents,
    spouseHomeOfficeCents,
    primaryExtraCents: sumSafeCents([primaryDepreciationCents, primaryHomeOfficeCents]),
    spouseExtraCents: sumSafeCents([spouseDepreciationCents, spouseHomeOfficeCents]),
  };
}

export function txfScheduleEWithDepreciation(
  input: TaxReturnInput,
  result: TaxCalculationResult | undefined,
): TxfScheduleEDepreciationResult {
  const { passiveInput, additionalRentalCents } = applyScheduleEDepreciation(input, result?.federal.form4562, 0);
  return { properties: passiveInput.scheduleEProperties, additionalRentalCents };
}
