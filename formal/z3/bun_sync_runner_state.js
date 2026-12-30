import { evalStateApportionmentRatioRow } from "./bun_sync_state_apportionment_ratio.js";
import { evalStateBracketsRow } from "./bun_sync_state_brackets.js";
import { evalStateMoveDatesRow } from "./bun_sync_state_move_dates.js";
import { evalStateMuniInterestRow } from "./bun_sync_state_muni_interest.js";
import { evalStateOstcEligibilityRow } from "./bun_sync_state_ostc_eligibility.js";
import { evalStateOstcCreditsRow, evalStateOstcDraftsRow, evalStateOstcSharesRow } from "./bun_sync_state_ostc_kernels.js";
import { evalStatePartYearMethodsRow } from "./bun_sync_state_part_year_methods.js";
import { evalStatePtetOutOfStateRow, evalStatePtetSettlementRow } from "./bun_sync_state_ptet.js";

export function runStateSync(extraForms) {
  return {
    statePtetSettlement: (extraForms.statePtetSettlement ?? []).map(evalStatePtetSettlementRow),
    statePtetOutOfState: (extraForms.statePtetOutOfState ?? []).map(evalStatePtetOutOfStateRow),
    stateMuniInterest: (extraForms.stateMuniInterest ?? []).map(evalStateMuniInterestRow),
    stateMoveDates: (extraForms.stateMoveDates ?? []).map(evalStateMoveDatesRow),
    stateBrackets: (extraForms.stateBrackets ?? []).map(evalStateBracketsRow),
    stateApportionmentRatio: (extraForms.stateApportionmentRatio ?? []).map(evalStateApportionmentRatioRow),
    statePartYearMethods: (extraForms.statePartYearMethods ?? []).map(evalStatePartYearMethodsRow),
    stateOstcEligibility: (extraForms.stateOstcEligibility ?? []).map(evalStateOstcEligibilityRow),
    stateOstcDrafts: (extraForms.stateOstcDrafts ?? []).map(evalStateOstcDraftsRow),
    stateOstcShares: (extraForms.stateOstcShares ?? []).map(evalStateOstcSharesRow),
    stateOstcCredits: (extraForms.stateOstcCredits ?? []).map(evalStateOstcCreditsRow),
  };
}
