import { evalStateOstcEligibilityRow } from "./bun_sync_state_ostc_eligibility.js";
import { evalStateOstcCreditsRow, evalStateOstcDraftsRow, evalStateOstcSharesRow } from "./bun_sync_state_ostc_kernels.js";
import { evalStatePartYearMethodsRow } from "./bun_sync_state_part_year_methods.js";

export function runStateSync(extraForms) {
  return {
    statePartYearMethods: (extraForms.statePartYearMethods ?? []).map(evalStatePartYearMethodsRow),
    stateOstcEligibility: (extraForms.stateOstcEligibility ?? []).map(evalStateOstcEligibilityRow),
    stateOstcDrafts: (extraForms.stateOstcDrafts ?? []).map(evalStateOstcDraftsRow),
    stateOstcShares: (extraForms.stateOstcShares ?? []).map(evalStateOstcSharesRow),
    stateOstcCredits: (extraForms.stateOstcCredits ?? []).map(evalStateOstcCreditsRow),
  };
}
