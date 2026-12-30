"""Z3 proof and Bun replay for state community-property MFS withholding & estimated payment allocation.

Modeled on `formal/z3/form_8958_community.py` and anchored on `src/tax/states/community-property.ts`:
- Odd-cent conservation for ownership-item splitting across AZ, CA, ID, LA, NM, WI
- Completeness gating: federalComplete && balanced && nonNegative && coversReported
- CP line emission iff isComplete
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    concrete_values,
    expect_counterexample,
    prove,
    read,
)

from state_anchor_definitions import STATE_COMMUNITY_PROPERTY_ANCHORS

CP_STATES = ("AZ", "CA", "ID", "LA", "NM", "WI")


def _split_ownership(tp_sep, sp_sep, comm, drop_odd: bool = False):
    sp_half = comm / 2
    tp = (tp_sep + sp_half) if drop_odd else (tp_sep + comm - sp_half)
    sp = sp_sep + sp_half
    tot = tp_sep + sp_sep + comm
    return tot, tp, sp


def _reconcile_state_cp(
    has_alloc,
    use_ownership,
    tp_sep,
    sp_sep,
    comm,
    exp_tot,
    exp_tp,
    exp_sp,
    reported,
    fed_complete,
    mode: str = "cents",
    mutant: str | None = None,
):
    drop_odd = mutant == "drop_odd_cent"
    o_tot, o_tp, o_sp = _split_ownership(tp_sep, sp_sep, comm, drop_odd=drop_odd)
    tot = If(has_alloc == 0, IntVal(0), If(use_ownership == 1, o_tot, exp_tot))
    tp = If(has_alloc == 0, IntVal(0), If(use_ownership == 1, o_tp, exp_tp))
    sp = If(has_alloc == 0, IntVal(0), If(use_ownership == 1, o_sp, exp_sp))
    alloc_sum = If(has_alloc == 0, IntVal(0), tp + sp)
    discrepancy = If(has_alloc == 0, IntVal(0), alloc_sum - tot)

    bal_bool = And(has_alloc == 1, discrepancy == 0)
    nonneg_bool = Or(has_alloc == 0, And(tot >= 0, tp >= 0, sp >= 0))
    covers_bool = And(has_alloc == 1, tot >= reported)
    fed_bool = fed_complete == 1

    complete_cond = And(
        has_alloc == 1,
        True if mutant == "skip_federal_gate" else fed_bool,
        True if mutant == "skip_balanced" else bal_bool,
        True if mutant == "skip_non_negative" else nonneg_bool,
        True if mutant == "skip_covers_reported" else covers_bool,
    )
    is_complete = If(complete_cond, IntVal(1), IntVal(0))
    cp_line_cents = If(is_complete == 1, _line_nonneg(tp, mode), IntVal(0))
    return dict(
        hasAllocation=has_alloc,
        totalCents=tot,
        taxpayerCents=tp,
        spouseCents=sp,
        allocatedSumCents=alloc_sum,
        discrepancyCents=discrepancy,
        balanced=If(bal_bool, IntVal(1), IntVal(0)),
        nonNegative=If(nonneg_bool, IntVal(1), IntVal(0)),
        coversReported=If(covers_bool, IntVal(1), IntVal(0)),
        isComplete=is_complete,
        cpLineEmitted=is_complete,
        cpLineCents=cp_line_cents,
    )


def prove_state_community_property() -> None:
    try:
        check_snippets(
            STATE_COMMUNITY_PROPERTY_ANCHORS,
            {path: read(path) for path in STATE_COMMUNITY_PROPERTY_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    (
        has_alloc,
        use_own,
        tp_sep,
        sp_sep,
        comm,
        exp_tot,
        exp_tp,
        exp_sp,
        reported,
        fed_complete,
    ) = Ints(
        "cp_has_alloc cp_use_own cp_tp_sep cp_sp_sep cp_comm "
        "cp_exp_tot cp_exp_tp cp_exp_sp cp_reported cp_fed_complete"
    )

    domain = [
        Or(has_alloc == 0, has_alloc == 1),
        Or(use_own == 0, use_own == 1),
        Or(fed_complete == 0, fed_complete == 1),
        tp_sep >= 0,
        sp_sep >= 0,
        comm >= 0,
        reported >= 0,
    ]
    args = (has_alloc, use_own, tp_sep, sp_sep, comm, exp_tot, exp_tp, exp_sp, reported, fed_complete)

    def law(m):
        odd_cent_law = Implies(
            And(has_alloc == 1, use_own == 1),
            And(
                m["taxpayerCents"] + m["spouseCents"] == m["totalCents"],
                m["discrepancyCents"] == 0,
                m["balanced"] == 1,
                m["nonNegative"] == 1,
                Implies(comm % 2 == 1, (m["taxpayerCents"] - tp_sep) == (m["spouseCents"] - sp_sep) + 1),
                Implies(comm % 2 == 0, (m["taxpayerCents"] - tp_sep) == (m["spouseCents"] - sp_sep)),
            ),
        )
        gating_law = And(
            Implies(has_alloc == 0, m["isComplete"] == 0),
            Implies(fed_complete == 0, m["isComplete"] == 0),
            Implies(m["balanced"] == 0, m["isComplete"] == 0),
            Implies(m["nonNegative"] == 0, m["isComplete"] == 0),
            Implies(m["coversReported"] == 0, m["isComplete"] == 0),
            Implies(
                And(has_alloc == 1, fed_complete == 1, m["balanced"] == 1, m["nonNegative"] == 1, m["coversReported"] == 1),
                m["isComplete"] == 1,
            ),
            m["cpLineEmitted"] == m["isComplete"],
        )
        return And(odd_cent_law, gating_law)

    prove("state community-property odd-cent conservation and completeness gating", [*domain, Not(law(_reconcile_state_cp(*args)))])

    expect_counterexample(
        "state community-property drops odd-cent remainder",
        [*domain, has_alloc == 1, use_own == 1, comm % 2 == 1, Not(law(_reconcile_state_cp(*args, mutant="drop_odd_cent")))],
    )
    expect_counterexample(
        "state community-property skips federal Form 8958 gate",
        [*domain, has_alloc == 1, use_own == 1, fed_complete == 0, tp_sep + sp_sep + comm >= reported, Not(law(_reconcile_state_cp(*args, mutant="skip_federal_gate")))],
    )
    expect_counterexample(
        "state community-property skips coversReported gate",
        [*domain, has_alloc == 1, use_own == 1, fed_complete == 1, tp_sep + sp_sep + comm < reported, Not(law(_reconcile_state_cp(*args, mutant="skip_covers_reported")))],
    )
    expect_counterexample(
        "state community-property skips balanced gate",
        [*domain, has_alloc == 1, use_own == 0, fed_complete == 1, exp_tot >= reported, exp_tot >= 0, exp_tp >= 0, exp_sp >= 0, exp_tp + exp_sp != exp_tot, Not(law(_reconcile_state_cp(*args, mutant="skip_balanced")))],
    )
    expect_counterexample(
        "state community-property skips nonNegative gate",
        [*domain, has_alloc == 1, use_own == 0, fed_complete == 1, exp_tot >= reported, exp_tot >= 0, exp_tp + exp_sp == exp_tot, exp_sp < 0, Not(law(_reconcile_state_cp(*args, mutant="skip_non_negative")))],
    )


def expected(vec: dict, mutant: str | None = None) -> dict:
    fields = _reconcile_state_cp(
        IntVal(1 if vec["hasAllocation"] else 0),
        IntVal(1 if vec["useOwnership"] else 0),
        IntVal(vec["tpSep"]),
        IntVal(vec["spSep"]),
        IntVal(vec["comm"]),
        IntVal(vec["expTot"]),
        IntVal(vec["expTp"]),
        IntVal(vec["expSp"]),
        IntVal(vec["reported"]),
        IntVal(1 if vec["federalComplete"] else 0),
        mode=vec["mode"],
        mutant=mutant,
    )
    applies = vec.get("status", "mfs") == "mfs" and vec["state"] in CP_STATES and vec.get("home", vec["state"]) == vec["state"]
    result = concrete_values(fields)
    line = [result.pop("cpLineEmitted"), result.pop("cpLineCents")]
    result.update(applies=1, reportedCents=vec["reported"])
    inactive = dict.fromkeys(result, 0)
    inactive.update(nonNegative=1, balanced=1, coversReported=1)
    estimated = applies and (vec["reported"] != 0 or vec["hasAllocation"])
    return dict(withholding=result if applies else inactive, estimated=result if estimated else inactive,
                line=line if applies else [0, 0])


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_community_property.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State community-property Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State community-property Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    scenarios = (
        dict(label="odd_ownership_ok", hasAllocation=True, useOwnership=True, tpSep=25_000, spSep=10_000, comm=100_001, expTot=0, expTp=0, expSp=0, reported=135_001, federalComplete=True),
        dict(label="odd_ownership_fed_off", hasAllocation=True, useOwnership=True, tpSep=25_000, spSep=10_000, comm=100_001, expTot=0, expTp=0, expSp=0, reported=135_001, federalComplete=False),
        dict(label="odd_ownership_under", hasAllocation=True, useOwnership=True, tpSep=0, spSep=0, comm=50_001, expTot=0, expTp=0, expSp=0, reported=100_000, federalComplete=True),
        dict(label="explicit_unbalanced", hasAllocation=True, useOwnership=False, tpSep=0, spSep=0, comm=0, expTot=100_001, expTp=50_000, expSp=50_000, reported=100_001, federalComplete=True),
        dict(label="explicit_negative", hasAllocation=True, useOwnership=False, tpSep=0, spSep=0, comm=0, expTot=100_000, expTp=105_000, expSp=-5_000, reported=100_000, federalComplete=True),
        dict(label="missing_alloc", hasAllocation=False, useOwnership=False, tpSep=0, spSep=0, comm=0, expTot=0, expTp=0, expSp=0, reported=100_000, federalComplete=True),
    )
    vectors = [
        dict(state=state, mode=mode, **sc)
        for state in CP_STATES
        for mode in ROUNDING_MODES
        for sc in scenarios
    ]
    zero = dict(scenarios[3], expTot=0, expTp=0, expSp=0, reported=0)
    for mode in ROUNDING_MODES:
        for row in (zero, dict(scenarios[-1], reported=0), dict(scenarios[0], status="single"),
                    dict(scenarios[0], home="OR"), dict(scenarios[0], state="OR")):
            vectors.append(dict({"state": "CA", "mode": mode}, **row))
    return vectors


def replay_state_community_property() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=expected(v)) for v in vectors]

    for mutant in ("drop_odd_cent", "skip_federal_gate", "skip_covers_reported", "skip_balanced", "skip_non_negative"):
        if not any(expected(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State community-property replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State community-property incomplete replay: {checked} != {len(rows)}")
    print(f"  State community-property replay: {len(rows)} cases across {len(CP_STATES)} states")
