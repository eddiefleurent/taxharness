"""Z3 proofs and concrete evaluator for IRC 172 NOL carryforward deduction."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_cents

STANDARD_DEDUCTION_2025_SINGLE = 1_575_000


def nol_carryforward_model(
    pre2018_in,
    post2017_in,
    taxable_before_nol,
    mode: str,
    *,
    post_num: int = 4,
    post_den: int = 5,
    apply_80_on_remaining: bool = True,
):
    pre_in = _line_nonneg(pre2018_in, mode)
    post_in = _line_nonneg(post2017_in, mode)
    total_in = pre_in + post_in
    base_ti = _max0(taxable_before_nol)
    pre_allowed = _min2(pre_in, base_ti)
    remaining_ti = _max0(base_ti - pre_allowed)
    limit_base = remaining_ti if apply_80_on_remaining else base_ti
    post_limit = _round_nonneg(limit_base * post_num, post_den, mode)
    post_allowed = _min2(post_in, post_limit)
    allowed = pre_allowed + post_allowed
    pre_out = pre_in - pre_allowed
    post_out = post_in - post_allowed
    total_out = pre_out + post_out
    return {
        "pre2018CarryforwardInCents": pre_in,
        "post2017CarryforwardInCents": post_in,
        "totalCarryforwardInCents": total_in,
        "taxableIncomeBeforeNolCents": base_ti,
        "post2017LimitCents": post_limit,
        "pre2018AllowedCents": pre_allowed,
        "post2017AllowedCents": post_allowed,
        "allowedDeductionCents": allowed,
        "schedule1Line8aCents": If(allowed == 0, IntVal(0), -allowed),
        "pre2018CarryforwardOutCents": pre_out,
        "post2017CarryforwardOutCents": post_out,
        "carryforwardOutCents": total_out,
    }


def nol_carryforward_expected(case: dict) -> dict | None:
    mode = case["mode"]
    m = nol_carryforward_model(
        IntVal(case["pre2018CarryforwardCents"]),
        IntVal(case["post2017CarryforwardCents"]),
        IntVal(case["taxableIncomeBeforeNolCents"]),
        mode,
    )
    vals = concrete_cents(m)
    if vals["totalCarryforwardInCents"] <= 0:
        return None
    vals["hasCarryforwardWarning"] = vals["carryforwardOutCents"] > 0
    income = case["taxableIncomeBeforeNolCents"]
    whole = case["year"] == 2025 and case["status"] == "single" and income >= 0
    wages = income + STANDARD_DEDUCTION_2025_SINGLE
    vals["wholeReturn"] = [vals["taxableIncomeBeforeNolCents"], wages + vals["schedule1Line8aCents"]] if whole else None
    return vals


def prove_nol_carryforward(prove, expect_counterexample) -> None:
    pre, post, ti = Ints("nolPre nolPost nolTi")
    dom = [pre >= 0, post >= 0]
    for mode in ROUNDING_MODES:
        m = nol_carryforward_model(pre, post, ti, mode)
        mode_dom = [*dom, ti % 100 == 0] if mode == "wholeDollar" else dom
        prove(
            f"nol-carryforward {mode} IRC 172 conservation and 80% post-2017 limit",
            [
                *mode_dom,
                Not(And(
                    m["pre2018AllowedCents"] >= 0,
                    m["post2017AllowedCents"] >= 0,
                    m["pre2018CarryforwardOutCents"] >= 0,
                    m["post2017CarryforwardOutCents"] >= 0,
                    m["allowedDeductionCents"] + m["carryforwardOutCents"] == m["totalCarryforwardInCents"],
                    m["allowedDeductionCents"] <= m["taxableIncomeBeforeNolCents"],
                    m["post2017AllowedCents"] <= m["post2017LimitCents"],
                    Implies(ti <= 0, m["allowedDeductionCents"] == 0),
                    Implies(m["pre2018CarryforwardInCents"] >= m["taxableIncomeBeforeNolCents"],
                            m["post2017AllowedCents"] == 0),
                )),
            ],
        )
        # Mutant: applying 80% post-2017 limit to unreduced taxable income can exceed taxable income
        bad = nol_carryforward_model(pre, post, ti, mode, apply_80_on_remaining=False)
        expect_counterexample(
            f"nol-carryforward mutant 80% on unreduced taxable income {mode}",
            [*dom, ti > 0, Not(bad["allowedDeductionCents"] <= bad["taxableIncomeBeforeNolCents"])],
        )
