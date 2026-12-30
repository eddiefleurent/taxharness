"""Z3 proofs and Bun replay for shared state bracket and scheduled tax math.

Anchored on `src/tax/states/brackets.ts`:
- `computeBracketTaxCents` across cents, wholeDollar, and perBracket modes
- `computeScheduledTaxCents` upper-band base clamping and global monotonicity
- `computeFlatTaxCents`, `applyMillionths`, and `scaledBrackets`
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Int, Ints, IntVal, Not

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    concrete_values,
    expect_counterexample,
    prove,
    read,
    z3_apply,
    z3_round_half_up_nonneg,
    zmax,
    zmin,
)
from itemized_deductions_state import prove_state_itemized_deductions, replay_state_itemized_deductions
from state_anchor_definitions import STATE_BRACKETS_ANCHORS

MILLIONTHS = 1_000_000
BRACKET_MODES = ("cents", "wholeDollar", "perBracket")


def _round_millionths(num, mode: str, mutant: str | None = None):
    if mutant == "trunc_instead_of_half_up":
        if mode == "wholeDollar":
            return (num / (100 * MILLIONTHS)) * 100
        return num / MILLIONTHS
    if mode == "wholeDollar":
        return ((num + 50 * MILLIONTHS) / (100 * MILLIONTHS)) * 100
    return z3_round_half_up_nonneg(num, MILLIONTHS)


def _bracket_slices(income, e1, e2, r1, r2, r3, mutant: str | None = None):
    inc = income if mutant == "skip_negative_income_clamp" else zmax(IntVal(0), income)
    u1 = zmin(inc, e1)
    s1 = zmax(IntVal(0), u1) * r1 if mutant != "skip_negative_income_clamp" else u1 * r1
    u2 = zmin(inc, e2)
    s2 = If(inc > e1, (u2 - e1) * r2, IntVal(0))
    s3 = If(inc > e2, (inc - e2) * r3, IntVal(0))
    return inc, (s1, s2, s3)


def _compute_bracket_tax(income, e1, e2, r1, r2, r3, mode: str, mutant: str | None = None):
    inc, (s1, s2, s3) = _bracket_slices(income, e1, e2, r1, r2, r3, mutant=mutant)
    if mode == "perBracket":
        total = (
            _round_millionths(s1, "cents", mutant=mutant)
            + _round_millionths(s2, "cents", mutant=mutant)
            + _round_millionths(s3, "cents", mutant=mutant)
        )
        return If(inc == 0, IntVal(0), total)
    total_millionths = s1 + s2 + s3
    return If(inc == 0, IntVal(0), _round_millionths(total_millionths, mode, mutant=mutant))


def _round_millionths_rel(num, q, rem):
    return And(2 * MILLIONTHS * q + rem == 2 * num + MILLIONTHS, rem >= 0, rem < 2 * MILLIONTHS)


def _compute_flat_tax(income, rate, mode: str):
    inc = zmax(IntVal(0), income)
    return If(inc == 0, IntVal(0), _round_millionths(inc * rate, mode))


def _apply_millionths(cents, rate, mode: str):
    return z3_apply(cents, rate, MILLIONTHS, mode)


def _compute_scheduled_tax(taxable, e1, e2, b1, b2, b3, r1, r2, r3, mutant: str | None = None):
    t1 = b1 + _round_millionths(zmax(IntVal(0), taxable) * r1, "cents")
    t2 = b2 + _round_millionths(zmax(IntVal(0), taxable - e1) * r2, "cents")
    t3 = b3 + _round_millionths(zmax(IntVal(0), taxable - e2) * r3, "cents")
    if mutant == "skip_upper_band_clamp":
        return If(taxable <= e1, t1, If(taxable <= e2, t2, t3))
    c1 = zmin(t1, b2)
    c2 = zmin(t2, b3)
    return If(taxable <= e1, c1, If(taxable <= e2, c2, t3))


def prove_state_brackets() -> None:
    prove_state_itemized_deductions()
    try:
        check_snippets(
            STATE_BRACKETS_ANCHORS,
            {path: read(path) for path in STATE_BRACKETS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    inc, inc2, e1, e2, r1, r2, r3 = Ints("sb_inc sb_inc2 sb_e1 sb_e2 sb_r1 sb_r2 sb_r3")
    domain = [
        e1 > 0,
        e2 > e1,
        r1 >= 0,
        r1 <= MILLIONTHS,
        r2 >= 0,
        r2 <= MILLIONTHS,
        r3 >= 0,
        r3 <= MILLIONTHS,
    ]

    for mode in ROUNDING_MODES:
        tax = _compute_bracket_tax(inc, e1, e2, r1, r2, r3, mode)
        tax2 = _compute_bracket_tax(inc2, e1, e2, r1, r2, r3, mode)
        checks = [
            tax >= 0,
            Implies(inc <= 0, tax == 0),
            Implies(inc <= inc2, tax <= tax2),
        ]
        if mode == "cents":
            checks.append(Implies(inc >= 0, tax <= inc))
        else:
            checks.append(tax % 100 == 0)
        prove(f"state brackets {mode} non-negative, bounded, and monotone", [*domain, Not(And(*checks))])

    # perBracket mode: decompose into (a) algebraic slice bounds/monotonicity and
    # (b) purely linear rounding monotonicity, upper bound, and 3-slice drift <= 2 cents.
    inc_c, (s1, s2, s3) = _bracket_slices(inc, e1, e2, r1, r2, r3)
    inc2_c, (t1, t2, t3) = _bracket_slices(inc2, e1, e2, r1, r2, r3)
    w1, w2, w3 = (
        zmin(inc_c, e1),
        If(inc_c > e1, zmin(inc_c, e2) - e1, IntVal(0)),
        If(inc_c > e2, inc_c - e2, IntVal(0)),
    )
    prove(
        "state brackets slice non-negativity, width caps, and monotonicity",
        [
            *domain,
            Not(
                And(
                    s1 >= 0,
                    s2 >= 0,
                    s3 >= 0,
                    s1 <= w1 * MILLIONTHS,
                    s2 <= w2 * MILLIONTHS,
                    s3 <= w3 * MILLIONTHS,
                    w1 + w2 + w3 == inc_c,
                    Implies(inc <= 0, And(s1 == 0, s2 == 0, s3 == 0)),
                    Implies(inc <= inc2, And(s1 <= t1, s2 <= t2, s3 <= t3)),
                )
            ),
        ],
    )
    a, b, c, w = Ints("sb_a sb_b sb_c sb_w")
    q1, rem1, q2, rem2, q3, rem3, qa, rema = Ints("sb_q1 sb_rem1 sb_q2 sb_rem2 sb_q3 sb_rem3 sb_qa sb_rema")
    prove(
        "state brackets perBracket linear rounding monotonicity, cap, and 3-slice drift <= 2 cents",
        [
            a >= 0,
            b >= 0,
            c >= 0,
            w >= 0,
            _round_millionths_rel(a, q1, rem1),
            _round_millionths_rel(b, q2, rem2),
            _round_millionths_rel(c, q3, rem3),
            _round_millionths_rel(a + b + c, qa, rema),
            Not(
                And(
                    q1 >= 0,
                    Implies(a == 0, q1 == 0),
                    Implies(a <= w * MILLIONTHS, q1 <= w),
                    Implies(a <= b, q1 <= q2),
                    (q1 + q2 + q3) - qa <= 2,
                    qa - (q1 + q2 + q3) <= 2,
                )
            ),
        ],
    )

    # Half-up exact midpoint law: 500_000 millionths rounds to 1 cent.
    prove(
        "state brackets half-up rounds 0.5 cent upward",
        [
            e1 == 100_000,
            e2 == 200_000,
            r1 == 500_000,
            r2 == 500_000,
            r3 == 500_000,
            inc == 1,
            Not(_compute_bracket_tax(inc, e1, e2, r1, r2, r3, "cents") == 1),
        ],
    )

    # computeFlatTaxCents == applyMillionths for non-negative income, and odd symmetry of applyMillionths.
    signed_c = Int("sb_signed_c")
    for mode in ROUNDING_MODES:
        flat_t = _compute_flat_tax(inc, r1, mode)
        app_t = _apply_millionths(inc, r1, mode)
        prove(
            f"state brackets flat tax equals applyMillionths ({mode})",
            [
                r1 >= 0,
                r1 <= MILLIONTHS,
                Not(
                    And(
                        Implies(inc >= 0, flat_t == app_t),
                        Implies(inc <= 0, flat_t == 0),
                        _apply_millionths(signed_c, IntVal(0), mode) == 0,
                        _apply_millionths(-signed_c, r1, mode) == -_apply_millionths(signed_c, r1, mode),
                    )
                ),
            ],
        )

    # scaledBrackets: positive integer scaling preserves strict edge ordering and exact millionths homogeneity.
    k = Int("sb_scale_k")
    _, (s1, s2, s3) = _bracket_slices(inc, e1, e2, r1, r2, r3)
    _, (ks1, ks2, ks3) = _bracket_slices(k * inc, k * e1, k * e2, r1, r2, r3)
    prove(
        "state brackets scaledBrackets preserves order and homogeneity",
        [
            *domain,
            k > 0,
            inc >= 0,
            Not(And(k * e1 > 0, k * e2 > k * e1, ks1 + ks2 + ks3 == k * (s1 + s2 + s3))),
        ],
    )

    # computeScheduledTaxCents: upper-band base clamping guarantees global monotonicity whenever 0 <= b1 <= b2 <= b3.
    b1, b2, b3 = Ints("sb_b1 sb_b2 sb_b3")
    sched_domain = [*domain, b1 >= 0, b2 >= b1, b3 >= b2]
    st1 = _compute_scheduled_tax(inc, e1, e2, b1, b2, b3, r1, r2, r3)
    st2 = _compute_scheduled_tax(inc2, e1, e2, b1, b2, b3, r1, r2, r3)
    sched_law = And(
        st1 >= b1,
        Implies(inc <= e1, st1 <= b2),
        Implies(And(inc > e1, inc <= e2), st1 <= b3),
        Implies(inc <= inc2, st1 <= st2),
    )
    prove("state brackets computeScheduledTaxCents base clamping and global monotonicity", [*sched_domain, Not(sched_law)])

    # Mutants
    expect_counterexample(
        "state brackets skips negative income clamp",
        [*domain, inc < 0, r1 > 0, Not(_compute_bracket_tax(inc, e1, e2, r1, r2, r3, "cents", mutant="skip_negative_income_clamp") >= 0)],
    )
    expect_counterexample(
        "state brackets truncates instead of half-up",
        [
            e1 == 100_000,
            e2 == 200_000,
            r1 == 500_000,
            r2 == 500_000,
            r3 == 500_000,
            inc == 1,
            Not(_compute_bracket_tax(inc, e1, e2, r1, r2, r3, "cents", mutant="trunc_instead_of_half_up") == 1),
        ],
    )
    expect_counterexample(
        "state brackets computeScheduledTaxCents skips upper-band clamp",
        [
            *sched_domain,
            inc <= e1,
            inc2 == e1 + 1,
            Not(
                _compute_scheduled_tax(inc, e1, e2, b1, b2, b3, r1, r2, r3, mutant="skip_upper_band_clamp")
                <= _compute_scheduled_tax(inc2, e1, e2, b1, b2, b3, r1, r2, r3, mutant="skip_upper_band_clamp")
            ),
        ],
    )


def _expected_row(vec: dict, mutant: str | None = None) -> dict[str, int]:
    mode = vec["mode"]
    e1, e2 = IntVal(vec["e1"]), IntVal(vec["e2"])
    r1, r2, r3 = IntVal(vec["r1"]), IntVal(vec["r2"]), IntVal(vec["r3"])
    inc = IntVal(vec["income"])
    b1, b2, b3 = IntVal(vec["b1"]), IntVal(vec["b2"]), IntVal(vec["b3"])
    fields = {
        "bracketTaxCents": _compute_bracket_tax(inc, e1, e2, r1, r2, r3, mode, mutant=mutant),
        "scheduledTaxCents": _compute_scheduled_tax(inc, e1, e2, b1, b2, b3, r1, r2, r3, mutant=mutant),
        "unbounded": IntVal(1),
        "scaledEdge1": IntVal((vec["e1"] * vec["scaleNum"]) // vec["scaleDen"]),
        "scaledEdge2": IntVal((vec["e2"] * vec["scaleNum"]) // vec["scaleDen"]),
    }
    if mode in ROUNDING_MODES:
        fields["flatTaxCents"] = _compute_flat_tax(inc, r1, mode)
        fields["appliedMillionths"] = _apply_millionths(inc, r1, mode)
    return concrete_values(fields)


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_brackets.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State brackets Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State brackets Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    scenarios = (
        dict(label="negative_income", income=-50_000, e1=1_000_000, e2=5_000_000, r1=30_000, r2=50_000, r3=80_000, b1=0, b2=30_000, b3=230_000, scaleNum=2, scaleDen=1),
        dict(label="zero_income", income=0, e1=1_000_000, e2=5_000_000, r1=30_000, r2=50_000, r3=80_000, b1=0, b2=30_000, b3=230_000, scaleNum=1, scaleDen=2),
        dict(label="half_cent_tie", income=1, e1=100_000, e2=200_000, r1=500_000, r2=600_000, r3=700_000, b1=0, b2=50_000, b3=110_000, scaleNum=3, scaleDen=2),
        dict(label="mid_band_clamped", income=1_000_000, e1=1_000_000, e2=5_000_000, r1=30_000, r2=50_000, r3=80_000, b1=0, b2=29_950, b3=229_950, scaleNum=2, scaleDen=1),
        dict(label="top_band_odd", income=7_654_321, e1=1_000_000, e2=5_000_000, r1=31_250, r2=53_750, r3=89_900, b1=0, b2=31_250, b3=246_250, scaleNum=1, scaleDen=2),
        dict(label="exact_e2_edge", income=5_000_000, e1=1_000_000, e2=5_000_000, r1=40_000, r2=65_000, r3=95_000, b1=0, b2=40_000, b3=299_900, scaleNum=5, scaleDen=2),
    )
    vectors = [dict(mode=mode, **sc) for mode in BRACKET_MODES for sc in scenarios]
    return vectors


def replay_state_brackets() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=_expected_row(v)) for v in vectors]

    for mutant in ("skip_negative_income_clamp", "trunc_instead_of_half_up", "skip_upper_band_clamp"):
        if not any(_expected_row(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State brackets replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != dict(rows=[row["expected"] for row in rows], saltCapActual=2_500_000, charity=[], itemized=[]):
        raise CheckError(3, f"State brackets incomplete replay: {checked}")
    print(f"  State brackets replay: {len(rows)} cases across {len(BRACKET_MODES)} rounding modes (plus federalSaltCapCents territory MAGI check)")
    replay_state_itemized_deductions()
