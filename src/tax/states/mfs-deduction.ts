import type { TaxReturnInput } from "../core/schemas.js";

type MfsDeductionInput = Pick<TaxReturnInput, "filingStatus" | "spouseItemizes">;

interface StateDeductionResolution {
  standardDeductionCents: number;
  deductionCents: number;
  usedItemized: boolean;
}

export function isMfsMandatoryItemized(input: MfsDeductionInput): boolean {
  return input.filingStatus === "mfs" && input.spouseItemizes === true;
}

export function resolveStateDeduction(
  input: MfsDeductionInput,
  standardDeductionCents: number,
  itemizedDeductionCents: number,
): StateDeductionResolution {
  if (isMfsMandatoryItemized(input)) {
    return { standardDeductionCents: 0, deductionCents: itemizedDeductionCents, usedItemized: true };
  }
  const usedItemized = itemizedDeductionCents > standardDeductionCents;
  return { standardDeductionCents, deductionCents: usedItemized ? itemizedDeductionCents : standardDeductionCents, usedItemized };
}
