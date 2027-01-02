"""Z3 proofs, targeted mutants, and Bun replay for out-of-state PTET addback and settlement reconciliation.

Models `src/tax/states/ptet-out-of-state.ts`:
- `all_out_of_state`, `when_ostc_creditable`, `none`, and `disallowed` OSTC creditability gating
- Per-source `confirmedOstcStates` gating and `withConfirmedOstcStates` scoping
- Nonresident zero-effect and in-state (including NY+NYC) election exclusion
- K-1 versus explicit `otherStateCredits` deduplication and `ostcOnlyStates` tracking
- Spouse K-1 filing-status filtering
- `reconcilePtetAddbackSettlement` conservation and OSTC-only review warning
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    _min2,
    concrete_values,
    expect_counterexample,
    prove,
)

# Out-of-state addback treatment: 0 = none, 1 = when_ostc_creditable, 2 = all_out_of_state, 3 = when_ostc_claimed
OOS_NONE, OOS_WHEN_OSTC, OOS_ALL, OOS_WHEN_OSTC_CLAIMED = 0, 1, 2, 3

# OSTC creditability: 0 = disallowed, 1 = substantially_similar, 2 = allowed
OSTC_DISALLOWED, OSTC_SIMILAR, OSTC_ALLOWED = 0, 1, 2

OOS_REPLAY_MUTANTS = (
    "skip_none_treatment", "skip_claimed_treatment", "ignore_per_source_confirmed",
    "allow_nonresident", "double_count_ostc", "include_spouse_nonjoint",
    "include_in_state_k1", "ignore_zero_k1_election",
)
RECONCILE_MUTANTS = ("reconcile_drop_in_state_priority",)


def _oos_ptet_model(
    treatment,
    ostc_cred,
    is_resident,
    includes_spouse,
    k1_in_state,
    k1_a_primary,
    k1_a_spouse,
    k1_b_primary,
    k1_a_primary_present,
    k1_a_spouse_present,
    k1_b_primary_present,
    ostc_a,
    ostc_b,
    confirmed_a,
    confirmed_b,
    mode: str = "cents",
    mutant: str | None = None,
):
    any_confirmed = Or(confirmed_a == 1, confirmed_b == 1)
    when_ostc_ok = any_confirmed if mutant == "skip_disallowed_gate" else And(ostc_cred != OSTC_DISALLOWED, any_confirmed)
    when_claimed_ok = BoolVal(False) if mutant == "skip_claimed_treatment" else any_confirmed
    none_ok = BoolVal(True) if mutant == "skip_none_treatment" else BoolVal(False)
    should_addback = If(
        treatment == OOS_ALL, BoolVal(True),
        If(treatment == OOS_WHEN_OSTC, when_ostc_ok, If(treatment == OOS_WHEN_OSTC_CLAIMED, when_claimed_ok, none_ok)),
    )
    res_ok = BoolVal(True) if mutant == "allow_nonresident" else (is_resident == 1)
    gate = And(should_addback, res_ok)

    req_confirmed = Or(treatment == OOS_WHEN_OSTC, treatment == OOS_WHEN_OSTC_CLAIMED)
    if mutant == "ignore_per_source_confirmed":
        elig_a = gate
        elig_b = gate
    else:
        elig_a = And(gate, Or(Not(req_confirmed), confirmed_a == 1))
        elig_b = And(gate, Or(Not(req_confirmed), confirmed_b == 1))

    spouse_ok = BoolVal(True) if mutant == "include_spouse_nonjoint" else (includes_spouse == 1)
    k1_in_l = _line_nonneg(k1_in_state, mode)
    k1_ap_l = _line_nonneg(k1_a_primary, mode)
    k1_as_l = _line_nonneg(k1_a_spouse, mode)
    k1_bp_l = _line_nonneg(k1_b_primary, mode)

    k1_in_amt = If(And(gate, BoolVal(mutant == "include_in_state_k1")), k1_in_l, IntVal(0))
    k1_a_spouse_amt = If(And(elig_a, spouse_ok), k1_as_l, IntVal(0))
    k1_a_amt = If(elig_a, k1_ap_l, IntVal(0)) + k1_a_spouse_amt
    k1_b_amt = If(elig_b, k1_bp_l, IntVal(0))

    if mutant == "ignore_zero_k1_election":
        k1_cov_a = And(elig_a, Or(k1_a_primary > 0, And(spouse_ok, k1_a_spouse > 0)))
        k1_cov_b = And(elig_b, k1_b_primary > 0)
    else:
        k1_cov_a = And(elig_a, Or(k1_a_primary_present == 1, And(spouse_ok, k1_a_spouse_present == 1)))
        k1_cov_b = And(elig_b, k1_b_primary_present == 1)

    ostc_a_l = _line_nonneg(ostc_a, mode)
    ostc_b_l = _line_nonneg(ostc_b, mode)
    use_ostc_a = And(elig_a, ostc_a_l > 0, BoolVal(True) if mutant == "double_count_ostc" else Not(k1_cov_a))
    use_ostc_b = And(elig_b, ostc_b_l > 0, BoolVal(True) if mutant == "double_count_ostc" else Not(k1_cov_b))
    ostc_a_amt = If(use_ostc_a, ostc_a_l, IntVal(0))
    ostc_b_amt = If(use_ostc_b, ostc_b_l, IntVal(0))

    ostc_only_a = If(use_ostc_a, IntVal(1), IntVal(0))
    ostc_only_b = If(use_ostc_b, IntVal(1), IntVal(0))
    return dict(
        outOfStateAddbackCents=k1_in_amt + k1_a_amt + k1_b_amt + ostc_a_amt + ostc_b_amt,
        spouseOutOfStateAddbackCents=k1_a_spouse_amt,
        ostcOnlyA=ostc_only_a,
        ostcOnlyB=ostc_only_b,
        ostcOnlyCount=ostc_only_a + ostc_only_b,
    )


def _reconcile_model(applied_addback, in_state_addback, out_of_state_addback, has_ostc_only, mutant: str | None = None):
    applied_in = _min2(applied_addback, in_state_addback)
    remaining = applied_addback if mutant == "reconcile_drop_in_state_priority" else (applied_addback - applied_in)
    applied_oos = _min2(remaining, out_of_state_addback)
    warn = If(And(has_ostc_only == 1, applied_oos > 0), IntVal(1), IntVal(0))
    return dict(
        appliedAddbackCents=applied_addback,
        appliedInStateCents=applied_in,
        appliedOutOfStateCents=applied_oos,
        ostcOnlyWarning=warn,
    )


def prove_state_ptet_out_of_state() -> None:
    (
        treatment,
        ostc_cred,
        is_res,
        inc_spouse,
        k1_in,
        k1_ap,
        k1_as,
        k1_bp,
        k1_ap_pres,
        k1_as_pres,
        k1_bp_pres,
        ostc_a,
        ostc_b,
        conf_a,
        conf_b,
    ) = Ints(
        "oos_treatment oos_ostc_cred oos_is_res oos_inc_spouse "
        "oos_k1_in oos_k1_ap oos_k1_as oos_k1_bp oos_k1_ap_pres oos_k1_as_pres oos_k1_bp_pres "
        "oos_ostc_a oos_ostc_b oos_conf_a oos_conf_b"
    )
    domain = [
        Or(treatment == OOS_NONE, treatment == OOS_WHEN_OSTC, treatment == OOS_ALL, treatment == OOS_WHEN_OSTC_CLAIMED),
        Or(ostc_cred == OSTC_DISALLOWED, ostc_cred == OSTC_SIMILAR, ostc_cred == OSTC_ALLOWED),
        Or(is_res == 0, is_res == 1),
        Or(inc_spouse == 0, inc_spouse == 1),
        k1_in >= 0,
        k1_ap >= 0,
        k1_as >= 0,
        k1_bp >= 0,
        Or(k1_ap_pres == 0, k1_ap_pres == 1),
        Or(k1_as_pres == 0, k1_as_pres == 1),
        Or(k1_bp_pres == 0, k1_bp_pres == 1),
        Implies(k1_ap > 0, k1_ap_pres == 1),
        Implies(k1_as > 0, k1_as_pres == 1),
        Implies(k1_bp > 0, k1_bp_pres == 1),
        ostc_a >= 0,
        ostc_b >= 0,
        Or(conf_a == 0, conf_a == 1),
        Or(conf_b == 0, conf_b == 1),
    ]
    args = (
        treatment, ostc_cred, is_res, inc_spouse, k1_in, k1_ap, k1_as, k1_bp,
        k1_ap_pres, k1_as_pres, k1_bp_pres, ostc_a, ostc_b, conf_a, conf_b,
    )

    def oos_law(m, mode: str):
        ap_l = _line_nonneg(k1_ap, mode)
        as_l = _line_nonneg(k1_as, mode)
        bp_l = _line_nonneg(k1_bp, mode)
        oa_l = _line_nonneg(ostc_a, mode)
        ob_l = _line_nonneg(ostc_b, mode)
        zero_out = And(m["outOfStateAddbackCents"] == 0, m["ostcOnlyCount"] == 0)
        nonres_zero = Implies(is_res == 0, zero_out)
        none_zero = Implies(treatment == OOS_NONE, zero_out)
        disallowed_zero = Implies(And(treatment == OOS_WHEN_OSTC, ostc_cred == OSTC_DISALLOWED), zero_out)
        unconfirmed_zero = Implies(And(Or(treatment == OOS_WHEN_OSTC, treatment == OOS_WHEN_OSTC_CLAIMED), conf_a == 0, conf_b == 0), zero_out)
        claimed_disallowed = Implies(
            And(treatment == OOS_WHEN_OSTC_CLAIMED, ostc_cred == OSTC_DISALLOWED, is_res == 1, conf_a == 1, conf_b == 0, k1_ap > 0, k1_as == 0, ostc_a == 0),
            m["outOfStateAddbackCents"] == ap_l,
        )
        per_source_gate = Implies(
            And(treatment == OOS_WHEN_OSTC, ostc_cred != OSTC_DISALLOWED, is_res == 1, conf_a == 1, conf_b == 0),
            And(m["ostcOnlyB"] == 0, m["outOfStateAddbackCents"] <= ap_l + as_l + oa_l),
        )
        all_oos_unconditional = Implies(
            And(
                treatment == OOS_ALL, is_res == 1, inc_spouse == 1,
                k1_ap == 0, k1_as == 0, k1_bp == 0,
                k1_ap_pres == 0, k1_as_pres == 0, k1_bp_pres == 0,
                ostc_a > 0, ostc_b == 0,
            ),
            m["outOfStateAddbackCents"] == oa_l,
        )
        dedupe_a = Implies(Or(k1_ap_pres == 1, And(inc_spouse == 1, k1_as_pres == 1)), m["ostcOnlyA"] == 0)
        spouse_filtered = Implies(
            And(inc_spouse == 0, k1_ap == 0, k1_bp == 0, ostc_a == 0, ostc_b == 0),
            m["outOfStateAddbackCents"] == 0,
        )
        in_state_excluded = Implies(
            And(k1_ap == 0, k1_as == 0, k1_bp == 0, ostc_a == 0, ostc_b == 0),
            m["outOfStateAddbackCents"] == 0,
        )
        upper_bound = And(
            m["outOfStateAddbackCents"] >= 0,
            m["spouseOutOfStateAddbackCents"] >= 0,
            m["spouseOutOfStateAddbackCents"] <= m["outOfStateAddbackCents"],
            Implies(inc_spouse == 0, m["spouseOutOfStateAddbackCents"] == 0),
            m["outOfStateAddbackCents"] <= ap_l + as_l + bp_l + oa_l + ob_l,
            m["ostcOnlyCount"] == m["ostcOnlyA"] + m["ostcOnlyB"],
        )
        return And(
            nonres_zero, none_zero, disallowed_zero, unconfirmed_zero, claimed_disallowed,
            per_source_gate, all_oos_unconditional, dedupe_a, spouse_filtered, in_state_excluded, upper_bound,
        )

    for mode in ROUNDING_MODES:
        prove(f"out-of-state PTET addback laws ({mode})", [*domain, Not(oos_law(_oos_ptet_model(*args, mode=mode), mode))])

    expect_counterexample(
        "OOS PTET skips disallowed OSTC creditability gate",
        [*domain, treatment == OOS_WHEN_OSTC, ostc_cred == OSTC_DISALLOWED, is_res == 1, conf_a == 1, k1_ap > 0, Not(oos_law(_oos_ptet_model(*args, mutant="skip_disallowed_gate"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET skips when_ostc_claimed treatment for disallowed OSTC state",
        [*domain, treatment == OOS_WHEN_OSTC_CLAIMED, ostc_cred == OSTC_DISALLOWED, is_res == 1, conf_a == 1, conf_b == 0, k1_ap > 0, k1_as == 0, ostc_a == 0, Not(oos_law(_oos_ptet_model(*args, mutant="skip_claimed_treatment"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET ignores none addback treatment",
        [*domain, treatment == OOS_NONE, is_res == 1, k1_ap > 0, Not(oos_law(_oos_ptet_model(*args, mutant="skip_none_treatment"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET ignores per-source confirmedOstcStates gating",
        [*domain, treatment == OOS_WHEN_OSTC, ostc_cred == OSTC_ALLOWED, is_res == 1, conf_a == 1, conf_b == 0, k1_ap == 0, k1_as == 0, ostc_a == 0, k1_bp > 0, Not(oos_law(_oos_ptet_model(*args, mutant="ignore_per_source_confirmed"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET allows nonresident addback",
        [*domain, treatment == OOS_ALL, is_res == 0, k1_ap > 0, Not(oos_law(_oos_ptet_model(*args, mutant="allow_nonresident"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET double-counts K-1 and explicit otherStateCredits",
        [*domain, treatment == OOS_ALL, is_res == 1, k1_ap > 0, ostc_a > 0, Not(oos_law(_oos_ptet_model(*args, mutant="double_count_ostc"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET includes spouse K-1 on non-joint return",
        [*domain, treatment == OOS_ALL, is_res == 1, inc_spouse == 0, k1_ap == 0, k1_bp == 0, ostc_a == 0, ostc_b == 0, k1_as > 0, Not(oos_law(_oos_ptet_model(*args, mutant="include_spouse_nonjoint"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET includes in-state K-1 in out-of-state addback",
        [*domain, treatment == OOS_ALL, is_res == 1, k1_ap == 0, k1_as == 0, k1_bp == 0, ostc_a == 0, ostc_b == 0, k1_in > 0, Not(oos_law(_oos_ptet_model(*args, mutant="include_in_state_k1"), "cents"))],
    )
    expect_counterexample(
        "OOS PTET ignores zero-dollar K-1 election when deduplicating OSTC",
        [*domain, treatment == OOS_ALL, is_res == 1, k1_ap_pres == 1, k1_ap == 0, ostc_a > 0, Not(oos_law(_oos_ptet_model(*args, mutant="ignore_zero_k1_election"), "cents"))],
    )

    applied_add, in_add, oos_add, has_ostc_only = Ints("rec_applied rec_in rec_oos rec_has_ostc_only")
    rec_domain = [applied_add >= 0, in_add >= 0, oos_add >= 0, Or(has_ostc_only == 0, has_ostc_only == 1)]

    def rec_law(m):
        return And(
            m["appliedInStateCents"] >= 0,
            m["appliedInStateCents"] <= in_add,
            m["appliedOutOfStateCents"] >= 0,
            m["appliedOutOfStateCents"] <= oos_add,
            m["appliedInStateCents"] + m["appliedOutOfStateCents"] == _min2(applied_add, in_add + oos_add),
            Implies(applied_add == in_add + oos_add, And(m["appliedInStateCents"] == in_add, m["appliedOutOfStateCents"] == oos_add)),
            Implies(And(has_ostc_only == 1, m["appliedOutOfStateCents"] > 0), m["ostcOnlyWarning"] == 1),
            Implies(Or(has_ostc_only == 0, m["appliedOutOfStateCents"] == 0), m["ostcOnlyWarning"] == 0),
        )

    prove("reconcilePtetAddbackSettlement conservation and warning", [*rec_domain, Not(rec_law(_reconcile_model(applied_add, in_add, oos_add, has_ostc_only)))])
    expect_counterexample(
        "reconcilePtetAddbackSettlement drops in-state priority cap",
        [*rec_domain, in_add > 0, oos_add > 0, applied_add > in_add, applied_add < in_add + oos_add, Not(rec_law(_reconcile_model(applied_add, in_add, oos_add, has_ostc_only, mutant="reconcile_drop_in_state_priority")))],
    )


def _expected_oos(vec: dict, mutant: str | None = None) -> dict[str, int]:
    result = concrete_values(
        _oos_ptet_model(
            IntVal(vec["treatment"]),
            IntVal(vec["ostcCreditability"]),
            IntVal(1 if vec["residency"] != "nonresident" else 0),
            IntVal(1 if vec["filingStatus"] == "mfj" else 0),
            IntVal(vec["k1InStateCents"]),
            IntVal(vec["k1APrimaryCents"]),
            IntVal(vec["k1ASpouseCents"]),
            IntVal(vec["k1BPrimaryCents"]),
            IntVal(1 if (vec.get("k1APrimaryPresent") or vec["k1APrimaryCents"] > 0) else 0),
            IntVal(1 if (vec.get("k1ASpousePresent") or vec["k1ASpouseCents"] > 0) else 0),
            IntVal(1 if (vec.get("k1BPrimaryPresent") or vec["k1BPrimaryCents"] > 0) else 0),
            IntVal(vec["ostcACents"]),
            IntVal(vec["ostcBCents"]),
            IntVal(1 if vec["confirmedA"] else 0),
            IntVal(1 if vec["confirmedB"] else 0),
            mode=vec["mode"],
            mutant=mutant,
        )
    )
    return dict(result, unscoped=0)


def _expected_reconcile(vec: dict, mutant: str | None = None) -> dict[str, int]:
    result = concrete_values(
        _reconcile_model(
            IntVal(vec["appliedAddbackCents"]),
            IntVal(vec["inStateAddbackCents"]),
            IntVal(vec["outOfStateAddbackCents"]),
            IntVal(1 if vec["ostcOnlyStates"] else 0),
            mutant=mutant,
        )
    )
    return dict(result, lineTotal=vec["inStateAddbackCents"]+vec["outOfStateAddbackCents"] if vec["hasCombinedLine"] else 0,
                separate=result["appliedOutOfStateCents"] if vec["hasCombinedLine"] else 0)


def _oos_vectors() -> list[dict]:
    base = dict(
        sourceA="NJ", sourceAElectionState="NJ", sourceB="CT", inStateElectionState=None,
        residency="full_year", filingStatus="mfj", k1InStateCents=0, k1APrimaryCents=0,
        k1ASpouseCents=0, k1BPrimaryCents=0, k1APrimaryPresent=False, k1ASpousePresent=False,
        k1BPrimaryPresent=False, ostcACents=0, ostcBCents=0,
        confirmedA=False, confirmedB=False, useHelper=True,
    )
    scenarios = (
        {**base, "state": "CA", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "k1InStateCents": 100_050, "k1APrimaryCents": 250_050, "ostcACents": 250_050, "ostcBCents": 120_049},
        {**base, "state": "PA", "treatment": OOS_ALL, "ostcCreditability": OSTC_ALLOWED, "k1APrimaryCents": 180_050, "k1BPrimaryCents": 90_049, "useHelper": False},
        {**base, "state": "NJ", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "sourceA": "NY", "sourceAElectionState": "NYC", "k1APrimaryCents": 300_050},
        {**base, "state": "CA", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "residency": "nonresident", "k1APrimaryCents": 200_050, "ostcBCents": 150_050},
        {**base, "state": "CA", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "filingStatus": "single", "k1ASpouseCents": 220_050, "ostcBCents": 80_050},
        {**base, "state": "NY", "treatment": OOS_WHEN_OSTC, "ostcCreditability": OSTC_SIMILAR, "inStateElectionState": "NYC", "k1InStateCents": 400_050, "k1APrimaryCents": 210_050, "k1BPrimaryCents": 140_050, "confirmedA": True, "confirmedB": False},
        {**base, "state": "NY", "treatment": OOS_WHEN_OSTC, "ostcCreditability": OSTC_SIMILAR, "k1APrimaryCents": 210_050, "ostcBCents": 140_050, "confirmedA": False, "confirmedB": False},
        {**base, "state": "CO", "treatment": OOS_WHEN_OSTC, "ostcCreditability": OSTC_ALLOWED, "residency": "part_year", "k1APrimaryCents": 150_050, "ostcACents": 150_050, "ostcBCents": 95_050, "confirmedA": True, "confirmedB": True, "useHelper": False},
        {**base, "state": "MI", "treatment": OOS_NONE, "ostcCreditability": OSTC_DISALLOWED, "k1APrimaryCents": 200_050, "ostcBCents": 100_050, "confirmedA": True, "confirmedB": True},
        {**base, "state": "NC", "treatment": OOS_NONE, "ostcCreditability": OSTC_ALLOWED, "k1APrimaryCents": 200_050, "confirmedA": True},
        {**base, "state": "DC", "taxYear": 2025, "treatment": OOS_NONE, "ostcCreditability": OSTC_DISALLOWED, "k1APrimaryCents": 200_050, "confirmedA": True},
        {**base, "state": "DC", "taxYear": 2026, "treatment": OOS_WHEN_OSTC_CLAIMED, "ostcCreditability": OSTC_DISALLOWED, "k1APrimaryCents": 200_050, "k1ASpouseCents": 150_050, "k1BPrimaryCents": 120_050, "confirmedA": True, "confirmedB": False},
        {**base, "state": "DC", "taxYear": 2026, "treatment": OOS_WHEN_OSTC_CLAIMED, "ostcCreditability": OSTC_DISALLOWED, "k1APrimaryCents": 200_050, "k1ASpouseCents": 150_050, "confirmedA": False, "confirmedB": False},
        {**base, "state": "CA", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "k1APrimaryPresent": True, "ostcACents": 50_000},
        {**base, "state": "CA", "treatment": OOS_ALL, "ostcCreditability": OSTC_SIMILAR, "filingStatus": "single", "k1ASpousePresent": True, "ostcACents": 50_000},
    )
    return [dict(mode=mode, **sc) for mode in ROUNDING_MODES for sc in scenarios]


def _reconcile_vectors() -> list[dict]:
    return [
        dict(state="NY", appliedAddbackCents=500_000, inStateAddbackCents=200_000, outOfStateAddbackCents=300_000, ostcOnlyStates=["CT"], hasCombinedLine=True),
        dict(state="CA", appliedAddbackCents=350_000, inStateAddbackCents=200_000, outOfStateAddbackCents=300_000, ostcOnlyStates=["NJ"], hasCombinedLine=False),
        dict(state="NJ", appliedAddbackCents=250_000, inStateAddbackCents=0, outOfStateAddbackCents=250_000, ostcOnlyStates=[], hasCombinedLine=True),
        dict(state="CO", appliedAddbackCents=150_000, inStateAddbackCents=150_000, outOfStateAddbackCents=0, ostcOnlyStates=["CT"], hasCombinedLine=False),
    ]


def replay_state_ptet_out_of_state() -> None:
    oos_vectors = _oos_vectors()
    rec_vectors = _reconcile_vectors()
    oos_rows = [dict(vector=v, expected=_expected_oos(v)) for v in oos_vectors]
    rec_rows = [dict(vector=v, expected=_expected_reconcile(v)) for v in rec_vectors]

    for mutant in OOS_REPLAY_MUTANTS:
        if not any(_expected_oos(v, mutant) != row["expected"] for v, row in zip(oos_vectors, oos_rows, strict=True)):
            raise CheckError(3, f"State PTET out-of-state replay does not distinguish {mutant} mutant")
    for mutant in RECONCILE_MUTANTS:
        if not any(_expected_reconcile(v, mutant) != row["expected"] for v, row in zip(rec_vectors, rec_rows, strict=True)):
            raise CheckError(3, f"State PTET reconcile replay does not distinguish {mutant} mutant")

    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_ptet.js"))],
            input=json.dumps(dict(settlementRows=[], ostcRows=[], outOfStateRows=oos_rows, reconcileRows=rec_rows)),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State PTET out-of-state Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State PTET out-of-state Bun replay failed: {completed.stderr}")
    checked = json.loads(completed.stdout)
    if checked != [r["expected"] for r in oos_rows + rec_rows]:
        raise CheckError(3, f"State PTET out-of-state incomplete replay: {checked}")
    print(f"  State PTET out-of-state replay: {len(oos_rows)} addback + {len(rec_rows)} reconcile cases")
