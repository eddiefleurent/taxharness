import type { TaxReturnInputDraft } from "../../core/schemas.js";

export function orRegularExemptions(input: TaxReturnInputDraft) {
  const joint = input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;
  const self = !input.primaryClaimable;
  const spouse = joint && !input.spouseClaimable;
  const deps = input.federalDependentCredits?.dependents?.length ?? 0;
  return { joint, self, spouse, deps, total: Number(self) + Number(spouse) + deps };
}
