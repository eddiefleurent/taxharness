"""Z3 proofs and Bun replay for state BigInt rational apportionment ratios.

Anchored on `src/tax/states/apportionment-ratio.ts`:
- Exact integer cross-multiplication proofs for `addR`, `subR`, `mulR`, `divR`, `cmpR`, `minR`, `maxR`, `clampUnit`
- Universal half-up rounding proofs for `roundStateRatio` and `roundRatioToFourDecimals`
- Edge-case and scaling proofs for `resolveRatio` (full-year, NY vs non-NY <= 0 denominator, allowsAboveOne)
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Int, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, CheckError, concrete_values, expect_counterexample, prove, read
from state_anchor_definitions import STATE_APPORTIONMENT_RATIO_ANCHORS


def _eq_r(a_num, a_den, b_num, b_den):
    return a_num * b_den == b_num * a_den


def _le_r(a_num, a_den, b_num, b_den):
    return a_num * b_den <= b_num * a_den


def _cmp_r(a_num, a_den, b_num, b_den):
    lhs = a_num * b_den
    rhs = b_num * a_den
    return If(lhs < rhs, IntVal(-1), If(lhs > rhs, IntVal(1), IntVal(0)))


def _min_r(a_num, a_den, b_num, b_den):
    cond = a_num * b_den <= b_num * a_den
    return If(cond, a_num, b_num), If(cond, a_den, b_den)


def _max_r(a_num, a_den, b_num, b_den):
    cond = a_num * b_den >= b_num * a_den
    return If(cond, a_num, b_num), If(cond, a_den, b_den)


def _clamp_unit(num, den):
    return (
        If(num <= 0, IntVal(0), If(num >= den, IntVal(1), num)),
        If(num <= 0, IntVal(1), If(num >= den, IntVal(1), den)),
    )


def _round_state_ratio_rel(num, den, scale, q, rem, mutant: str | None = None):
    if mutant == "round_half_down":
        # (2*num*scale + den - 1) // (2*den) rounds exact half-way ties downward.
        return And(2 * den * q + rem == 2 * num * scale + den - 1, rem >= 0, rem < 2 * den)
    return And(2 * den * q + rem == 2 * num * scale + den, rem >= 0, rem < 2 * den)


def _round_state_ratio_concrete(num, den, scale, mutant: str | None = None):
    if mutant == "round_half_down":
        return (2 * num * scale + den - 1) / (2 * den)
    return (2 * num * scale + den) / (2 * den)


def _resolve_ratio_concrete(
    is_full_year,
    has_explicit,
    exp_num,
    exp_den,
    has_source,
    source,
    denominator,
    is_ny,
    allows_above_one,
    has_scale,
    scale,
    mutant: str | None = None,
):
    eff_scale = If(has_scale == 1, scale, IntVal(1_000))
    # Undefined result encoded as hasResult == 0.
    missing = And(is_full_year == 0, has_explicit == 0, has_source == 0)
    neg_den_pos_src = And(is_full_year == 0, has_explicit == 0, has_source == 1, denominator <= 0, source > 0)

    ny_neg_num = eff_scale if mutant == "ny_nonzero_on_neg_den" else IntVal(0)
    ny_neg_den = eff_scale if mutant == "ny_nonzero_on_neg_den" else IntVal(1)

    raw_num = If(
        has_explicit == 1,
        exp_num,
        If(source <= 0, IntVal(0), source),
    )
    raw_den = If(
        has_explicit == 1,
        exp_den,
        If(source <= 0, IntVal(1), denominator),
    )
    c_num, c_den = _clamp_unit(raw_num, raw_den)
    if mutant == "skip_clamp_unit":
        r_num, r_den = raw_num, raw_den
    else:
        r_num = If(allows_above_one == 1, raw_num, c_num)
        r_den = If(allows_above_one == 1, raw_den, c_den)

    rounded_num = _round_state_ratio_concrete(r_num, r_den, scale, mutant=mutant)
    scaled_num = If(has_scale == 1, rounded_num, r_num)
    scaled_den = If(has_scale == 1, scale, r_den)

    out_num = If(
        is_full_year == 1,
        IntVal(1),
        If(
            missing,
            IntVal(0),
            If(neg_den_pos_src, If(is_ny == 1, ny_neg_num, eff_scale), scaled_num),
        ),
    )
    out_den = If(
        is_full_year == 1,
        IntVal(1),
        If(
            missing,
            IntVal(1),
            If(neg_den_pos_src, If(is_ny == 1, ny_neg_den, eff_scale), scaled_den),
        ),
    )
    return dict(
        hasResult=If(missing, IntVal(0), IntVal(1)),
        num=out_num,
        den=out_den,
    )


def prove_state_apportionment_ratio() -> None:
    try:
        check_snippets(
            STATE_APPORTIONMENT_RATIO_ANCHORS,
            {path: read(path) for path in STATE_APPORTIONMENT_RATIO_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    # 1. Rational operators via exact integer cross-multiplication.
    an, ad, bn, bd = Ints("ar_an ar_ad ar_bn ar_bd")
    r_dom = [ad > 0, bd > 0]
    add_n, add_d = an * bd + bn * ad, ad * bd
    sub_n, sub_d = add_n * bd - bn * add_d, add_d * bd
    mul_n, mul_d = an * bn, ad * bd
    div_n, div_d = mul_n * bd, mul_d * bn
    min_n, min_d = _min_r(an, ad, bn, bd)
    max_n, max_d = _max_r(an, ad, bn, bd)
    cn, cd = _clamp_unit(an, ad)

    prove(
        "state apportionment-ratio add/sub/mul/div/cmp/min/max/clampUnit algebraic laws",
        [
            *r_dom,
            Not(
                And(
                    _eq_r(sub_n, sub_d, an, ad),
                    Implies(bn > 0, _eq_r(div_n, div_d, an, ad)),
                    _cmp_r(an, ad, bn, bd) == -_cmp_r(bn, bd, an, ad),
                    _le_r(min_n, min_d, an, ad),
                    _le_r(min_n, min_d, bn, bd),
                    _le_r(an, ad, max_n, max_d),
                    _le_r(bn, bd, max_n, max_d),
                    _eq_r(min_n * max_d + max_n * min_d, min_d * max_d, add_n, add_d),
                    cd > 0,
                    cn >= 0,
                    cn <= cd,
                    Implies(an <= 0, cn == 0),
                    Implies(an >= ad, cn == cd),
                    Implies(And(an > 0, an < ad), _eq_r(cn, cd, an, ad)),
                )
            ),
        ],
    )

    # 2. Universal roundStateRatio proof via Euclidean division witness (exact cross-multiplication).
    num, den, scale, q, rem = Ints("ar_num ar_den ar_scale ar_q ar_rem")
    num2, den2, q2, rem2 = Ints("ar_num2 ar_den2 ar_q2 ar_rem2")
    k = Int("ar_k")
    rel1 = _round_state_ratio_rel(num, den, scale, q, rem)
    rel2 = _round_state_ratio_rel(num2, den2, scale, q2, rem2)

    prove(
        "state apportionment-ratio roundStateRatio half-ULP bound, tie-up, and unit preservation",
        [
            num >= 0,
            den > 0,
            scale > 0,
            rel1,
            Not(
                And(
                    2 * den * q - 2 * num * scale > -den,
                    2 * den * q - 2 * num * scale <= den,
                    Implies(num <= den, And(q >= 0, q <= scale)),
                    Implies(2 * num * scale == (2 * k - 1) * den, q == k),
                )
            ),
        ],
    )

    prove(
        "state apportionment-ratio roundStateRatio monotonicity and idempotence",
        [
            num >= 0,
            den > 0,
            num2 >= 0,
            den2 > 0,
            scale > 0,
            rel1,
            rel2,
            Not(
                And(
                    Implies(num * den2 <= num2 * den, q <= q2),
                    Implies(And(num2 == q, den2 == scale), q2 == q),
                )
            ),
        ],
    )

    # 3. resolveRatio universal properties (symbolic denominator, source, flags; Euclidean witness for rounding).
    is_fy, has_exp, has_src, is_ny, allows_hi, has_sc = Ints(
        "ar_fy ar_hexp ar_hsrc ar_ny ar_hi ar_hsc"
    )
    src, denom, sc, rq, rrem = Ints("ar_src ar_denom ar_sc ar_rq ar_rrem")
    flags = [
        Or(is_fy == 0, is_fy == 1),
        Or(has_exp == 0, has_exp == 1),
        Or(has_src == 0, has_src == 1),
        Or(is_ny == 0, is_ny == 1),
        Or(allows_hi == 0, allows_hi == 1),
        Or(has_sc == 0, has_sc == 1),
        sc > 0,
    ]
    # Unscaled clamped ratio from positive denominator:
    raw_n = If(src <= 0, IntVal(0), src)
    raw_d = If(src <= 0, IntVal(1), denom)
    cl_n, cl_d = _clamp_unit(raw_n, raw_d)
    prove(
        "state apportionment-ratio resolveRatio bounds when allowsAboveOne is false",
        [
            *flags,
            is_fy == 0,
            has_exp == 0,
            has_src == 1,
            denom > 0,
            allows_hi == 0,
            _round_state_ratio_rel(cl_n, cl_d, sc, rq, rrem),
            Not(And(cl_n >= 0, cl_n <= cl_d, rq >= 0, rq <= sc)),
        ],
    )

    # Zero/negative denominator with positive source: NY -> 0/1, non-NY -> scale/scale (== 1).
    res_neg = _resolve_ratio_concrete(
        IntVal(0), IntVal(0), IntVal(0), IntVal(1), IntVal(1), src, denom, is_ny, allows_hi, has_sc, sc
    )
    prove(
        "state apportionment-ratio resolveRatio non-positive denominator rules (NY vs non-NY)",
        [
            *flags,
            denom <= 0,
            src > 0,
            Not(
                And(
                    res_neg["hasResult"] == 1,
                    Implies(is_ny == 1, And(res_neg["num"] == 0, res_neg["den"] == 1)),
                    Implies(is_ny == 0, And(res_neg["num"] == res_neg["den"], res_neg["den"] == If(has_sc == 1, sc, IntVal(1_000)))),
                )
            ),
        ],
    )

    # Full-year always returns 1/1; missing source without explicit ratio returns undefined.
    res_fy = _resolve_ratio_concrete(
        IntVal(1), has_exp, an, ad, has_src, src, denom, is_ny, allows_hi, has_sc, sc
    )
    res_miss = _resolve_ratio_concrete(
        IntVal(0), IntVal(0), an, ad, IntVal(0), src, denom, is_ny, allows_hi, has_sc, sc
    )
    prove(
        "state apportionment-ratio resolveRatio full-year and missing-source rules",
        [
            *flags,
            ad > 0,
            Not(And(res_fy["hasResult"] == 1, res_fy["num"] == 1, res_fy["den"] == 1, res_miss["hasResult"] == 0)),
        ],
    )

    # Mutants
    expect_counterexample(
        "state apportionment-ratio roundStateRatio half-down tie mutant",
        [
            num >= 0,
            den > 0,
            scale > 0,
            _round_state_ratio_rel(num, den, scale, q, rem, mutant="round_half_down"),
            2 * num * scale == (2 * k - 1) * den,
            Not(q == k),
        ],
    )
    expect_counterexample(
        "state apportionment-ratio resolveRatio skips clampUnit",
        [
            src > denom,
            denom > 0,
            Not(
                _resolve_ratio_concrete(
                    IntVal(0), IntVal(0), IntVal(0), IntVal(1), IntVal(1), src, denom, IntVal(0), IntVal(0), IntVal(0), IntVal(10_000), mutant="skip_clamp_unit"
                )["num"]
                <= _resolve_ratio_concrete(
                    IntVal(0), IntVal(0), IntVal(0), IntVal(1), IntVal(1), src, denom, IntVal(0), IntVal(0), IntVal(0), IntVal(10_000), mutant="skip_clamp_unit"
                )["den"]
            ),
        ],
    )
    expect_counterexample(
        "state apportionment-ratio resolveRatio NY returns non-zero on non-positive denominator",
        [
            denom <= 0,
            src > 0,
            Not(
                _resolve_ratio_concrete(
                    IntVal(0), IntVal(0), IntVal(0), IntVal(1), IntVal(1), src, denom, IntVal(1), IntVal(0), IntVal(0), IntVal(1_000), mutant="ny_nonzero_on_neg_den"
                )["num"]
                == 0
            ),
        ],
    )


def _expected_row(vec: dict, mutant: str | None = None) -> dict[str, int]:
    res = _resolve_ratio_concrete(
        IntVal(1 if vec["residency"] == "full_year" else 0),
        IntVal(1 if vec["explicitRatio"] is not None else 0),
        IntVal(vec["expNum"]),
        IntVal(vec["expDen"]),
        IntVal(1 if vec["source"] is not None else 0),
        IntVal(vec["source"] or 0),
        IntVal(vec["denominator"]),
        IntVal(1 if vec["state"] == "NY" else 0),
        IntVal(1 if vec["allowsAboveOne"] else 0),
        IntVal(1 if vec["scale"] is not None else 0),
        IntVal(vec["scale"] or 10_000),
        mutant=mutant,
    )
    return concrete_values(res)


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_apportionment_ratio.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State apportionment-ratio Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State apportionment-ratio Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    return [
        dict(label="full_year", state="CA", residency="full_year", explicitRatio=None, expNum=0, expDen=1, source=None, denominator=10_000_000, allowsAboveOne=False, scale=10_000),
        dict(label="missing_source", state="CA", residency="part_year", explicitRatio=None, expNum=0, expDen=1, source=None, denominator=10_000_000, allowsAboveOne=False, scale=10_000),
        dict(label="ny_neg_den", state="NY", residency="nonresident", explicitRatio=None, expNum=0, expDen=1, source=500_000, denominator=-100_000, allowsAboveOne=False, scale=10_000),
        dict(label="ca_zero_den_default", state="CA", residency="part_year", explicitRatio=None, expNum=0, expDen=1, source=500_000, denominator=0, allowsAboveOne=False, scale=None),
        dict(label="ca_neg_den_scaled", state="CA", residency="part_year", explicitRatio=None, expNum=0, expDen=1, source=500_000, denominator=-50_000, allowsAboveOne=False, scale=10_000),
        dict(label="neg_source", state="OR", residency="nonresident", explicitRatio=None, expNum=0, expDen=1, source=-10_000, denominator=5_000_000, allowsAboveOne=False, scale=10_000),
        dict(label="clamped_above_one", state="CA", residency="part_year", explicitRatio=None, expNum=0, expDen=1, source=12_000_000, denominator=10_000_000, allowsAboveOne=False, scale=None),
        dict(label="allowed_above_one", state="NY", residency="nonresident", explicitRatio=None, expNum=0, expDen=1, source=12_000_000, denominator=10_000_000, allowsAboveOne=True, scale=10_000),
        dict(label="half_up_tie", state="VA", residency="part_year", explicitRatio=None, expNum=0, expDen=1, source=1, denominator=20_000, allowsAboveOne=False, scale=10_000),
        dict(label="explicit_ratio_scaled", state="NJ", residency="part_year", explicitRatio=0.65125, expNum=65125, expDen=100_000, source=None, denominator=10_000_000, allowsAboveOne=False, scale=10_000),
    ]


def replay_state_apportionment_ratio() -> None:
    from state_calendar_cases import ratio_cases, ratio_expected

    vectors = ratio_cases()
    rows = [dict(vector=v, expected=ratio_expected(v)) for v in vectors]

    for mutant in ("round_half_down", "skip_clamp_unit", "ny_nonzero_on_neg_den"):
        if not any(_expected_row(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True) if "label" in v):
            raise CheckError(3, f"State apportionment-ratio replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State apportionment-ratio incomplete replay: {checked}")
    print(f"  State apportionment-ratio replay: {len(rows)} cases including rational operators")
