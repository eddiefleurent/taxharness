"""Z3 proofs and Bun replay for the resident state's share of taxable state refunds.

Anchored on `src/tax/states/own-state-refund.ts` (IL-1040 line 6, Michigan Schedule 1 line 16, Delaware PIT-RES
line 7, OR-40 line 12, and Georgia Schedule 1 line 9, which takes other states' refunds instead):
- A 1099-G naming a state counts only for that state; an unnamed one counts only on a single-state return
- Georgia counts only refunds that name another state, so no refund is both its own and another state's
- A subtraction prints one row with its amount, and no row when it is zero
- The taxable refund is split by box 2 amounts, never below zero and never above the taxable refund
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line, zmax
from state_anchor_definitions import STATE_OWN_REFUND_ANCHORS
from z3_rounding import z3_round_half_up_nonneg

PAYER_BLANK, PAYER_OWN, PAYER_OTHER = 0, 1, 2
DENOMINATORS = (1, 3, 70_007, 500_000)
MUTANTS = ("counts_other_states", "blank_always_own", "blank_never_own", "skips_allocation")


def _is_own(kind, states, mutant: str | None = None):
    if mutant == "counts_other_states":
        return BoolVal(True)
    blank_own = BoolVal(True) if mutant == "blank_always_own" else BoolVal(False) if mutant == "blank_never_own" else states <= 1
    return Or(kind == PAYER_OWN, And(kind == PAYER_BLANK, blank_own))


def _own_total(forms, states, mutant: str | None = None):
    return sum((If(_is_own(kind, states, mutant), amount, IntVal(0)) for kind, amount in forms), IntVal(0))


def _round_share(product, total, mode: str):
    if mode == "cents":
        return z3_round_half_up_nonneg(product, total)
    return 100 * z3_round_half_up_nonneg(product, 100 * total)


def _other_total(forms):
    return sum((If(kind == PAYER_OTHER, amount, IntVal(0)) for kind, amount in forms), IntVal(0))


def _other_share(taxable, forms, mode: str):
    base = zmax(IntVal(0), z3_line(taxable, mode))
    total = sum((amount for _, amount in forms), IntVal(0))
    return If(total > 0, _round_share(base * _other_total(forms), If(total > 0, total, IntVal(1)), mode), IntVal(0))


def _share(taxable, forms, states, mode: str, mutant: str | None = None):
    base = zmax(IntVal(0), z3_line(taxable, mode))
    total = sum((amount for _, amount in forms), IntVal(0))
    if mutant == "skips_allocation":
        return If(total > 0, base, IntVal(0))
    return If(And(base > 0, total > 0), _round_share(base * _own_total(forms, states, mutant), If(total > 0, total, IntVal(1)), mode), IntVal(0))


def prove_state_own_refund() -> None:
    try:
        check_snippets(STATE_OWN_REFUND_ANCHORS, {path: read(path) for path in STATE_OWN_REFUND_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    kind_a, amount_a, kind_b, amount_b, states = Ints("own_ka own_a own_kb own_b own_states")
    forms = [(kind_a, amount_a), (kind_b, amount_b)]
    domain = [amount_a >= 0, amount_b >= 0, states >= 0, kind_a >= 0, kind_a <= 2, kind_b >= 0, kind_b <= 2]
    own = _own_total(forms, states)
    law = And(
        own >= 0,
        own <= amount_a + amount_b,
        _other_total(forms) >= 0,
        own + _other_total(forms) <= amount_a + amount_b,
        Implies(states <= 1, own + _other_total(forms) == amount_a + amount_b),
        Implies(And(kind_a == PAYER_OTHER, kind_b == PAYER_OTHER), own == 0),
        Implies(And(kind_a == PAYER_OWN, kind_b == PAYER_OTHER), own == amount_a),
        Implies(And(kind_a == PAYER_BLANK, kind_b == PAYER_BLANK, states > 1), own == 0),
        Implies(And(kind_a == PAYER_BLANK, kind_b == PAYER_BLANK, states <= 1), own == amount_a + amount_b),
    )
    prove("own-state refund classification", [*domain, Not(law)])
    for mutant in ("counts_other_states", "blank_always_own", "blank_never_own"):
        expect_counterexample(f"own-state refund {mutant} mutant", [*domain, _own_total(forms, states, mutant) != own])

    base, product = Ints("own_base own_product")
    for mode in ROUNDING_MODES:
        for total in DENOMINATORS:
            whole = [base % 100 == 0] if mode == "wholeDollar" else []
            share = _round_share(product, IntVal(total), mode)
            prove(
                f"own-state refund share stays within the taxable refund ({mode}, {total})",
                [
                    base >= 0,
                    product >= 0,
                    product <= base * total,
                    *whole,
                    Not(And(share >= 0, share <= base, Implies(product == 0, share == 0), Implies(product == base * total, share == base))),
                ],
            )


def _forms(vector: dict):
    kinds = {"": PAYER_BLANK, vector["code"]: PAYER_OWN}
    return [(IntVal(kinds.get(form["state"].strip().upper(), PAYER_OTHER)), IntVal(form.get("refund", 0))) for form in vector["forms"]]


def _expected_other(vector: dict) -> int:
    return concrete_values({"other": _other_share(IntVal(vector.get("taxable", 0)), _forms(vector), vector["mode"])})["other"]


def _expected_every(vector: dict) -> int:
    return concrete_values({"every": z3_line(IntVal(vector.get("taxable", 0)), vector["mode"])})["every"]


def _expected(vector: dict, mutant: str | None = None) -> int:
    forms = _forms(vector)
    share = _share(IntVal(vector.get("taxable", 0)), forms, IntVal(vector["states"]), vector["mode"], mutant)
    return concrete_values({"own": share})["own"]


def cases() -> list[dict]:
    scenarios = (
        dict(code="IL", taxable=200_000, states=0, forms=[dict(state="IL", refund=200_000)]),
        dict(code="IL", taxable=150_050, states=0, forms=[dict(state="il ", refund=200_000), dict(state="NY", refund=100_000)]),
        dict(code="MI", taxable=99_999, states=1, forms=[dict(state="", refund=50_000), dict(state="CA", refund=70_007)]),
        dict(code="MI", taxable=99_999, states=2, forms=[dict(state="", refund=50_000), dict(state="MI", refund=70_007)]),
        dict(code="MI", taxable=80_000, states=2, forms=[dict(state="", refund=80_000)]),
        dict(code="IL", taxable=0, states=0, forms=[dict(state="IL", refund=80_000)]),
        dict(code="IL", taxable=5_000, states=0, forms=[]),
        dict(code="IL", states=0, forms=[dict(state="IL", refund=1), dict(state="CA", refund=1)]),
        dict(code="IL", taxable=1, states=0, forms=[dict(state="", refund=1)]),
        dict(code="IL", taxable=1, states=0, forms=[dict(state="CA", refund=1)]),
        dict(code="IL", taxable=100, states=0, forms=[dict(state="IL", refund=1), dict(state="NY", refund=1), dict(state="NY")]),
        dict(code="GA", taxable=120_051, states=0, forms=[dict(state="GA", refund=70_007), dict(state="pa ", refund=50_044)]),
    )
    vectors = [dict(mode=mode, **scenario) for mode in ROUNDING_MODES for scenario in scenarios]
    return vectors


def expected(vector: dict) -> dict:
    amounts = [_expected(vector), _expected_other(vector), _expected_every(vector)]
    return {key: [amount, [amount] if amount > 0 else []] for key, amount in zip(("own", "other", "every"), amounts, strict=True)}


def replay_state_own_refund() -> None:
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    for mutant in MUTANTS:
        if not any(_expected(row["vector"], mutant) != row["expected"]["own"][0] for row in rows):
            raise CheckError(3, f"Own-state refund replay does not distinguish {mutant} mutant")
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_own_refund.js"))],
            input=json.dumps(dict(rows=rows)),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Own-state refund Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"Own-state refund Bun replay failed: {completed.stderr}")
    if json.loads(completed.stdout) != [row["expected"] for row in rows]:
        raise CheckError(3, f"Own-state refund incomplete replay: {completed.stdout} != {len(rows)}")
    print(f"  Own-state refund replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
