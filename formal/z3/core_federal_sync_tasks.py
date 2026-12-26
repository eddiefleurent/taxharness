"""Dispatcher for core federal Z3 sync proofs, cases, and single-AST evaluators."""

from __future__ import annotations

import amt_worksheets_sync
from charitable_gifts_sync import charitable_gifts_sync_cases, charitable_gifts_sync_expected, prove_charitable_gifts_sync
from dependent_credits_sync import dependent_credits_sync_cases, dependent_credits_sync_expected, prove_dependent_credits_sync
from health_exclusions_sync import health_exclusions_sync_cases, health_exclusions_sync_expected, prove_health_exclusions_sync
from qcd_sync import prove_qcd_sync, qcd_sync_cases, qcd_sync_expected
from state_tax_refund_sync import prove_state_tax_refund_sync, state_tax_refund_sync_cases, state_tax_refund_sync_expected
from statutory_exclusions_sync import prove_statutory_exclusions_sync, statutory_exclusions_sync_cases, statutory_exclusions_sync_expected

CORE_FEDERAL_SYNC_EVALUATORS = {
    "statutoryExclusions": statutory_exclusions_sync_expected,
    "healthExclusions": health_exclusions_sync_expected,
    "stateTaxRefund": state_tax_refund_sync_expected,
    "charitableGifts": charitable_gifts_sync_expected,
    "qcd": qcd_sync_expected,
    "dependentCredits": dependent_credits_sync_expected,
    "amtWorksheets": amt_worksheets_sync.expected,
}

CORE_FEDERAL_SYNC_SPECS = (
    ("statutoryExclusions", "statutory exclusion rows across both modes"),
    ("healthExclusions", "accelerated death benefit and Schedule A medical addition rows across both modes"),
    ("stateTaxRefund", "prior-year state tax refund taxability and 2026 SALT cap rows"),
    ("charitableGifts", "specialized charitable gift, bargain-sale Schedule D, and Form 8283 warning rows across both modes"),
    ("qcd", "qualified charitable distribution, split-interest, anti-abuse, and Schedule A guard rows across both modes"),
    ("dependentCredits", "Schedule 8812 dependent credit classification, finding, exclusion, and Part II-B rows across both modes"),
    ("amtWorksheets", "Form 6251 Part III, IRC 911(f) AMT worksheet, AMT credit basket and Form 8801 exclusion item rows"),
)


def core_federal_sync_cases() -> dict[str, list[dict]]:
    return {
        "statutoryExclusions": statutory_exclusions_sync_cases(),
        "healthExclusions": health_exclusions_sync_cases(),
        "stateTaxRefund": state_tax_refund_sync_cases(),
        "charitableGifts": charitable_gifts_sync_cases(),
        "qcd": qcd_sync_cases(),
        "dependentCredits": dependent_credits_sync_cases(),
        "amtWorksheets": amt_worksheets_sync.cases(),
    }


def prove_core_federal_sync() -> None:
    prove_statutory_exclusions_sync()
    prove_health_exclusions_sync()
    prove_state_tax_refund_sync()
    prove_charitable_gifts_sync()
    prove_qcd_sync()
    prove_dependent_credits_sync()
    amt_worksheets_sync.proof()
