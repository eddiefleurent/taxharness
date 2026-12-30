"""Replay tasks for state kernels that are graduated to mutation gating."""

from __future__ import annotations

import state_part_year_model

STATE_SYNC_EVALUATORS = {
    "statePartYearMethods": state_part_year_model.expected,
}

STATE_SYNC_SPECS = (
    ("statePartYearMethods", "state part-year and nonresident apportionment rows across both modes"),
)


def state_sync_cases() -> dict[str, list[dict]]:
    return {"statePartYearMethods": state_part_year_model.cases()}
