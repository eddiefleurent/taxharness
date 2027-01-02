"""Grouped Bun sync cases, evaluators, and comparison labels for Cluster A & B graduated modules."""

from __future__ import annotations

from carryover_ledger import carryover_ledger_sync_expected
from carryover_ledger_cases import carryover_ledger_sync_cases
from carryover_ledger_entries import carryover_ledger_entries_sync_expected
from carryover_ledger_entries_cases import carryover_ledger_entries_sync_cases
from carryover_pass_through import carryover_pass_through_sync_cases, carryover_pass_through_sync_expected
from carryover_vintage_merge import carryover_vintage_merge_sync_cases, carryover_vintage_merge_sync_expected
from form_1040_balance import form_1040_balance_sync_cases, form_1040_balance_sync_expected
from form_8962_merge import form_8962_merge_sync_cases, form_8962_merge_sync_expected
from holding_period import holding_period_sync_cases, holding_period_sync_expected
from household_credits import household_credits_sync_expected
from household_credits_cases import household_credits_sync_cases
from w2_local_withholding import w2_local_withholding_sync_cases, w2_local_withholding_sync_expected


def graduated_ab_sync_cases() -> dict[str, list[dict]]:
    return {
        "w2LocalWithholding": w2_local_withholding_sync_cases(),
        "form1040Balance": form_1040_balance_sync_cases(),
        "form8962Merge": form_8962_merge_sync_cases(),
        "householdCredits": household_credits_sync_cases(),
        "holdingPeriod": holding_period_sync_cases(),
        "carryoverPassThrough": carryover_pass_through_sync_cases(),
        "carryoverVintageMerge": carryover_vintage_merge_sync_cases(),
        "carryoverLedgerEntries": carryover_ledger_entries_sync_cases(),
        "carryoverLedger": carryover_ledger_sync_cases(),
    }


GRADUATED_AB_SYNC_EVALUATORS = {
    "w2LocalWithholding": w2_local_withholding_sync_expected,
    "form1040Balance": form_1040_balance_sync_expected,
    "form8962Merge": form_8962_merge_sync_expected,
    "householdCredits": household_credits_sync_expected,
    "holdingPeriod": holding_period_sync_expected,
    "carryoverPassThrough": carryover_pass_through_sync_expected,
    "carryoverVintageMerge": carryover_vintage_merge_sync_expected,
    "carryoverLedgerEntries": carryover_ledger_entries_sync_expected,
    "carryoverLedger": carryover_ledger_sync_expected,
}

GRADUATED_AB_COMPARE_SPECS = (
    ("w2LocalWithholding", "W-2 NY/NYC/Yonkers local withholding resolution rows"),
    ("form1040Balance", "Form 1040 Line 1a, Line 38 penalty, net balance, and whole-dollar balance rows"),
    ("form8962Merge", "Form 8962 monthly/annual merge, SLCSP selection, and conflict rows"),
    ("householdCredits", "Household credits Form 8962/8863/EIC wrapper rows"),
    ("holdingPeriod", "Gregorian civil-day, ISO/US date parsing, and IRC 1222 holding period rows"),
    ("carryoverPassThrough", "Pass-through S-Corp, partnership, and Form 6198 at-risk carryover rows"),
    ("carryoverVintageMerge", "FTC vintage 10-year expiry, 32-entry cap, and dated ledger merge rows"),
    ("carryoverLedgerEntries", "Carryover ledger entry merge, aggregate/scalar reconciliation, and 12,000-row cap"),
    ("carryoverLedger", "Carryover ledger totals and multi-year rollForward continuity rows"),
)
