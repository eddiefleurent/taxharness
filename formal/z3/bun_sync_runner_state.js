import { evalStateApportionmentRatioRow } from "./bun_sync_state_apportionment_ratio.js";
import { evalStateBracketsRow } from "./bun_sync_state_brackets.js";
import { evalStateCasualtyLossRow } from "./bun_sync_state_casualty_loss.js";
import { evalStateCommunityPropertyRow } from "./bun_sync_state_community_property.js";
import { evalStateDependentCareBenefitsRow } from "./bun_sync_state_dependent_care_benefits.js";
import { evalStateEstimatedPaymentsRow } from "./bun_sync_state_estimated_payments.js";
import { evalStateItemizedDeductionsRow } from "./bun_sync_state_itemized_deductions.js";
import { evalStateMoveDatesRow } from "./bun_sync_state_move_dates.js";
import { evalStateMuniInterestRow } from "./bun_sync_state_muni_interest.js";
import { evalStateOstcEligibilityRow } from "./bun_sync_state_ostc_eligibility.js";
import { evalStateOstcCreditsRow, evalStateOstcDraftsRow, evalStateOstcSharesRow } from "./bun_sync_state_ostc_kernels.js";
import { evalStateOwnRefundRow } from "./bun_sync_state_own_refund.js";
import { evalStatePartYearMethodsRow } from "./bun_sync_state_part_year_methods.js";
import { evalStatePtetOutOfStateRow, evalStatePtetSettlementRow } from "./bun_sync_state_ptet.js";
import { evalStateTreasuryDividendsRow } from "./bun_sync_state_treasury_dividends.js";
import { evalStateWithholdingRow } from "./bun_sync_state_withholding.js";

export function runStateSync(extraForms) {
  return {
    stateCasualtyLoss: (extraForms.stateCasualtyLoss ?? []).map(evalStateCasualtyLossRow),
    stateCommunityProperty: (extraForms.stateCommunityProperty ?? []).map(evalStateCommunityPropertyRow),
    stateDependentCareBenefits: (extraForms.stateDependentCareBenefits ?? []).map(evalStateDependentCareBenefitsRow),
    stateItemizedDeductions: (extraForms.stateItemizedDeductions ?? []).map(evalStateItemizedDeductionsRow),
    stateEstimatedPayments: (extraForms.stateEstimatedPayments ?? []).map(evalStateEstimatedPaymentsRow),
    stateWithholding: (extraForms.stateWithholding ?? []).map(evalStateWithholdingRow),
    stateOwnRefund: (extraForms.stateOwnRefund ?? []).map(evalStateOwnRefundRow),
    stateTreasuryDividends: (extraForms.stateTreasuryDividends ?? []).map(evalStateTreasuryDividendsRow),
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
