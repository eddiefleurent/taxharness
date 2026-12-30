"""Replay tasks for state kernels that are graduated to mutation gating."""

from __future__ import annotations

import state_ostc_cases
import state_ostc_eligibility
import state_ostc_pairs
import state_part_year_model

STATE_SYNC_EVALUATORS = {
    "statePartYearMethods": state_part_year_model.expected,
    "stateOstcEligibility": state_ostc_eligibility.expected,
    "stateOstcDrafts": state_ostc_pairs.drafts_expected,
    "stateOstcShares": state_ostc_pairs.shares_expected,
    "stateOstcCredits": state_ostc_pairs.credits_expected,
}

STATE_SYNC_SPECS = (
    ("statePartYearMethods", "state part-year and nonresident apportionment rows across both modes"),
    ("stateOstcEligibility", "other-state tax credit eligibility rows across both modes"),
    ("stateOstcDrafts", "other-state tax credit base rows across both modes"),
    ("stateOstcShares", "other-state tax credit worksheet rows across both modes"),
    ("stateOstcCredits", "multi-state other-state tax credit rows across both modes"),
)


def state_sync_cases() -> dict[str, list[dict]]:
    return {
        "statePartYearMethods": state_part_year_model.cases(),
        "stateOstcEligibility": state_ostc_eligibility.cases(),
        **state_ostc_cases.cases(),
    }
