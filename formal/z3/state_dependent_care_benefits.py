"""Z3 proofs and Bun replay for shared state excluded dependent care benefits.

Anchored on `src/tax/states/dependent-care-benefits.ts`:
- `excludedDependentCareBenefitsCents` across cents and wholeDollar modes
- Federal Form 2441 override path (`Math.max(0, math.line(override))`)
- Fallback path: IRC § 129(a)(2)(A) exclusion limit ($5,000/$2,500 pre-2026; $7,500/$3,750 in 2026+),
  per-W-2 Box 10 minus Box-1-included deduplication, and `min(rawBenefits, expenses, exclLimit, earnedLimit)`
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    concrete_values,
    expect_counterexample,
    prove,
    read,
    z3_line,
    zmax,
    zmin,
)
from state_anchor_definitions import STATE_DEPENDENT_CARE_BENEFITS_ANCHORS


def _excl_limit(year: int, status: str, mfs_exception: bool = False, mutant: str | None = None) -> int:
    if mutant == "wrong_mfs_limit":
        is_mfs = False
    elif mutant == "ignore_mfs_exception":
        is_mfs = status == "mfs"
    else:
        is_mfs = status == "mfs" and not mfs_exception
    is_2026_plus = False if mutant == "wrong_2026_limit" else (year >= 2026)
    if is_2026_plus:
        return 375_000 if is_mfs else 750_000
    return 250_000 if is_mfs else 500_000


def _excluded_benefits_model(
    has_fed_override,
    fed_override,
    emp_benefits,
    w1_box10,
    w1_box1_incl,
    w2_box10,
    w2_box1_incl,
    expenses,
    earned_limit,
    year: int,
    status: str,
    mode: str,
    mfs_exception: bool = False,
    mutant: str | None = None,
):
    override_line = z3_line(fed_override, mode)
    override_val = override_line if mutant == "skip_override_clamp" else zmax(IntVal(0), override_line)

    if mutant == "skip_box1_dedup":
        w1_net = zmax(IntVal(0), w1_box10)
        w2_net = zmax(IntVal(0), w2_box10)
        w2_sum = w1_net + w2_net
    elif mutant == "net_w2s_before_clamp":
        w2_sum = zmax(IntVal(0), (w1_box10 - w1_box1_incl) + (w2_box10 - w2_box1_incl))
    else:
        w1_net = zmax(IntVal(0), w1_box10 - w1_box1_incl)
        w2_net = zmax(IntVal(0), w2_box10 - w2_box1_incl)
        w2_sum = w1_net + w2_net

    raw_benefits = z3_line(emp_benefits, mode) + z3_line(w2_sum, mode)
    excl_limit = IntVal(_excl_limit(year, status, mfs_exception=mfs_exception, mutant=mutant))

    cap = zmin(raw_benefits, excl_limit)
    if mutant != "ignore_expenses_limit":
        cap = zmin(cap, expenses)
    if mutant != "ignore_earned_limit":
        cap = zmin(cap, earned_limit)
    fallback_val = If(raw_benefits <= 0, IntVal(0), cap)
    return If(has_fed_override == 1, override_val, fallback_val)


def prove_state_dependent_care_benefits() -> None:
    try:
        check_snippets(
            STATE_DEPENDENT_CARE_BENEFITS_ANCHORS,
            {path: read(path) for path in STATE_DEPENDENT_CARE_BENEFITS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    (
        fed_ov,
        fed_ov2,
        emp,
        emp2,
        w1_b10,
        w1_b10_2,
        w1_b1,
        w1_b1_2,
        w2_b10,
        w2_b1,
        exp,
        exp2,
        earned,
        earned2,
    ) = Ints(
        "dc_fed_ov dc_fed_ov2 dc_emp dc_emp2 dc_w1_b10 dc_w1_b10_2 "
        "dc_w1_b1 dc_w1_b1_2 dc_w2_b10 dc_w2_b1 dc_exp dc_exp2 dc_earned dc_earned2"
    )

    nonneg = [
        emp >= 0,
        emp2 >= 0,
        w1_b10 >= 0,
        w1_b10_2 >= 0,
        w1_b1 >= 0,
        w1_b1_2 >= 0,
        w2_b10 >= 0,
        w2_b1 >= 0,
        exp >= 0,
        exp2 >= 0,
        earned >= 0,
        earned2 >= 0,
    ]

    for mode in ROUNDING_MODES:
        ov1 = _excluded_benefits_model(IntVal(1), fed_ov, emp, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned, 2025, "single", mode)
        ov2 = _excluded_benefits_model(IntVal(1), fed_ov2, emp, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned, 2025, "single", mode)
        ov_checks = [
            ov1 >= 0,
            Implies(fed_ov <= 0, ov1 == 0),
            Implies(fed_ov >= 0, ov1 == z3_line(fed_ov, mode)),
            Implies(fed_ov <= fed_ov2, ov1 <= ov2),
        ]
        if mode == "wholeDollar":
            ov_checks.append(ov1 % 100 == 0)
        prove(f"state dependent care override path ({mode})", [Not(And(*ov_checks))])

        for year in (2025, 2026):
            for status, mfs_ex in (("single", False), ("mfj", False), ("hoh", False), ("mfs", False), ("mfs", True)):
                lim = IntVal(_excl_limit(year, status, mfs_exception=mfs_ex))
                res = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned, year, status, mode, mfs_exception=mfs_ex
                )
                raw = z3_line(emp, mode) + z3_line(zmax(IntVal(0), w1_b10 - w1_b1) + zmax(IntVal(0), w2_b10 - w2_b1), mode)
                res_emp2 = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp2, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned, year, status, mode, mfs_exception=mfs_ex
                )
                res_b10_2 = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10_2, w1_b1, w2_b10, w2_b1, exp, earned, year, status, mode, mfs_exception=mfs_ex
                )
                res_b1_2 = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10, w1_b1_2, w2_b10, w2_b1, exp, earned, year, status, mode, mfs_exception=mfs_ex
                )
                res_exp2 = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10, w1_b1, w2_b10, w2_b1, exp2, earned, year, status, mode, mfs_exception=mfs_ex
                )
                res_earned2 = _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned2, year, status, mode, mfs_exception=mfs_ex
                )
                checks = [
                    res >= 0,
                    res <= raw,
                    res <= exp,
                    res <= earned,
                    res <= lim,
                    Implies(raw == 0, res == 0),
                    Implies(And(raw > 0, raw <= exp, raw <= earned, raw <= lim), res == raw),
                    Implies(And(raw >= lim, exp >= lim, earned >= lim), res == lim),
                    Implies(emp <= emp2, res <= res_emp2),
                    Implies(w1_b10 <= w1_b10_2, res <= res_b10_2),
                    Implies(w1_b1 <= w1_b1_2, res_b1_2 <= res),
                    Implies(exp <= exp2, res <= res_exp2),
                    Implies(earned <= earned2, res <= res_earned2),
                ]
                tag = f"{status}-ex" if mfs_ex else status
                prove(
                    f"state dependent care fallback bounds, exactness, and monotonicity ({year} {tag} {mode})",
                    [*nonneg, Not(And(*checks))],
                )

        # Per-W-2 non-negative clamp: excess Box-1 inclusion on W-2 #1 cannot offset Box 10 on W-2 #2.
        res_iso = _excluded_benefits_model(
            IntVal(0), IntVal(0), IntVal(0), IntVal(100_000), IntVal(250_000), IntVal(200_000), IntVal(0),
            IntVal(500_000), IntVal(500_000), 2025, "single", mode,
        )
        prove(f"state dependent care per-W-2 Box 10 clamp isolation ({mode})", [Not(res_iso == 200_000)])

    # Theorem-falsifying mutants
    expect_counterexample(
        "state dependent care skips negative override clamp",
        [
            fed_ov < 0,
            Not(
                _excluded_benefits_model(
                    IntVal(1), fed_ov, IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
                    IntVal(0), IntVal(0), 2025, "single", "cents", mutant="skip_override_clamp",
                )
                >= 0
            ),
        ],
    )
    expect_counterexample(
        "state dependent care skips Box 10 included-in-Box-1 deduplication",
        [
            *nonneg,
            w1_b10 == 300_000,
            w1_b1 == 100_000,
            emp == 0,
            w2_b10 == 0,
            w2_b1 == 0,
            exp == 500_000,
            earned == 500_000,
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, w1_b10, w1_b1, w2_b10, w2_b1, exp, earned,
                    2025, "single", "cents", mutant="skip_box1_dedup",
                )
                == 200_000
            ),
        ],
    )
    expect_counterexample(
        "state dependent care nets W-2s before non-negative clamp",
        [
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), IntVal(0), IntVal(100_000), IntVal(250_000), IntVal(200_000), IntVal(0),
                    IntVal(500_000), IntVal(500_000), 2025, "single", "cents", mutant="net_w2s_before_clamp",
                )
                == 200_000
            ),
        ],
    )
    expect_counterexample(
        "state dependent care uses pre-2026 $5,000 limit in 2026",
        [
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), IntVal(750_000), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
                    IntVal(750_000), IntVal(900_000), 2026, "single", "cents", mutant="wrong_2026_limit",
                )
                == 750_000
            ),
        ],
    )
    expect_counterexample(
        "state dependent care uses non-MFS limit for MFS",
        [
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), IntVal(500_000), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
                    IntVal(500_000), IntVal(500_000), 2025, "mfs", "cents", mutant="wrong_mfs_limit",
                )
                <= 250_000
            ),
        ],
    )
    expect_counterexample(
        "state dependent care ignores MFS living-apart exception",
        [
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), IntVal(500_000), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
                    IntVal(500_000), IntVal(500_000), 2025, "mfs", "cents", mfs_exception=True, mutant="ignore_mfs_exception",
                )
                == 500_000
            ),
        ],
    )
    expect_counterexample(
        "state dependent care ignores earnedLimitCents",
        [
            *nonneg,
            emp == 400_000,
            exp == 400_000,
            earned == 150_000,
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, IntVal(0), IntVal(0), IntVal(0), IntVal(0), exp, earned,
                    2025, "single", "cents", mutant="ignore_earned_limit",
                )
                <= earned
            ),
        ],
    )
    expect_counterexample(
        "state dependent care ignores expensesCents",
        [
            *nonneg,
            emp == 400_000,
            exp == 120_000,
            earned == 400_000,
            Not(
                _excluded_benefits_model(
                    IntVal(0), IntVal(0), emp, IntVal(0), IntVal(0), IntVal(0), IntVal(0), exp, earned,
                    2025, "single", "cents", mutant="ignore_expenses_limit",
                )
                <= exp
            ),
        ],
    )


def expected(vec: dict, mutant: str | None = None) -> dict[str, int]:
    expr = _excluded_benefits_model(
        IntVal(1 if vec["fedOverride"] is not None else 0),
        IntVal(vec["fedOverride"] or 0),
        IntVal(vec["empBenefits"]),
        IntVal(vec["w1Box10"]),
        IntVal(vec["w1Box1Incl"]),
        IntVal(vec["w2Box10"]),
        IntVal(vec["w2Box1Incl"]),
        IntVal(vec["expenses"]),
        IntVal(vec["earnedLimit"]),
        vec["year"],
        vec["status"],
        vec["mode"],
        mfs_exception=vec.get("mfsException", False),
        mutant=mutant,
    )
    return concrete_values({"excludedCents": expr})


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_dependent_care_benefits.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State dependent care benefits Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State dependent care benefits Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    scenarios = (
        dict(label="override_positive", year=2025, status="single", fedOverride=325_050, empBenefits=500_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=100_000, earnedLimit=100_000),
        dict(label="override_negative", year=2025, status="single", fedOverride=-15_000, empBenefits=400_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=400_000, earnedLimit=400_000),
        dict(label="override_zero", year=2025, status="mfj", fedOverride=0, empBenefits=400_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=400_000, earnedLimit=400_000),
        dict(label="zero_raw_benefits", year=2025, status="single", fedOverride=None, empBenefits=0, w1Box10=100_000, w1Box1Incl=100_000, w2Box10=0, w2Box1Incl=0, expenses=300_000, earnedLimit=300_000),
        dict(label="w2_dedup_and_isolation", year=2025, status="single", fedOverride=None, empBenefits=50_050, w1Box10=100_000, w1Box1Incl=250_000, w2Box10=200_040, w2Box1Incl=50_000, expenses=500_000, earnedLimit=500_000),
        dict(label="cap_2025_single", year=2025, status="single", fedOverride=None, empBenefits=600_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=600_000, earnedLimit=700_000),
        dict(label="cap_2025_mfs", year=2025, status="mfs", fedOverride=None, empBenefits=600_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=600_000, earnedLimit=700_000),
        dict(label="cap_2025_mfs_exception", year=2025, status="mfs", mfsException=True, fedOverride=None, empBenefits=600_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=600_000, earnedLimit=700_000),
        dict(label="cap_2026_single", year=2026, status="single", fedOverride=None, empBenefits=800_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=800_000, earnedLimit=900_000),
        dict(label="cap_2026_mfs", year=2026, status="mfs", fedOverride=None, empBenefits=800_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=800_000, earnedLimit=900_000),
        dict(label="cap_2026_mfs_exception", year=2026, status="mfs", mfsException=True, fedOverride=None, empBenefits=800_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=800_000, earnedLimit=900_000),
        dict(label="expenses_binding", year=2025, status="mfj", fedOverride=None, empBenefits=400_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=175_000, earnedLimit=400_000),
        dict(label="earned_limit_binding", year=2025, status="hoh", fedOverride=None, empBenefits=400_000, w1Box10=0, w1Box1Incl=0, w2Box10=0, w2Box1Incl=0, expenses=400_000, earnedLimit=125_000),
    )
    vectors = [dict(mode=mode, **sc) for mode in ROUNDING_MODES for sc in scenarios]
    vectors.extend(dict(scenarios[3], mode=mode, sparse=True, w1Box10=1, w1Box1Incl=0) for mode in ROUNDING_MODES)
    vectors.append(dict(scenarios[3], mode="cents", earnedLimit=-1))
    return vectors


def replay_state_dependent_care_benefits() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=expected(v)) for v in vectors]

    for mutant in (
        "skip_override_clamp",
        "skip_box1_dedup",
        "net_w2s_before_clamp",
        "wrong_2026_limit",
        "wrong_mfs_limit",
        "ignore_mfs_exception",
        "ignore_earned_limit",
        "ignore_expenses_limit",
    ):
        if not any(expected(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State dependent care benefits replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State dependent care benefits incomplete replay: {checked} != {len(rows)}")
    print(f"  State dependent care benefits replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
