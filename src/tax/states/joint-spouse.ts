import type { TaxReturnInput } from "../core/schemas.js";

export const isQss = (input: Pick<TaxReturnInput, "filingStatus" | "qualifyingSurvivingSpouse">): boolean =>
  input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;

export function isJointSpouseReturn(input: Pick<TaxReturnInput, "filingStatus" | "qualifyingSurvivingSpouse">): boolean {
  return input.filingStatus === "mfj" && !isQss(input);
}
