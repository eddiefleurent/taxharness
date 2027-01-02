"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/form-1040-balance.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import ROOT, CheckError, _max0, concrete_values, expect_counterexample, prove
from z3_rounding import _line_signed


def _whole(cents, mode: str):
    return _line_signed(cents, mode)


def _line1a_model(wages, dep_care, tips, uncollected_wages, excess_def, clergy_housing, mutant: str | None = None):
    if mutant == "drop_clergy_sub":
        line1a = wages - dep_care - tips - uncollected_wages - excess_def
    else:
        line1a = wages - dep_care - tips - uncollected_wages - excess_def - clergy_housing
    law = line1a + dep_care + tips + uncollected_wages + excess_def + clergy_housing == wages
    return dict(line1aCents=line1a), law


def _penalty_and_net_model(refund_or_owed, est_pen, let_irs, mutant: str | None = None):
    pen = _max0(est_pen) if mutant == "ignore_let_irs" else If(let_irs, IntVal(0), _max0(est_pen))
    net = refund_or_owed - pen
    law = And(
        pen >= 0,
        Implies(let_irs, pen == 0),
        Implies(Not(let_irs), pen == _max0(est_pen)),
        net + pen == refund_or_owed,
    )
    return dict(penaltyCents=pen, netBalanceCents=net), law


def _balance_lines_model(payments, total_tax, est_pen, let_irs, mode: str, mutant: str | None = None):
    bal = _whole(payments, mode) - _whole(total_tax, mode)
    pen = If(And(est_pen > 0, Not(let_irs)), _whole(est_pen, mode), IntVal(0))
    overpay = _max0(bal)
    refund = _max0(overpay - pen)
    owed = _max0(-bal) if mutant == "drop_penalty_from_owed" else _max0(pen - bal)
    law = And(
        overpay >= 0,
        pen >= 0,
        refund >= 0,
        owed >= 0,
        Implies(let_irs, pen == 0),
        Implies(est_pen <= 0, pen == 0),
        Implies(bal >= 0, overpay == bal),
        Implies(bal < 0, overpay == 0),
        refund - owed == bal - pen,
        Implies(refund > 0, owed == 0),
        Implies(owed > 0, refund == 0),
    )
    return dict(balanceCents=bal, overpaymentCents=overpay, refundCents=refund, owedCents=owed, penaltyCents=pen), law


def prove_form_1040_balance() -> None:
    w, f2441, f4137, f8919, ed, cl = (Int(n) for n in ("b_w", "b_2441", "b_4137", "b_8919", "b_ed", "b_cl"))
    pre_w = [v >= 0 for v in (w, f2441, f4137, f8919, ed, cl)]
    _, l1a_law = _line1a_model(w, f2441, f4137, f8919, ed, cl)
    prove("Form 1040 line1aCents reconciliation", [*pre_w, Not(l1a_law)])
    _, l1a_mut = _line1a_model(w, f2441, f4137, f8919, ed, cl, "drop_clergy_sub")
    expect_counterexample("Form 1040 line1aCents drop_clergy_sub", [*pre_w, Not(l1a_mut)])

    ro, ep = Int("b_ro"), Int("b_ep")
    let_irs = Bool("b_let_irs")
    _, pn_law = _penalty_and_net_model(ro, ep, let_irs)
    prove("Form 1040 line38PenaltyCents and netBalanceCents", [ro >= -5_000_000, ro <= 5_000_000, ep >= -10_000, ep <= 500_000, Not(pn_law)])
    _, pn_mut = _penalty_and_net_model(ro, ep, let_irs, "ignore_let_irs")
    expect_counterexample("Form 1040 line38PenaltyCents ignore_let_irs", [ep >= 0, ep <= 500_000, Not(pn_mut)])

    for mode in ("cents", "wholeDollar"):
        pay, tax, pen = Int(f"b_pay_{mode}"), Int(f"b_tax_{mode}"), Int(f"b_pen_{mode}")
        li = Bool(f"b_li_{mode}")
        pre_b = [pay >= 0, pay <= 10_000_000, tax >= 0, tax <= 10_000_000, pen >= -50_000, pen <= 1_000_000]
        _, bl_law = _balance_lines_model(pay, tax, pen, li, mode)
        prove(f"Form 1040 balanceLines ({mode})", [*pre_b, Not(bl_law)])
        _, bl_mut = _balance_lines_model(pay, tax, pen, li, mode, "drop_penalty_from_owed")
        expect_counterexample(f"Form 1040 balanceLines drop_penalty_from_owed ({mode})", [*pre_b, Not(bl_mut)])


def form_1040_balance_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for wages, f2441, f4137, f8919, ed, cl in (
        (5_000_000, None, None, None, None, None),
        (5_000_000, 200_000, 0, 0, 0, 0),
        (5_000_000, 0, 150_000, 0, 0, 0),
        (5_000_000, 0, 0, 300_000, 0, 0),
        (5_000_000, 0, 0, 0, 100_000, 0),
        (5_000_000, 0, 0, 0, 0, 250_000),
        (5_000_000, 100_000, 50_000, 75_000, 25_000, 50_000),
    ):
        cases.append(dict(kind="line1a", wages=wages, f2441=f2441, f4137=f4137, f8919=f8919, ed=ed, cl=cl))
    for ro, pen, let_irs in (
        (100_000, None, None),
        (100_000, 25_000, False),
        (100_000, 25_000, True),
        (100_000, 0, False),
        (100_000, -5_000, False),
        (-80_000, 20_000, False),
        (-80_000, 20_000, True),
    ):
        cases.append(dict(kind="penaltyAndNet", refundOrOwed=ro, penalty=pen, letIrs=let_irs))
    for mode in ("cents", "wholeDollar"):
        for pay, tax, pen, let_irs, override in (
            (1_000_050, 800_049, None, None, None),
            (1_000_050, 800_050, 50_050, False, None),
            (1_000_050, 800_050, 50_050, True, None),
            (1_000_050, 800_050, 50_050, True, False),
            (1_000_050, 800_050, 50_050, False, True),
            (850_000, 800_000, 120_050, False, None),
            (700_049, 900_050, 30_050, False, None),
            (700_049, 900_050, 0, False, None),
            (700_049, 900_050, 1, False, None),
            (700_049, 900_050, -5_000, False, None),
            (800_000, 800_000, 0, False, None),
        ):
            cases.append(dict(kind="balanceLines", mode=mode, pay=pay, tax=tax, pen=pen, letIrs=let_irs, override=override))
    return cases


def form_1040_balance_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "line1a":
        fields, _ = _line1a_model(
            IntVal(case["wages"]),
            IntVal(case["f2441"] or 0),
            IntVal(case["f4137"] or 0),
            IntVal(case["f8919"] or 0),
            IntVal(case["ed"] or 0),
            IntVal(case["cl"] or 0),
        )
        return concrete_values(fields)
    if kind == "penaltyAndNet":
        fields, _ = _penalty_and_net_model(
            IntVal(case["refundOrOwed"]),
            IntVal(case["penalty"] or 0),
            BoolVal(case["letIrs"] is True),
        )
        return concrete_values(fields)
    if kind == "balanceLines":
        eff_let_irs = case["letIrs"] is True if case["override"] is None else case["override"]
        fields, _ = _balance_lines_model(
            IntVal(case["pay"]),
            IntVal(case["tax"]),
            IntVal(case["pen"] or 0),
            BoolVal(eff_let_irs),
            case["mode"],
        )
        return concrete_values(fields)
    raise CheckError(3, f"unknown form_1040_balance case kind {kind}")


def replay_form_1040_balance() -> None:
    cases = form_1040_balance_sync_cases()
    runner = Path(__file__).with_name("bun_sync_form_1040_balance.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"form-1040-balance Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"form-1040-balance Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"form-1040-balance incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = form_1040_balance_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"form-1040-balance engine drift {case}: engine {got} model {want}")
    print(f"  form-1040-balance replay: {len(cases)} engine cases")
