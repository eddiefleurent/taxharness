"""Bounded Z3 proofs and concrete evaluator for pipeline box dominance and native-PDF pre-image crossfooting."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from common import _max0, concrete_values, z3_signed_dollars


def box_dominance_finding_z3(
    voided,
    has_amount,
    amount,
    has_gross,
    gross,
    *,
    respect_voided: bool = True,
    enforce_dominance: bool = True,
):
    if not enforce_dominance:
        return BoolVal(False)
    active = Not(voided) if respect_voided else BoolVal(True)
    exceeds = If(has_gross, amount > gross, amount > 0)
    return And(active, has_amount, exceeds)


def w2_sub_dominance_finding_z3(
    voided,
    has_amount,
    amount,
    has_sub_wages,
    sub_wages,
    has_box1,
    box1,
    *,
    respect_voided: bool = True,
    fallback_to_box1: bool = True,
):
    has_gross = Or(has_sub_wages, has_box1) if fallback_to_box1 else has_sub_wages
    gross = If(has_sub_wages, sub_wages, box1) if fallback_to_box1 else sub_wages
    return box_dominance_finding_z3(voided, has_amount, amount, has_gross, gross, respect_voided=respect_voided)


def printed_interval_z3(value, rounded, nonnegative, *, exact_half_up: bool = True):
    is_rounded = And(rounded, value % 100 == 0)
    if exact_half_up:
        raw_lo = value - If(value > 0, IntVal(50), IntVal(49))
        raw_hi = value + If(value < 0, IntVal(50), IntVal(49))
    else:
        raw_lo = value - IntVal(50)
        raw_hi = value + IntVal(50)
    lo = If(is_rounded, If(nonnegative, _max0(raw_lo), raw_lo), value)
    hi = If(is_rounded, raw_hi, value)
    return lo, hi


def signed_interval_sum_contains_zero_z3(terms, *, exact_half_up: bool = True):
    low = IntVal(0)
    high = IntVal(0)
    for value, sign, nonnegative in terms:
        t_lo, t_hi = printed_interval_z3(value, BoolVal(True), nonnegative, exact_half_up=exact_half_up)
        if sign == 1:
            low = low + t_lo
            high = high + t_hi
        else:
            low = low - t_hi
            high = high - t_lo
    return And(low <= 0, high >= 0)


def pipeline_crossfoot_expected(case: dict) -> dict:
    if case["kind"] == "dominance":
        form = case["form"]
        voided = BoolVal(bool(case.get("voided", False)))
        findings = 0
        if form == "w2":
            has_b1 = BoolVal(case.get("box1") is not None)
            b1_val = IntVal(case.get("box1") or 0)
            checks = {
                "fed": box_dominance_finding_z3(
                    voided,
                    BoolVal(case.get("box2") is not None),
                    IntVal(case.get("box2") or 0),
                    has_b1,
                    b1_val,
                ),
            }
            for i, st in enumerate(case.get("states") or []):
                checks[f"st_{i}"] = w2_sub_dominance_finding_z3(
                    voided,
                    BoolVal(st.get("box17") is not None),
                    IntVal(st.get("box17") or 0),
                    BoolVal(st.get("box16") is not None),
                    IntVal(st.get("box16") or 0),
                    has_b1,
                    b1_val,
                )
            for i, loc in enumerate(case.get("locals") or []):
                checks[f"loc_{i}"] = w2_sub_dominance_finding_z3(
                    voided,
                    BoolVal(loc.get("box19") is not None),
                    IntVal(loc.get("box19") or 0),
                    BoolVal(loc.get("box18") is not None),
                    IntVal(loc.get("box18") or 0),
                    has_b1,
                    b1_val,
                )
            findings = sum(int(v) for v in concrete_values(checks).values())
        elif form == "1099r":
            f1 = box_dominance_finding_z3(
                voided,
                BoolVal(case.get("box2a") is not None),
                IntVal(case.get("box2a") or 0),
                BoolVal(case.get("box1") is not None),
                IntVal(case.get("box1") or 0),
            )
            f2 = box_dominance_finding_z3(
                voided,
                BoolVal(case.get("box4") is not None),
                IntVal(case.get("box4") or 0),
                BoolVal(case.get("box1") is not None),
                IntVal(case.get("box1") or 0),
            )
            vals = concrete_values({"f1": f1, "f2": f2})
            findings = int(vals["f1"]) + int(vals["f2"])
        elif form == "1099div":
            f1 = box_dominance_finding_z3(
                voided,
                BoolVal(case.get("box1b") is not None),
                IntVal(case.get("box1b") or 0),
                BoolVal(case.get("box1a") is not None),
                IntVal(case.get("box1a") or 0),
            )
            gross_parts = [case.get("box1a"), case.get("box2a"), case.get("box3"), case.get("box12")]
            has_gross = any(v is not None for v in gross_parts)
            gross_val = sum(v or 0 for v in gross_parts)
            f2 = box_dominance_finding_z3(
                voided,
                BoolVal(case.get("box4") is not None),
                IntVal(case.get("box4") or 0),
                BoolVal(has_gross),
                IntVal(gross_val),
            )
            vals = concrete_values({"f1": f1, "f2": f2})
            findings = int(vals["f1"]) + int(vals["f2"])
        else:
            gross_parts = [case.get("box1"), case.get("box3"), case.get("box8")]
            has_gross = any(v is not None for v in gross_parts)
            gross_val = sum(v or 0 for v in gross_parts)
            f = box_dominance_finding_z3(
                voided,
                BoolVal(case.get("box4") is not None),
                IntVal(case.get("box4") or 0),
                BoolVal(has_gross),
                IntVal(gross_val),
            )
            findings = int(concrete_values({"f": f})["f"])
        return {"findingCount": findings}

    if case["kind"] == "interval":
        lo, hi = printed_interval_z3(IntVal(case["value"]), BoolVal(case["rounded"]), BoolVal(case["nonnegative"]))
        vals = concrete_values({"lo": lo, "hi": hi})
        return {"interval": [vals["lo"], vals["hi"]]}

    terms = [(IntVal(t["value"]), int(t["sign"]), BoolVal(bool(t.get("nonnegative", False)))) for t in case["terms"]]
    ok = signed_interval_sum_contains_zero_z3(terms)
    return {"containsZero": concrete_values({"ok": ok})["ok"]}


def prove_pipeline_crossfoot(prove, expect_counterexample) -> None:
    amount, b1, b2, b3, b4 = Ints("cfAmt cfB1 cfB2 cfB3 cfB4")
    voided, has_amt, has_g = Bool("cfVoided"), Bool("cfHasAmt"), Bool("cfHasG")
    gross_div = b1 + b2 + b3 + b4
    gross_int = b1 + b2 + b3

    f_w2 = box_dominance_finding_z3(voided, has_amt, amount, has_g, b1)
    f_div = box_dominance_finding_z3(voided, has_amt, amount, has_g, gross_div)
    f_int = box_dominance_finding_z3(voided, has_amt, amount, has_g, gross_int)
    prove(
        "pipeline crossfoot box dominance for W-2, 1099-R, 1099-DIV, and 1099-INT",
        [
            amount >= 0,
            b1 >= 0,
            b2 >= 0,
            b3 >= 0,
            b4 >= 0,
            Not(And(
                Implies(voided, And(Not(f_w2), Not(f_div), Not(f_int))),
                Implies(And(Not(voided), has_amt, has_g, amount > b1), f_w2),
                Implies(And(Not(voided), has_amt, has_g, amount <= b1), Not(f_w2)),
                Implies(And(Not(voided), has_amt, Not(has_g), amount > 0), f_w2),
                Implies(And(Not(voided), has_amt, has_g, amount > gross_div), f_div),
                Implies(And(Not(voided), has_amt, has_g, amount <= gross_div), Not(f_div)),
                Implies(And(Not(voided), has_amt, has_g, amount > gross_int), f_int),
                Implies(And(Not(voided), has_amt, has_g, amount <= gross_int), Not(f_int)),
            )),
        ],
    )

    void_mut = box_dominance_finding_z3(voided, has_amt, amount, has_g, b1, respect_voided=False)
    expect_counterexample(
        "pipeline crossfoot unvoided mutant flags voided form",
        [amount >= 0, b1 >= 0, voided, void_mut],
    )
    dom_mut = box_dominance_finding_z3(voided, has_amt, amount, has_g, b1, enforce_dominance=False)
    expect_counterexample(
        "pipeline crossfoot missing dominance check misses withholding > gross",
        [amount >= 0, b1 >= 0, Not(voided), has_amt, has_g, amount > b1, Not(dom_mut)],
    )

    sub_wages = Int("cfSubWages")
    has_sub = Bool("cfHasSub")
    f_sub = w2_sub_dominance_finding_z3(voided, has_amt, amount, has_sub, sub_wages, has_g, b1)
    prove(
        "pipeline crossfoot W-2 state/local withholding dominance with Box 1 fallback",
        [
            amount >= 0,
            sub_wages >= 0,
            b1 >= 0,
            Not(And(
                Implies(voided, Not(f_sub)),
                Implies(And(Not(voided), has_amt, has_sub, amount > sub_wages), f_sub),
                Implies(And(Not(voided), has_amt, has_sub, amount <= sub_wages), Not(f_sub)),
                Implies(And(Not(voided), has_amt, Not(has_sub), has_g, amount > b1), f_sub),
                Implies(And(Not(voided), has_amt, Not(has_sub), has_g, amount <= b1), Not(f_sub)),
                Implies(And(Not(voided), has_amt, Not(has_sub), Not(has_g), amount > 0), f_sub),
                Implies(And(Not(voided), has_amt, Not(has_sub), Not(has_g), amount == 0), Not(f_sub)),
            )),
        ],
    )
    no_fallback_mut = w2_sub_dominance_finding_z3(
        voided, has_amt, amount, has_sub, sub_wages, has_g, b1, fallback_to_box1=False
    )
    expect_counterexample(
        "pipeline crossfoot omitting Box 1 fallback falsely flags valid W-2 state/local withholding",
        [amount > 0, b1 >= amount, Not(voided), has_amt, Not(has_sub), has_g, no_fallback_mut != f_sub],
    )
    box1_only_mut = box_dominance_finding_z3(voided, has_amt, amount, has_g, b1)
    expect_counterexample(
        "pipeline crossfoot ignoring Box 16/18 wages misses swapped state/local withholding",
        [amount > sub_wages, sub_wages >= 0, b1 >= amount, Not(voided), has_amt, has_sub, has_g, box1_only_mut != f_sub],
    )

    x, v = Ints("cfX cfV")
    lo, hi = printed_interval_z3(v, BoolVal(True), BoolVal(False))
    prove(
        "native-pdf printedInterval exact half-up-away-from-zero pre-image biconditional",
        [
            v % 100 == 0,
            Not((z3_signed_dollars(x, 1) == v) == And(x >= lo, x <= hi)),
        ],
    )

    sym_lo, sym_hi = printed_interval_z3(v, BoolVal(True), BoolVal(False), exact_half_up=False)
    expect_counterexample(
        "native-pdf symmetric +-50 interval mutant admits non-pre-image values",
        [v % 100 == 0, Not((z3_signed_dollars(x, 1) == v) == And(x >= sym_lo, x <= sym_hi))],
    )

    p, b, w = Ints("cfProc cfBasis cfWash")
    g = p - b + w
    vp, vb, vw, vg = (z3_signed_dollars(val, 1) for val in (p, b, w, g))
    feasible = signed_interval_sum_contains_zero_z3([
        (vp, 1, BoolVal(False)),
        (vb, -1, BoolVal(False)),
        (vw, 1, BoolVal(True)),
        (vg, -1, BoolVal(False)),
    ])
    prove(
        "native-pdf signed interval sum soundness on exact rounded gain/loss identity",
        [w >= 0, Not(feasible)],
    )

    # Nonnegative pre-image lower bound at 0 must be 0, never negative.
    lo_nn, hi_nn = printed_interval_z3(v, BoolVal(True), BoolVal(True))
    prove(
        "native-pdf nonnegative printedInterval preserves non-negativity",
        [v >= 0, v % 100 == 0, Not(And(lo_nn >= 0, hi_nn >= lo_nn, Implies(v == 0, And(lo_nn == 0, hi_nn == 49))))],
    )
    bad_lo_nn, _ = printed_interval_z3(IntVal(0), BoolVal(True), BoolVal(False))
    expect_counterexample(
        "native-pdf missing nonnegative clamp permits negative wash-sale pre-image",
        [Not(Or(bad_lo_nn >= 0, BoolVal(False)))],
    )
