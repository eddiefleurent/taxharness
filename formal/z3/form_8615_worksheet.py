"""Z3 proofs and concrete evaluator for Form 8615 Pub. 929 preferential proration worksheet."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _max0, _min2, _round_nonneg, concrete_cents


def clamp_z3(val, lo, hi):
    return _min2(hi, If(val > lo, val, lo))


def prorate_z3(amount, numerator, denominator, mode: str):
    clamped_num = _min2(numerator, denominator)
    return If(
        Or(amount <= 0, numerator <= 0, denominator <= 0),
        IntVal(0),
        _round_nonneg(amount * clamped_num, denominator, mode),
    )


def form_8615_worksheet_model(
    qd_raw,
    ncg_raw,
    line1,
    line2,
    line3,
    line5,
    base,
    second_thr,
    direct,
    agi_raw,
    ws3_ded,
    mode: str,
    *,
    cap_ncg_by_remaining: bool = True,
):
    qd = _max0(qd_raw)
    ncg = _max0(ncg_raw)
    pref_total = qd + ncg
    agi = _max0(agi_raw)

    # Branch 1: line5 < line3 (Pub. 929 Worksheet 3)
    direct_qd = prorate_z3(direct, qd, pref_total, mode)
    qd_after = _max0(qd - direct_qd)
    ncg_after = _max0(ncg - direct + direct_qd)
    line15 = If(agi > 0, prorate_z3(ws3_ded, pref_total, agi, mode), IntVal(0))
    qd_share = prorate_z3(line15, qd, pref_total, mode)
    b1_qd = clamp_z3(qd_after - qd_share, IntVal(0), line5)
    b1_ncg = clamp_z3(ncg_after - line15 + qd_share, IntVal(0), line5 - b1_qd if cap_ncg_by_remaining else line5)

    # Branch 2: line5 >= line3 and line2 <= secondThreshold
    b2_qd = clamp_z3(qd - prorate_z3(second_thr, qd, line1, mode), IntVal(0), line5)
    b2_ncg = clamp_z3(ncg - prorate_z3(second_thr, ncg, line1, mode), IntVal(0), line5 - b2_qd if cap_ncg_by_remaining else line5)

    # Branch 3: line5 >= line3 and line2 > secondThreshold
    b3_qd = clamp_z3(qd_after - prorate_z3(base, qd, line1, mode), IntVal(0), line5)
    ncg_num = _min2(ncg, _max0(line1 - qd))
    b3_ncg = clamp_z3(ncg_after - prorate_z3(base, ncg_num, line1, mode), IntVal(0), line5 - b3_qd if cap_ncg_by_remaining else line5)

    zero = IntVal(0)
    qd_out = If(Or(pref_total <= 0, line5 <= 0), zero, If(line5 < line3, b1_qd, If(line2 <= second_thr, b2_qd, b3_qd)))
    ncg_out = If(Or(pref_total <= 0, line5 <= 0), zero, If(line5 < line3, b1_ncg, If(line2 <= second_thr, b2_ncg, b3_ncg)))
    return {
        "qualifiedDividendsCents": qd_out,
        "netCapitalGainCents": ncg_out,
    }


def form_8615_worksheet_expected(case: dict) -> dict[str, int]:
    mode = case["mode"]
    if case.get("kind") == "clamp":
        v = concrete_cents({"v": clamp_z3(IntVal(case["value"]), IntVal(case["lo"]), IntVal(case["hi"]))})["v"]
        return {"value": v}
    if case.get("kind") == "prorate":
        p_mode = "cents" if case.get("noMath") else mode
        v = concrete_cents({"v": prorate_z3(IntVal(case["amountCents"]), IntVal(case["numeratorCents"]), IntVal(case["denominatorCents"]), p_mode)})["v"]
        return {"value": v}
    m = form_8615_worksheet_model(
        IntVal(case["qualifiedDividendsCents"]),
        IntVal(case["netCapitalGainCents"]),
        IntVal(case["line1Cents"]),
        IntVal(case["line2Cents"]),
        IntVal(case["line3Cents"]),
        IntVal(case["line5Cents"]),
        IntVal(case["baseCents"]),
        IntVal(case["secondThresholdCents"]),
        IntVal(case["directlyConnectedCents"]),
        IntVal(case["agiCents"]),
        IntVal(case["worksheet3DeductionCents"]),
        mode,
    )
    return concrete_cents(m)


def prove_form_8615_worksheet(prove, expect_counterexample) -> None:
    qd, ncg, l1, l2, l3, l5, base, sec, direct, agi, ws3 = Ints(
        "ws8615Qd ws8615Ncg ws8615L1 ws8615L2 ws8615L3 ws8615L5 ws8615Base ws8615Sec ws8615Dir ws8615Agi ws8615Ws3"
    )
    dom = [qd >= 0, ncg >= 0, l1 >= 0, l2 >= 0, l3 >= 0, l5 >= 0, base >= 0, sec >= 0, direct >= 0, agi >= 0, ws3 >= 0]
    for mode in ROUNDING_MODES:
        m = form_8615_worksheet_model(qd, ncg, l1, l2, l3, l5, base, sec, direct, agi, ws3, mode)
        qd_out = m["qualifiedDividendsCents"]
        ncg_out = m["netCapitalGainCents"]
        prove(
            f"form-8615-worksheet {mode} non-negativity and line5 ceiling across all 3 Pub. 929 branches",
            [
                *dom,
                Not(And(
                    qd_out >= 0,
                    ncg_out >= 0,
                    qd_out + ncg_out <= l5,
                    Implies(Or(qd + ncg == 0, l5 == 0), And(qd_out == 0, ncg_out == 0)),
                )),
            ],
        )
        # Mutant: failing to cap netCapitalGainInLine5 by (line5 - qualifiedDividendsInLine5) can exceed line5
        bad = form_8615_worksheet_model(qd, ncg, l1, l2, l3, l5, base, sec, direct, agi, ws3, mode, cap_ncg_by_remaining=False)
        expect_counterexample(
            f"form-8615-worksheet mutant uncapped ncg share exceeds line5 {mode}",
            [*dom, Not(bad["qualifiedDividendsCents"] + bad["netCapitalGainCents"] <= l5)],
        )
