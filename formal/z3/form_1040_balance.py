"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/form-1040-balance.ts."""

from __future__ import annotations

from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import CheckError, _line_signed, _max0, concrete_values, expect_counterexample, prove
from graduated_replay import replay_bun_cases


def _whole_expr(cents, mode: str):
    return _line_signed(cents, mode)


def _line1a_model(wages, f2441, f4137, f8919, elec, clergy, mutant: str | None = None):
    if mutant == "drop_clergy":
        out = wages - f2441 - f4137 - f8919 - elec
    else:
        out = wages - f2441 - f4137 - f8919 - elec - clergy
    law = out == wages - f2441 - f4137 - f8919 - elec - clergy
    return dict(line1aCents=out), law


def _penalty_net_model(refund_or_owed, est_penalty, let_irs, mutant: str | None = None):
    pen = _max0(est_penalty) if mutant == "drop_let_irs" else If(let_irs, IntVal(0), _max0(est_penalty))
    net = refund_or_owed + pen if mutant == "add_penalty" else refund_or_owed - pen
    law = And(
        pen >= 0,
        Implies(let_irs, pen == 0),
        Implies(And(Not(let_irs), est_penalty > 0), pen == est_penalty),
        Implies(est_penalty <= 0, pen == 0),
        net == refund_or_owed - pen,
    )
    return dict(penaltyCents=pen, netBalanceCents=net), law


def _balance_lines_model(payments, total_tax, est_penalty, let_irs, mode: str, mutant: str | None = None):
    w_pay = payments if mutant == "skip_rounding" else _whole_expr(payments, mode)
    w_tax = total_tax if mutant == "skip_rounding" else _whole_expr(total_tax, mode)
    w_pen = est_penalty if mutant == "skip_rounding" else _whole_expr(est_penalty, mode)
    balance = w_pay - w_tax
    penalty = If(And(est_penalty > 0, Not(let_irs)), w_pen, IntVal(0))
    overpayment = _max0(balance)
    refund = _max0(overpayment - penalty)
    owed = _max0(penalty - balance)
    law = And(
        overpayment >= 0,
        refund >= 0,
        owed >= 0,
        penalty >= 0,
        Not(And(refund > 0, owed > 0)),
        refund - owed == balance - penalty,
        Implies(let_irs, penalty == 0),
        Implies(est_penalty <= 0, penalty == 0),
        Implies(mode == "wholeDollar", And(balance % 100 == 0, penalty % 100 == 0, refund % 100 == 0, owed % 100 == 0)),
    )
    return dict(
        balanceCents=balance,
        overpaymentCents=overpayment,
        refundCents=refund,
        owedCents=owed,
        penaltyCents=penalty,
    ), law


def prove_form_1040_balance() -> None:
    w, a, b, c, d, e = Int("b_w"), Int("b_a"), Int("b_b"), Int("b_c"), Int("b_d"), Int("b_e")
    pre1 = [x >= 0 for x in (w, a, b, c, d, e)]
    _, l1 = _line1a_model(w, a, b, c, d, e)
    prove("Form 1040 Line 1a reconciliation", [*pre1, Not(l1)])
    _, l1m = _line1a_model(w, a, b, c, d, e, "drop_clergy")
    expect_counterexample("Form 1040 Line 1a drop_clergy", [*pre1, Not(l1m)])

    ro, ep = Int("b_ro"), Int("b_ep")
    li = Bool("b_li")
    pre2 = [ro >= -5_000_000, ro <= 5_000_000, ep >= -100_000, ep <= 1_000_000]
    _, l2 = _penalty_net_model(ro, ep, li)
    prove("Form 1040 Line 38 penalty and net balance", [*pre2, Not(l2)])
    for mut in ("drop_let_irs", "add_penalty"):
        _, l2m = _penalty_net_model(ro, ep, li, mut)
        expect_counterexample(f"Form 1040 Line 38 {mut}", [*pre2, Not(l2m)])

    pay, tax = Int("b_pay"), Int("b_tax")
    pre3 = [pay >= 0, pay <= 10_000_000, tax >= 0, tax <= 10_000_000, ep >= -100_000, ep <= 1_000_000]
    for mode in ("cents", "wholeDollar"):
        _, l3 = _balance_lines_model(pay, tax, ep, li, mode)
        prove(f"Form 1040 balance lines ({mode})", [*pre3, Not(l3)])
    _, l3m = _balance_lines_model(pay, tax, ep, li, "wholeDollar", "skip_rounding")
    expect_counterexample("Form 1040 balance lines skip_rounding", [*pre3, Not(l3m)])


def form_1040_balance_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for f in (
        dict(wagesCents=10_000_000),
        dict(
            wagesCents=10_000_000,
            form2441=dict(taxableEmployerBenefitsCents=120_000),
            form4137=dict(unreportedTipsIncomeCents=30_000),
            form8919=dict(totalWagesCents=50_000),
            electiveDeferrals=dict(totalTaxableExcessAddBackCents=25_000),
            clergyTax=dict(taxableExcessHousingAllowanceCents=40_000),
        ),
        dict(wagesCents=500_000, form2441=dict(taxableEmployerBenefitsCents=0), form4137=dict(unreportedTipsIncomeCents=10_000)),
        dict(wagesCents=500_000, form8919=dict(totalWagesCents=15_000)),
        dict(wagesCents=500_000, electiveDeferrals=dict(totalTaxableExcessAddBackCents=20_000)),
        dict(wagesCents=500_000, clergyTax=dict(taxableExcessHousingAllowanceCents=25_000)),
    ):
        cases.append(dict(kind="line1a", f=f))

    for f in (
        dict(refundOrOwedCents=50_000),
        dict(refundOrOwedCents=50_000, form2210=dict(estimatedPenaltyCents=12_000, letIrsCalculatePenalty=False)),
        dict(refundOrOwedCents=50_000, form2210=dict(estimatedPenaltyCents=12_000, letIrsCalculatePenalty=True)),
        dict(refundOrOwedCents=-30_000, form2210=dict(estimatedPenaltyCents=5_000, letIrsCalculatePenalty=False)),
        dict(refundOrOwedCents=10_000, form2210=dict(estimatedPenaltyCents=-500, letIrsCalculatePenalty=False)),
        dict(refundOrOwedCents=10_000, form2210=dict(estimatedPenaltyCents=0, letIrsCalculatePenalty=False)),
    ):
        cases.append(dict(kind="penaltyAndNet", f=f))

    for mode in ("cents", "wholeDollar"):
        for pay, tax, pen, let_irs, override in (
            (100_050, 80_049, 0, False, None),
            (100_050, 80_049, 5_050, False, None),
            (100_050, 80_049, 5_050, True, None),
            (100_050, 80_049, 5_050, False, True),
            (100_050, 80_049, 5_050, True, False),
            (100_000, 95_000, 8_000, False, None),
            (80_049, 100_050, 5_050, False, None),
            (80_049, 100_050, 0, False, None),
            (100_000, 100_000, 1, False, None),
            (100_000, 100_000, -100, False, None),
            (100_000, 100_000, None, False, None),
        ):
            f_obj: dict = dict(roundingMode=mode, totalPaymentsCents=pay, totalTaxCents=tax)
            if pen is not None:
                f_obj["form2210"] = dict(estimatedPenaltyCents=pen, letIrsCalculatePenalty=let_irs)
            row: dict = dict(kind="balanceLines", f=f_obj)
            if override is not None:
                row["overrideLetIrs"] = override
            cases.append(row)
    return cases


def form_1040_balance_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    f = case["f"]
    if kind == "line1a":
        fields, _ = _line1a_model(
            IntVal(f["wagesCents"]),
            IntVal((f.get("form2441") or {}).get("taxableEmployerBenefitsCents", 0)),
            IntVal((f.get("form4137") or {}).get("unreportedTipsIncomeCents", 0)),
            IntVal((f.get("form8919") or {}).get("totalWagesCents", 0)),
            IntVal((f.get("electiveDeferrals") or {}).get("totalTaxableExcessAddBackCents", 0)),
            IntVal((f.get("clergyTax") or {}).get("taxableExcessHousingAllowanceCents", 0)),
        )
        return concrete_values(fields)
    if kind == "penaltyAndNet":
        f2210 = f.get("form2210") or {}
        fields, _ = _penalty_net_model(
            IntVal(f["refundOrOwedCents"]),
            IntVal(f2210.get("estimatedPenaltyCents", 0)),
            BoolVal(f2210.get("letIrsCalculatePenalty") is True),
        )
        return concrete_values(fields)
    if kind == "balanceLines":
        f2210 = f.get("form2210") or {}
        let_irs = case["overrideLetIrs"] if "overrideLetIrs" in case else (f2210.get("letIrsCalculatePenalty") is True)
        fields, _ = _balance_lines_model(
            IntVal(f["totalPaymentsCents"]),
            IntVal(f["totalTaxCents"]),
            IntVal(f2210.get("estimatedPenaltyCents", 0)),
            BoolVal(let_irs),
            f["roundingMode"],
        )
        return concrete_values(fields)
    raise CheckError(3, f"unknown form_1040_balance case kind {kind}")


def replay_form_1040_balance() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_form_1040_balance.js"),
        form_1040_balance_sync_cases(),
        form_1040_balance_sync_expected,
        "form-1040-balance",
    )
