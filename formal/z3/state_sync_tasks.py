"""Replay tasks for state kernels that are graduated to mutation gating."""

from __future__ import annotations

import state_apportionment_input_conflict
import state_apportionment_summary
import state_apportionment
import state_calendar_cases
import state_payment_cases
import state_casualty_loss
import state_community_property
import state_dependent_care_benefits
import state_pre_obbba_dependent_care
import itemized_deductions_state
import state_estimated_payments
import state_withholding
import state_own_refund
import state_reciprocity
import state_northeast_helpers
import state_schedule_helpers
import state_treasury_dividends
import state_ptet_cases
import state_ostc_cases
import state_ostc_eligibility
import state_ostc_pairs
import state_part_year_model

STATE_SYNC_EVALUATORS = {
    "stateCasualtyLoss": state_casualty_loss.expected,
    "stateCommunityProperty": state_community_property.expected,
    "stateDependentCareBenefits": state_dependent_care_benefits.expected,
    "statePreObbbaDependentCare": state_pre_obbba_dependent_care.expected,
    "stateItemizedDeductions": itemized_deductions_state.expected,
    "stateEstimatedPayments": state_estimated_payments.expected,
    "stateWithholding": state_withholding.expected,
    "stateOwnRefund": state_own_refund.expected,
    "stateReciprocity": state_reciprocity.expected,
    "stateNortheastHelpers": state_northeast_helpers.expected,
    "stateScheduleHelpers": state_schedule_helpers.expected,
    "stateTreasuryDividends": state_treasury_dividends.expected,
    "statePtetSettlement": state_ptet_cases.settlement_expected,
    "statePtetOutOfState": state_ptet_cases.out_expected,
    "stateMuniInterest": state_payment_cases.muni_expected,
    "stateMoveDates": state_calendar_cases.move_expected,
    "stateBrackets": state_payment_cases.bracket_expected,
    "stateApportionmentInputConflict": state_apportionment_input_conflict.expected,
    "stateApportionmentSummary": state_apportionment_summary.expected,
    "stateApportionment": state_apportionment.expected,
    "stateApportionmentRatio": state_calendar_cases.ratio_expected,
    "statePartYearMethods": state_part_year_model.expected,
    "stateOstcEligibility": state_ostc_eligibility.expected,
    "stateOstcDrafts": state_ostc_pairs.drafts_expected,
    "stateOstcShares": state_ostc_pairs.shares_expected,
    "stateOstcCredits": state_ostc_pairs.credits_expected,
}

STATE_SYNC_SPECS = (
    ("stateCasualtyLoss", "state casualty loss rows"),
    ("stateCommunityProperty", "state community property rows"),
    ("stateDependentCareBenefits", "state dependent care benefits rows"),
    ("statePreObbbaDependentCare", "state pre-OBBBA dependent care rows"),
    ("stateItemizedDeductions", "state itemized deductions rows"),
    ("stateEstimatedPayments", "state estimated payments rows across both modes"),
    ("stateWithholding", "state withholding rows across both modes"),
    ("stateOwnRefund", "state own refund rows"),
    ("stateReciprocity", "state reciprocity rows"),
    ("stateNortheastHelpers", "state northeast helpers rows"),
    ("stateScheduleHelpers", "state schedule helpers rows"),
    ("stateTreasuryDividends", "state treasury dividends rows"),
    ("statePtetSettlement", "state ptet settlement rows"),
    ("statePtetOutOfState", "state ptet out of state rows"),
    ("stateMuniInterest", "state muni interest rows"),
    ("stateMoveDates", "state move dates rows"),
    ("stateBrackets", "state brackets rows"),
    ("stateApportionmentInputConflict", "state apportionment input conflict rows"),
    ("stateApportionmentSummary", "state apportionment summary rows"),
    ("stateApportionment", "state apportionment orchestration rows"),
    ("stateApportionmentRatio", "state apportionment ratio rows"),
    ("statePartYearMethods", "state part-year and nonresident apportionment rows across both modes"),
    ("stateOstcEligibility", "other-state tax credit eligibility rows across both modes"),
    ("stateOstcDrafts", "other-state tax credit base rows across both modes"),
    ("stateOstcShares", "other-state tax credit worksheet rows across both modes"),
    ("stateOstcCredits", "multi-state other-state tax credit rows across both modes"),
)


def state_sync_cases() -> dict[str, list[dict]]:
    return {
        "stateCasualtyLoss": state_casualty_loss.cases(),
        "stateCommunityProperty": state_community_property.cases(),
        "stateDependentCareBenefits": state_dependent_care_benefits.cases(),
        "statePreObbbaDependentCare": state_pre_obbba_dependent_care.cases(),
        "stateItemizedDeductions": itemized_deductions_state.cases(),
        "stateEstimatedPayments": state_estimated_payments.cases(),
        "stateWithholding": state_withholding.cases(),
        "stateOwnRefund": state_own_refund.cases(),
        "stateReciprocity": state_reciprocity.cases(),
        "stateNortheastHelpers": state_northeast_helpers.cases(),
        "stateScheduleHelpers": state_schedule_helpers.cases(),
        "stateTreasuryDividends": state_treasury_dividends.cases(),
        "statePtetSettlement": state_ptet_cases.settlement_cases(),
        "statePtetOutOfState": state_ptet_cases.out_cases(),
        "stateMuniInterest": state_payment_cases.muni_cases(),
        "stateMoveDates": state_calendar_cases.move_cases(),
        "stateBrackets": state_payment_cases.bracket_cases(),
        "stateApportionmentInputConflict": state_apportionment_input_conflict.cases(),
        "stateApportionmentSummary": state_apportionment_summary.cases(),
        "stateApportionment": state_apportionment.cases(),
        "stateApportionmentRatio": state_calendar_cases.ratio_cases(),
        "statePartYearMethods": state_part_year_model.cases(),
        "stateOstcEligibility": state_ostc_eligibility.cases(),
        **state_ostc_cases.cases(),
    }
