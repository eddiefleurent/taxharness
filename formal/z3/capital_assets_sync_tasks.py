"""Dispatcher for capital-asset exclusion, deferral, and lot-matching Z3 proofs and evaluators."""

from __future__ import annotations

import schedule_d_sync
import wash_rollover_sync
from capital_lot_context_sync import capital_lot_context_sync_cases, capital_lot_context_sync_expected, prove_capital_lot_context_sync
from form_1099_da_reconcile_sync import (
    form_1099_da_reconcile_sync_cases, form_1099_da_reconcile_sync_expected, prove_form_1099_da_reconcile_sync,
)
from home_sale_exclusion_sync import home_sale_exclusion_sync_cases, home_sale_exclusion_sync_expected, prove_home_sale_exclusion_sync
from opportunity_zones_sync import opportunity_zones_sync_cases, opportunity_zones_sync_expected, prove_opportunity_zones_sync
from qsbs_exclusion_sync import prove_qsbs_exclusion_sync, qsbs_exclusion_sync_cases, qsbs_exclusion_sync_expected
from wallet_basis_sync import prove_wallet_basis_sync, wallet_basis_sync_cases, wallet_basis_sync_expected

CAPITAL_ASSETS_SYNC_EVALUATORS = {
    "qsbsExclusion": qsbs_exclusion_sync_expected,
    "homeSaleExclusion": home_sale_exclusion_sync_expected,
    "opportunityZones": opportunity_zones_sync_expected,
    "form1099DaReconcile": form_1099_da_reconcile_sync_expected,
    "capitalLotContext": capital_lot_context_sync_expected,
    "walletBasis": wallet_basis_sync_expected,
    "scheduleDNetting": schedule_d_sync.expected,
    "washRollover": wash_rollover_sync.expected,
}

CAPITAL_ASSETS_SYNC_SPECS = (
    ("qsbsExclusion", "IRC 1202 exclusion tiers, issuer caps, and AMT preference rows"),
    ("homeSaleExclusion", "IRC 121 full/partial exclusion, nonqualified use, and section 1250 rows"),
    ("opportunityZones", "IRC 1400Z-2 deferral, inclusion, basis step-up, and Form 8997 rows"),
    ("form1099DaReconcile", "Form 1099-DA duplicate, mismatch, and missing-basis reconciliation rows"),
    ("capitalLotContext", "capital-lot parsing, account grouping, unsold buy, and wash-chain eligibility rows"),
    ("walletBasis", "Rev. Proc. 2024-28 wallet-by-wallet FIFO/HIFO/specific-ID basis rows"),
    ("scheduleDNetting", "Schedule D printed lines, IRC 1231, 1211(b) and 1212(b) netting, and per-owner wash sale rows"),
    ("washRollover", "IRC 1091(d) deferred wash-sale basis ordering, share matching, sale split and leftover rows"),
)

CAPITAL_ASSETS_SYNC_CHUNK_SIZES = {"homeSaleExclusion": 80, "opportunityZones": 90, "qsbsExclusion": 80, "scheduleDNetting": 60}


def capital_assets_sync_cases() -> dict[str, list[dict]]:
    return {
        "qsbsExclusion": qsbs_exclusion_sync_cases(),
        "homeSaleExclusion": home_sale_exclusion_sync_cases(),
        "opportunityZones": opportunity_zones_sync_cases(),
        "form1099DaReconcile": form_1099_da_reconcile_sync_cases(),
        "capitalLotContext": capital_lot_context_sync_cases(),
        "walletBasis": wallet_basis_sync_cases(),
        "scheduleDNetting": schedule_d_sync.cases(),
        "washRollover": wash_rollover_sync.cases(),
    }


def prove_capital_assets_sync() -> None:
    prove_qsbs_exclusion_sync()
    prove_home_sale_exclusion_sync()
    prove_opportunity_zones_sync()
    prove_form_1099_da_reconcile_sync()
    prove_capital_lot_context_sync()
    prove_wallet_basis_sync()
    schedule_d_sync.proof()
    wash_rollover_sync.proof()
