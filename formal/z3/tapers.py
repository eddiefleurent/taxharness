"""Z3 proofs and concrete evaluators for integer-cent phase-out taper combinators."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not, Or, simplify

from common import CheckError, expect_counterexample, prove, zmax

TAPER_ROUNDING_MODES = ("halfUp", "floor", "ceil", "wholeDollar")
TAPER_STEP_MODES = ("ceil", "floor")
TAPER_RATIO_BASES = ("reduction", "remaining")
TAPER_DEFAULTS = {"floorCents": 0, "rounding": "halfUp", "stepMode": "ceil", "basis": "reduction"}


def z3_taper_round(num, den, rounding: str):
    if rounding == "halfUp":
        expr = (2 * num + den) / (2 * den)
    elif rounding == "floor":
        expr = num / den
    elif rounding == "ceil":
        expr = (num + den - 1) / den
    elif rounding == "wholeDollar":
        expr = ((num + 50 * den) / (100 * den)) * 100
    else:
        raise CheckError(1, f"unknown taper rounding {rounding}")
    return If(num <= 0, IntVal(0), expr)


def taper_linear_model(
    max_c,
    floor_c,
    income,
    start,
    rate_num,
    rate_den,
    rounding: str,
    *,
    clamp_floor: bool = True,
):
    span = max_c - floor_c
    excess = income - start
    reduction = z3_taper_round(excess * rate_num, rate_den, rounding)
    clamped = If(reduction >= span, floor_c, max_c - reduction) if clamp_floor else max_c - reduction
    return If(Or(income <= start, span == 0, rate_num == 0), max_c, clamped)


def taper_stepped_model(
    max_c,
    floor_c,
    income,
    start,
    step_c,
    drop_c,
    step_mode: str,
    *,
    clamp_floor: bool = True,
):
    span = max_c - floor_c
    excess = income - start
    steps = (excess + step_c - 1) / step_c if step_mode == "ceil" else excess / step_c
    reduction = steps * drop_c
    clamped = If(reduction >= span, floor_c, max_c - reduction) if clamp_floor else max_c - reduction
    return If(Or(income <= start, span == 0, drop_c == 0), max_c, clamped)


def taper_ratio_model(
    max_c,
    floor_c,
    income,
    start,
    range_c,
    rounding: str,
    basis: str,
    *,
    clamp_bounds: bool = True,
):
    span = max_c - floor_c
    excess = income - start
    if basis == "remaining":
        rem = z3_taper_round(span * (range_c - excess), range_c, rounding)
        mid = If(rem >= span, max_c, floor_c + rem) if clamp_bounds else floor_c + rem
    elif basis == "reduction":
        red = z3_taper_round(span * excess, range_c, rounding)
        mid = If(red >= span, floor_c, max_c - red) if clamp_bounds else max_c - red
    else:
        raise CheckError(1, f"unknown ratio basis {basis}")
    after_end = If(excess >= range_c, floor_c, mid)
    return If(Or(income <= start, span == 0), max_c, after_end)


def taper_expected(case: dict) -> int:
    case = {**TAPER_DEFAULTS, **case}
    kind = case["kind"]
    if kind == "linear":
        expr = taper_linear_model(
            IntVal(case["maxCents"]),
            IntVal(case["floorCents"]),
            IntVal(case["incomeCents"]),
            IntVal(case["startCents"]),
            IntVal(case["rateNum"]),
            IntVal(case["rateDen"]),
            case["rounding"],
        )
    elif kind == "stepped":
        expr = taper_stepped_model(
            IntVal(case["maxCents"]),
            IntVal(case["floorCents"]),
            IntVal(case["incomeCents"]),
            IntVal(case["startCents"]),
            IntVal(case["stepCents"]),
            IntVal(case["dropPerStepCents"]),
            case["stepMode"],
        )
    elif kind == "ratio":
        expr = taper_ratio_model(
            IntVal(case["maxCents"]),
            IntVal(case["floorCents"]),
            IntVal(case["incomeCents"]),
            IntVal(case["startCents"]),
            IntVal(case["rangeCents"]),
            case["rounding"],
            case["basis"],
        )
    else:
        raise CheckError(1, f"unknown taper case kind {kind}")
    return simplify(expr).as_long()


def taper_cases() -> list[dict]:
    cases: list[dict] = []
    for rounding in TAPER_ROUNDING_MODES:
        for max_c, floor_c, start_c, rnum, rden, incomes in (
            (4_000_000, 1_000_000, 50_000_000, 3, 10, (-10_000, 50_000_000, 50_000_001, 50_000_002, 55_000_000, 60_000_000, 90_000_000)),
            (600_000, 0, 7_500_000, 3, 50, (0, 7_500_000, 7_500_009, 12_500_000, 17_500_000, 20_000_000)),
            (2_584_000, 0, 2_904_000, 197_780, 1_000_000, (2_904_000, 2_904_001, 10_000_000, 16_000_000)),
            (150, 50, 0, 1, 3, (-5, 0, 1, 2, 150, 300, 10_000_000_000_000)),
            (500_000, 500_000, 1_000_000, 1, 2, (0, 2_000_000)),
            (500_000, 100_000, 1_000_000, 0, 1, (0, 2_000_000)),
            (9_007_199_254_740_991, -9_007_199_254_740_991, -9_007_199_254_740_991, 1, 1, (1,)),
        ):
            for inc in incomes:
                cases.append({
                    "kind": "linear",
                    "maxCents": max_c,
                    "floorCents": floor_c,
                    "incomeCents": inc,
                    "startCents": start_c,
                    "rateNum": rnum,
                    "rateDen": rden,
                    "rounding": rounding,
                })
    for step_mode in TAPER_STEP_MODES:
        for max_c, floor_c, start_c, step_c, drop_c, incomes in (
            (440_000, 0, 20_000_000, 100_000, 5_000, (-50_000, 20_000_000, 20_000_001, 20_099_999, 20_100_000, 28_800_000, 9_000_000_000_000_000)),
            (2_500_000, 0, 15_000_000, 100_000, 10_000, (15_000_000, 15_099_999, 15_100_000, 40_000_000)),
            (100, 0, 20_000_000, 100_000, 5, (20_000_000, 20_000_001, 21_900_001, 22_000_000)),
            (500_000, 100_000, 1_000_000, 100_000, 20_000, (1_000_000, 1_000_001, 3_000_000, 5_000_000)),
        ):
            for inc in incomes:
                cases.append({
                    "kind": "stepped",
                    "maxCents": max_c,
                    "floorCents": floor_c,
                    "incomeCents": inc,
                    "startCents": start_c,
                    "stepCents": step_c,
                    "dropPerStepCents": drop_c,
                    "stepMode": step_mode,
                })
    for rounding in TAPER_ROUNDING_MODES:
        for basis in TAPER_RATIO_BASES:
            for max_c, floor_c, start_c, range_c, incomes in (
                (250_000, 0, 8_000_000, 1_000_000, (-1, 8_000_000, 8_000_001, 8_500_000, 8_999_999, 9_000_000, 12_000_000)),
                (250_000, 0, 8_500_000, 1_500_000, (8_500_000, 9_250_000, 9_999_999, 10_000_000)),
                (160, 0, 1_000, 1_000, (1_000, 1_001, 1_500, 1_999, 2_000)),
                (1_001, 100, 500, 2, (499, 500, 501, 502)),
            ):
                for inc in incomes:
                    cases.append({
                        "kind": "ratio",
                        "maxCents": max_c,
                        "floorCents": floor_c,
                        "incomeCents": inc,
                        "startCents": start_c,
                        "rangeCents": range_c,
                        "rounding": rounding,
                        "basis": basis,
                    })
    return cases + _default_and_unit_span_taper_cases()


def _default_and_unit_span_taper_cases() -> list[dict]:
    """Rows that omit optional fields (TS defaults) or pin a one-cent span and a one-unit numerator."""
    linear = {"kind": "linear", "maxCents": 1_000, "startCents": 0, "rateNum": 1, "rateDen": 3}
    stepped = {"kind": "stepped", "maxCents": 1_000, "startCents": 0, "stepCents": 10, "dropPerStepCents": 7}
    ratio = {"kind": "ratio", "maxCents": 1_000, "startCents": 0, "rangeCents": 3}
    unit_span = {"maxCents": 101, "floorCents": 100, "startCents": 0, "incomeCents": 5}
    return [
        *({**linear, "incomeCents": inc} for inc in (5, 10_000)),
        *({**stepped, "incomeCents": inc} for inc in (15, 100_000)),
        *({**ratio, "incomeCents": inc} for inc in (1, 3)),
        {"kind": "linear", "maxCents": 1_000, "floorCents": 0, "startCents": 0, "incomeCents": 1, "rateNum": 1, "rateDen": 100, "rounding": "ceil"},
        {"kind": "linear", **unit_span, "rateNum": 1, "rateDen": 1, "rounding": "halfUp"},
        {"kind": "linear", "maxCents": 1_000, "floorCents": 0, "startCents": 0, "incomeCents": 49, "rateNum": 1, "rateDen": 1, "rounding": "wholeDollar"},
        {"kind": "stepped", **unit_span, "stepCents": 1, "dropPerStepCents": 1, "stepMode": "ceil"},
        {"kind": "ratio", **unit_span, "rangeCents": 10, "rounding": "halfUp", "basis": "reduction"},
    ]


def prove_tapers() -> None:
    max_c, floor_c, inc1, inc2, start_c = Ints("tMax tFloor tInc1 tInc2 tStart")
    base_domain = floor_c <= max_c
    span = max_c - floor_c

    linear_rates = ((0, 1), (1, 1), (1, 4), (3, 10), (3, 50), (197_780, 1_000_000))
    for rounding in TAPER_ROUNDING_MODES:
        for rnum, rden in linear_rates:
            res1 = taper_linear_model(max_c, floor_c, inc1, start_c, IntVal(rnum), IntVal(rden), rounding)
            res2 = taper_linear_model(max_c, floor_c, inc2, start_c, IntVal(rnum), IntVal(rden), rounding)
            prove(
                f"taper linear bounds [{rounding} {rnum}/{rden}]",
                [base_domain, Not(And(floor_c <= res1, res1 <= max_c))],
            )
            prove(
                f"taper linear antitonicity [{rounding} {rnum}/{rden}]",
                [base_domain, inc1 <= inc2, Not(res2 <= res1)],
            )
            prove(
                f"taper linear lower boundary exactness [{rounding} {rnum}/{rden}]",
                [base_domain, inc1 <= start_c, Not(res1 == max_c)],
            )
            if rnum > 0:
                margin = 100 if rounding == "wholeDollar" else 1
                prove(
                    f"taper linear full phase-out floor exactness [{rounding} {rnum}/{rden}]",
                    [base_domain, (inc1 - start_c) * rnum >= (span + margin) * rden, Not(res1 == floor_c)],
                )
    expect_counterexample(
        "taper linear without floor clamp violates floor bound",
        [base_domain, Not(taper_linear_model(max_c, floor_c, inc1, start_c, IntVal(3), IntVal(10), "halfUp", clamp_floor=False) >= floor_c)],
    )
    expect_counterexample(
        "taper linear floor rounding mutant can exceed halfUp result",
        [base_domain, Not(
            taper_linear_model(max_c, floor_c, inc1, start_c, IntVal(3), IntVal(10), "floor")
            <= taper_linear_model(max_c, floor_c, inc1, start_c, IntVal(3), IntVal(10), "halfUp")
        )],
    )

    step_schedules = (
        (100_000, 5_000),
        (100_000, 10_000),
        (100_000, 20_000),
        (100_000, 100_000),
        (100_000, 5),
        (1_000_000, 15),
    )
    for step_mode in TAPER_STEP_MODES:
        for step_c, drop_c in step_schedules:
            res1 = taper_stepped_model(max_c, floor_c, inc1, start_c, IntVal(step_c), IntVal(drop_c), step_mode)
            res2 = taper_stepped_model(max_c, floor_c, inc2, start_c, IntVal(step_c), IntVal(drop_c), step_mode)
            prove(
                f"taper stepped bounds [{step_mode} {drop_c}/{step_c}]",
                [base_domain, Not(And(floor_c <= res1, res1 <= max_c))],
            )
            prove(
                f"taper stepped antitonicity [{step_mode} {drop_c}/{step_c}]",
                [base_domain, inc1 <= inc2, Not(res2 <= res1)],
            )
            prove(
                f"taper stepped lower boundary exactness [{step_mode} {drop_c}/{step_c}]",
                [base_domain, inc1 <= start_c, Not(res1 == max_c)],
            )
            full_steps = (span + drop_c - 1) / drop_c
            prove(
                f"taper stepped full phase-out floor exactness [{step_mode} {drop_c}/{step_c}]",
                [base_domain, inc1 >= start_c + full_steps * step_c, Not(res1 == floor_c)],
            )
            if step_mode == "ceil":
                at_plus_one = taper_stepped_model(max_c, floor_c, start_c + 1, start_c, IntVal(step_c), IntVal(drop_c), "ceil")
                prove(
                    f"taper stepped ceil first-cent drop [{drop_c}/{step_c}]",
                    [floor_c < max_c, Not(at_plus_one == zmax(floor_c, max_c - drop_c))],
                )
            else:
                at_before_step = taper_stepped_model(max_c, floor_c, start_c + step_c - 1, start_c, IntVal(step_c), IntVal(drop_c), "floor")
                prove(
                    f"taper stepped floor grace before full step [{drop_c}/{step_c}]",
                    [base_domain, Not(at_before_step == max_c)],
                )
    prove(
        "taper stepped ceil <= floor everywhere",
        [base_domain, Not(
            taper_stepped_model(max_c, floor_c, inc1, start_c, IntVal(100_000), IntVal(5_000), "ceil")
            <= taper_stepped_model(max_c, floor_c, inc1, start_c, IntVal(100_000), IntVal(5_000), "floor")
        )],
    )
    expect_counterexample(
        "taper stepped without floor clamp violates floor bound",
        [base_domain, Not(taper_stepped_model(max_c, floor_c, inc1, start_c, IntVal(100_000), IntVal(5_000), "ceil", clamp_floor=False) >= floor_c)],
    )
    expect_counterexample(
        "taper stepped floor mutant violates ceil first-cent drop",
        [floor_c < max_c, Not(
            taper_stepped_model(max_c, floor_c, start_c + 1, start_c, IntVal(100_000), IntVal(5_000), "floor")
            == zmax(floor_c, max_c - 5_000)
        )],
    )

    ratio_ranges = (1, 2, 3, 1_000_000, 1_500_000, 2_000_000, 4_000_000)
    for rounding in TAPER_ROUNDING_MODES:
        for basis in TAPER_RATIO_BASES:
            for range_c in ratio_ranges:
                res1 = taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(range_c), rounding, basis)
                res2 = taper_ratio_model(max_c, floor_c, inc2, start_c, IntVal(range_c), rounding, basis)
                prove(
                    f"taper ratio bounds [{rounding} {basis} range={range_c}]",
                    [base_domain, Not(And(floor_c <= res1, res1 <= max_c))],
                )
                prove(
                    f"taper ratio antitonicity [{rounding} {basis} range={range_c}]",
                    [base_domain, inc1 <= inc2, Not(res2 <= res1)],
                )
                prove(
                    f"taper ratio lower boundary exactness [{rounding} {basis} range={range_c}]",
                    [base_domain, inc1 <= start_c, Not(res1 == max_c)],
                )
                prove(
                    f"taper ratio upper boundary exactness [{rounding} {basis} range={range_c}]",
                    [base_domain, inc1 >= start_c + range_c, Not(res1 == floor_c)],
                )
    prove(
        "taper ratio halfUp reduction <= remaining (tie-break ordering)",
        [base_domain, Not(
            taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(1_000_000), "halfUp", "reduction")
            <= taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(1_000_000), "halfUp", "remaining")
        )],
    )
    expect_counterexample(
        "taper ratio wholeDollar remaining without upper clamp overshoots maxCents",
        [base_domain, Not(
            taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(1_000), "wholeDollar", "remaining", clamp_bounds=False)
            <= max_c
        )],
    )
    expect_counterexample(
        "taper ratio halfUp remaining can exceed reduction on half-cent ties",
        [base_domain, Not(
            taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(1_000_000), "halfUp", "remaining")
            <= taper_ratio_model(max_c, floor_c, inc1, start_c, IntVal(1_000_000), "halfUp", "reduction")
        )],
    )
