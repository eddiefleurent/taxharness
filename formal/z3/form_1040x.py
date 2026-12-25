"""Z3 proofs and concrete evaluator for Form 1040-X amended return calculation."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, concrete_cents


def form_1040x_balances_model(
    a1, a2, a4a, a4b,
    c1, c2, c4a, c4b,
    *,
    include_4a_change: bool = True,
    unclamp_only_when_c5_pos: bool = True,
):
    a3 = a1 - a2
    c3 = c1 - c2
    raw_a5 = a3 - a4a - a4b
    raw_c5 = c3 - c4a - c4b
    clamped_a5 = If(raw_a5 > 0, raw_a5, IntVal(0))
    clamped_c5 = If(raw_c5 > 0, raw_c5, IntVal(0))
    changed_inputs = Or(a1 != c1, a2 != c2, a4a != c4a, a4b != c4b) if include_4a_change else Or(a1 != c1, a2 != c2, a4b != c4b)
    if unclamp_only_when_c5_pos:
        a5 = If(And(changed_inputs, clamped_a5 == 0, clamped_c5 > 0), raw_a5, clamped_a5)
    else:
        # Buggy asymmetric un-clamp when both raw_a5 < 0 and raw_c5 < 0
        a5 = If(And(changed_inputs, clamped_a5 == 0), raw_a5, clamped_a5)
    c5 = clamped_c5
    change5 = c5 - a5
    return {
        "a3": a3,
        "c3": c3,
        "a5": a5,
        "c5": c5,
        "change5": change5,
        "rawA5": raw_a5,
        "rawC5": raw_c5,
    }


def form_1040x_settlement_model(
    total_payments,
    paid_cents,
    overpayment_cents,
    total_tax,
    mode: str = "cents",
    *,
    round_settlement: bool = True,
):
    r = (lambda v: _line_nonneg(v, mode)) if round_settlement else (lambda v: v)
    p12 = r(total_payments)
    line16 = r(paid_cents)
    line17 = p12 + line16
    line18 = r(overpayment_cents)
    t11 = r(total_tax)
    line19 = line17 - line18
    net = line19 - t11
    line20 = If(-net > 0, -net, IntVal(0))
    line21 = If(net > 0, net, IntVal(0))
    line22 = line21
    line23 = IntVal(0)
    return {
        "16": line16,
        "17": line17,
        "18": line18,
        "19": line19,
        "20": line20,
        "21": line21,
        "22": line22,
        "23": line23,
    }


def form_1040x_expected(case: dict) -> dict:
    a = case["original"]
    c = case["corrected"]
    m = form_1040x_balances_model(
        IntVal(a["agiCents"]), IntVal(a["deductionCents"]), IntVal(a["qbiDeductionCents"]), IntVal(a["obbbDeductionsCents"]),
        IntVal(c["agiCents"]), IntVal(c["deductionCents"]), IntVal(c["qbiDeductionCents"]), IntVal(c["obbbDeductionsCents"]),
    )
    vals = concrete_cents(m)
    mode = case.get("mode", "cents")
    s = form_1040x_settlement_model(
        IntVal(c["totalPaymentsCents"]),
        IntVal(case["paidCents"]),
        IntVal(case["overpaymentCents"]),
        IntVal(c["totalTaxCents"]),
        mode,
    )
    svals = concrete_cents(s)
    line_map = {
        "1": (a["agiCents"], c["agiCents"]),
        "2": (a["deductionCents"], c["deductionCents"]),
        "3": (vals["a3"], vals["c3"]),
        "4a": (a["qbiDeductionCents"], c["qbiDeductionCents"]),
        "4b": (a["obbbDeductionsCents"], c["obbbDeductionsCents"]),
        "5": (vals["a5"], vals["c5"]),
        "6": (a["totalTaxCents"], c["totalTaxCents"]),
        "8": (a["totalTaxCents"], c["totalTaxCents"]),
        "11": (a["totalTaxCents"], c["totalTaxCents"]),
        "12": (a["totalPaymentsCents"], c["totalPaymentsCents"]),
    }
    changed_lines = [ln for ln, (ov, cv) in line_map.items() if cv - ov != 0]
    desc = f"Changed lines: {', '.join(changed_lines)}." if changed_lines else "No net change to lines 1 through 15."
    expl = f"Correction category: income. Compared with the original return. {desc} Provide the specific reason and supporting documents before filing."
    return {
        "taxYear": 2025,
        "qualifyingSurvivingSpouse": bool(case.get("qss", False)) and case.get("status", "single") == "mfj",
        "explanation": expl,
        "warningCount": 4 if (a.get("hasWarning") or c.get("hasWarning")) else 3,
        "line1": {"originalCents": a["agiCents"], "changeCents": c["agiCents"] - a["agiCents"], "correctedCents": c["agiCents"]},
        "line3": {"originalCents": vals["a3"], "changeCents": vals["c3"] - vals["a3"], "correctedCents": vals["c3"]},
        "line4a": {"originalCents": a["qbiDeductionCents"], "changeCents": c["qbiDeductionCents"] - a["qbiDeductionCents"], "correctedCents": c["qbiDeductionCents"]},
        "line5": {"originalCents": vals["a5"], "changeCents": vals["change5"], "correctedCents": vals["c5"]},
        "settlement": svals,
    }


def prove_form_1040x(prove, expect_counterexample) -> None:
    a1, a2, a4a, a4b, c1, c2, c4a, c4b = Ints("xA1 xA2 xA4a xA4b xC1 xC2 xC4a xC4b")
    pay, paid, over, tax = Ints("xPay xPaid xOver xTax")
    dom = [a2 >= 0, a4a >= 0, a4b >= 0, c2 >= 0, c4a >= 0, c4b >= 0]
    m = form_1040x_balances_model(a1, a2, a4a, a4b, c1, c2, c4a, c4b)
    prove(
        "form-1040x Line 5 un-clamping, QBI 4a trigger, and negative-to-negative symmetry",
        [
            *dom,
            Not(And(
                m["a5"] + m["change5"] == m["c5"],
                m["c5"] >= 0,
                # Both negative -> no inflated positive changeCents
                Implies(And(m["rawA5"] <= 0, m["rawC5"] <= 0), And(m["a5"] == 0, m["c5"] == 0, m["change5"] == 0)),
                # Negative to positive with 4a-only change -> un-clamps a5 to rawA5
                Implies(And(a1 == c1, a2 == c2, a4b == c4b, a4a != c4a, m["rawA5"] < 0, m["rawC5"] > 0),
                        And(m["a5"] == m["rawA5"], m["change5"] == m["rawC5"] - m["rawA5"])),
                # Identical inputs -> zero change
                Implies(And(a1 == c1, a2 == c2, a4a == c4a, a4b == c4b), m["change5"] == 0),
            )),
        ],
    )
    for mode in ROUNDING_MODES:
        s = form_1040x_settlement_model(pay, paid, over, tax, mode)
        extra_wd = (
            [s["16"] % 100 == 0, s["17"] % 100 == 0, s["18"] % 100 == 0, s["19"] % 100 == 0, s["20"] % 100 == 0, s["21"] % 100 == 0]
            if mode == "wholeDollar"
            else []
        )
        prove(
            f"form-1040x {mode} settlement lines 16-23 cash conservation and roundForSettlement",
            [
                pay >= 0, paid >= 0, over >= 0, tax >= 0,
                Not(And(
                    s["20"] >= 0,
                    s["21"] >= 0,
                    Or(s["20"] == 0, s["21"] == 0),
                    s["22"] - s["20"] + s["18"] - s["16"] == _line_nonneg(pay, mode) - _line_nonneg(tax, mode),
                    *extra_wd,
                )),
            ],
        )
    bad_round = form_1040x_settlement_model(pay, paid, over, tax, "wholeDollar", round_settlement=False)
    expect_counterexample(
        "form-1040x mutant omitting roundForSettlement in wholeDollar mode leaves fractional cents on lines 16-21",
        [pay >= 0, paid >= 0, over >= 0, tax >= 0, Not(And(bad_round["20"] % 100 == 0, bad_round["21"] % 100 == 0))],
    )
    # Mutant 1: omitting a4a != c4a fails to un-clamp on QBI-only transitions
    bad_qbi = form_1040x_balances_model(a1, a2, a4a, a4b, c1, c2, c4a, c4b, include_4a_change=False)
    expect_counterexample(
        "form-1040x mutant omitting 4a change check",
        [
            *dom, a1 == c1, a2 == c2, a4b == c4b, a4a != c4a,
            bad_qbi["rawA5"] < 0, bad_qbi["rawC5"] > 0,
            Not(bad_qbi["a5"] == bad_qbi["rawA5"]),
        ],
    )
    # Mutant 2: un-clamping a5 when both rawA5 and rawC5 are negative inflates change5 > 0
    bad_neg = form_1040x_balances_model(a1, a2, a4a, a4b, c1, c2, c4a, c4b, unclamp_only_when_c5_pos=False)
    expect_counterexample(
        "form-1040x mutant asymmetric negative-to-negative un-clamp",
        [
            *dom, bad_neg["rawA5"] < 0, bad_neg["rawC5"] < 0, a1 != c1,
            Not(bad_neg["change5"] == 0),
        ],
    )
