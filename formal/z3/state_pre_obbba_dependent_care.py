"""Z3 proofs and Bun replay for shared state pre-OBBBA IRC § 129 dependent care add-back and credit cap.

Anchored on `src/tax/states/pre-obbba-dependent-care.ts`:
- `preObbbaDependentCareExclusionLimitCents` ($5,000 / $2,500 MFS in 2026+, unbounded pre-2026)
- `preObbbaDependentCareAdditionCents` across cents and wholeDollar modes
- `preObbbaForm2441EligibleExpensesCents` including qualifying-person resolution, MFS disallowance,
  and pre-OBBBA exclusion cap reduction of the Form 2441 dollar limit and expenses
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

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
from state_anchor_definitions_graduated import STATE_PRE_OBBBA_DEPENDENT_CARE_ANCHORS


def _limit_cents(year: int, status: str, mfs_exception: bool = False, mutant: str | None = None) -> int | None:
    if year < 2026 and mutant != "cap_pre_2026":
        return None
    if mutant == "wrong_mfs_limit":
        is_mfs = False
    elif mutant == "ignore_mfs_exception":
        is_mfs = status == "mfs"
    else:
        is_mfs = status == "mfs" and not mfs_exception
    if mutant == "use_obbba_limit":
        return 375_000 if is_mfs else 750_000
    return 250_000 if is_mfs else 500_000


def _addition_model(
    fed_excluded,
    year: int,
    status: str,
    mode: str,
    mfs_exception: bool = False,
    mutant: str | None = None,
):
    excl = zmax(IntVal(0), z3_line(fed_excluded, mode))
    limit = _limit_cents(year, status, mfs_exception=mfs_exception, mutant=mutant)
    if limit is None:
        return IntVal(0)
    if mutant == "sub_limit_without_min":
        return excl - IntVal(limit)
    return excl - zmin(excl, IntVal(limit))


def _dep_qualifies(disabled: bool, eic_disabled: bool, age: int | None, birth_year: int | None, year: int):
    resolved_age = age if age is not None else (year - birth_year if birth_year is not None else None)
    return disabled or eic_disabled or (resolved_age is not None and resolved_age < 13)


def _eligible_expenses_model(
    fed_excluded,
    fed_eligible,
    dep_expenses,
    earned_limit,
    has_earned_limit: bool,
    qualifying_persons,
    year: int,
    status: str,
    mode: str,
    mfs_exception: bool = False,
    mutant: str | None = None,
):
    passthrough = zmax(IntVal(0), fed_eligible)
    limit = _limit_cents(year, status, mfs_exception=mfs_exception, mutant=mutant)
    if limit is None:
        return passthrough
    addition = _addition_model(fed_excluded, year, status, mode, mfs_exception=mfs_exception, mutant=mutant)
    is_mfs = status == "mfs" and not mfs_exception
    if is_mfs and mutant != "allow_mfs_credit":
        return If(addition <= 0, passthrough, IntVal(0))

    dollar_limit = If(qualifying_persons >= 2, IntVal(600_000), If(qualifying_persons == 1, IntVal(300_000), IntVal(0)))
    qual_exp = z3_line(dep_expenses, mode)
    excl_clamped = zmax(IntVal(0), z3_line(fed_excluded, mode))
    excluded = zmax(excl_clamped, IntVal(limit)) if mutant == "max_instead_of_min_excluded" else zmin(excl_clamped, IntVal(limit))
    reduced_limit = zmax(IntVal(0), dollar_limit - excluded)
    cap = zmin(qual_exp - excluded, reduced_limit)
    if has_earned_limit and mutant != "ignore_earned_limit":
        cap = zmin(cap, earned_limit)
    body = If(Or(dollar_limit <= 0, qual_exp <= 0), IntVal(0), zmax(IntVal(0), cap))
    return If(addition <= 0, passthrough, body)


def prove_state_pre_obbba_dependent_care() -> None:
    try:
        check_snippets(
            STATE_PRE_OBBBA_DEPENDENT_CARE_ANCHORS,
            {path: read(path) for path in STATE_PRE_OBBBA_DEPENDENT_CARE_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    fed_ex, fed_ex2, fed_el, exp, exp2, earned, earned2, qp, qp2 = Ints(
        "pob_fed_ex pob_fed_ex2 pob_fed_el pob_exp pob_exp2 pob_earned pob_earned2 pob_qp pob_qp2"
    )
    nonneg = [exp >= 0, exp2 >= 0, earned >= 0, earned2 >= 0, qp >= 0, qp2 >= 0]

    for mode in ROUNDING_MODES:
        for status, mfs_ex in (("single", False), ("mfj", False), ("hoh", False), ("mfs", False), ("mfs", True)):
            tag = f"{status}-ex" if mfs_ex else status
            add_2025 = _addition_model(fed_ex, 2025, status, mode, mfs_exception=mfs_ex)
            el_2025 = _eligible_expenses_model(fed_ex, fed_el, exp, earned, True, qp, 2025, status, mode, mfs_exception=mfs_ex)
            prove(
                f"state pre-OBBBA dependent care 2025 passthrough ({tag} {mode})",
                [*nonneg, Not(And(add_2025 == 0, el_2025 == zmax(IntVal(0), fed_el)))],
            )

            lim = IntVal(_limit_cents(2026, status, mfs_exception=mfs_ex))
            add1 = _addition_model(fed_ex, 2026, status, mode, mfs_exception=mfs_ex)
            add2 = _addition_model(fed_ex2, 2026, status, mode, mfs_exception=mfs_ex)
            ex_line = zmax(IntVal(0), z3_line(fed_ex, mode))
            add_checks = [
                add1 >= 0,
                add1 <= ex_line,
                Implies(ex_line <= lim, add1 == 0),
                Implies(ex_line >= lim, add1 == ex_line - lim),
                Implies(fed_ex <= fed_ex2, add1 <= add2),
            ]
            if mode == "wholeDollar":
                add_checks.append(add1 % 100 == 0)
            prove(f"state pre-OBBBA dependent care 2026 addition ({tag} {mode})", [Not(And(*add_checks))])

            el1 = _eligible_expenses_model(fed_ex, fed_el, exp, earned, True, qp, 2026, status, mode, mfs_exception=mfs_ex)
            el_exp2 = _eligible_expenses_model(fed_ex, fed_el, exp2, earned, True, qp, 2026, status, mode, mfs_exception=mfs_ex)
            el_earned2 = _eligible_expenses_model(fed_ex, fed_el, exp, earned2, True, qp, 2026, status, mode, mfs_exception=mfs_ex)
            el_qp2 = _eligible_expenses_model(fed_ex, fed_el, exp, earned, True, qp2, 2026, status, mode, mfs_exception=mfs_ex)
            el_checks = [
                el1 >= 0,
                Implies(add1 == 0, el1 == zmax(IntVal(0), fed_el)),
            ]
            if status == "mfs" and not mfs_ex:
                el_checks.append(Implies(add1 > 0, el1 == 0))
            else:
                el_checks.extend([
                    Implies(add1 > 0, el1 <= earned),
                    Implies(And(add1 > 0, qp <= 1), el1 == 0),
                    Implies(And(add1 > 0, qp >= 2), el1 <= 100_000),
                    Implies(add1 > 0, el1 <= zmax(IntVal(0), z3_line(exp, mode) - lim)),
                    Implies(And(add1 > 0, exp <= exp2), el1 <= el_exp2),
                    Implies(And(add1 > 0, earned <= earned2), el1 <= el_earned2),
                    Implies(And(add1 > 0, qp <= qp2), el1 <= el_qp2),
                ])
            prove(f"state pre-OBBBA dependent care 2026 eligible expenses ({tag} {mode})", [*nonneg, Not(And(*el_checks))])

    expect_counterexample(
        "state pre-OBBBA dependent care caps pre-2026",
        [Not(_addition_model(IntVal(600_000), 2025, "single", "cents", mutant="cap_pre_2026") == 0)],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care uses OBBBA $7,500 limit",
        [Not(_addition_model(IntVal(750_000), 2026, "single", "cents", mutant="use_obbba_limit") == 250_000)],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care uses non-MFS limit for MFS",
        [Not(_addition_model(IntVal(375_000), 2026, "mfs", "cents", mutant="wrong_mfs_limit") == 125_000)],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care ignores MFS exception",
        [Not(_addition_model(IntVal(500_000), 2026, "mfs", "cents", mfs_exception=True, mutant="ignore_mfs_exception") == 0)],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care subtracts limit without min clamp",
        [fed_ex >= 0, fed_ex < 500_000, Not(_addition_model(fed_ex, 2026, "single", "cents", mutant="sub_limit_without_min") >= 0)],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care allows MFS credit without exception",
        [
            Not(
                _eligible_expenses_model(
                    IntVal(375_000), IntVal(0), IntVal(800_000), IntVal(900_000), True, IntVal(2),
                    2026, "mfs", "cents", mutant="allow_mfs_credit",
                )
                == 0
            )
        ],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care uses max instead of min for excluded benefits",
        [
            Not(
                _eligible_expenses_model(
                    IntVal(600_000), IntVal(0), IntVal(800_000), IntVal(900_000), True, IntVal(2),
                    2026, "single", "cents", mutant="max_instead_of_min_excluded",
                )
                == 100_000
            )
        ],
    )
    expect_counterexample(
        "state pre-OBBBA dependent care ignores earned income limit",
        [
            Not(
                _eligible_expenses_model(
                    IntVal(600_000), IntVal(0), IntVal(800_000), IntVal(60_000), True, IntVal(2),
                    2026, "single", "cents", mutant="ignore_earned_limit",
                )
                <= 60_000
            )
        ],
    )


def _vector_qualifying_persons(vec: dict) -> int:
    if vec.get("explicitQp") is not None:
        return vec["explicitQp"]
    count = 0
    for dep in vec.get("dependents") or ():
        if _dep_qualifies(
            dep.get("isDisabled", False),
            dep.get("eicDisabled", False),
            dep.get("age"),
            dep.get("birthYear"),
            vec["year"],
        ):
            count += 1
    if vec["status"] == "mfj" and not vec.get("qss", False) and vec.get("spouseIncapable", False):
        count += 1
    return count


def expected(vec: dict, mutant: str | None = None) -> dict[str, int | None]:
    limit = _limit_cents(vec["year"], vec["status"], mfs_exception=vec.get("mfsException", False), mutant=mutant)
    fed_ex = IntVal(vec["fedExcluded"] or 0)
    fed_el = IntVal(vec["fedEligible"] or 0)
    dep_exp = IntVal(vec["depExpenses"])
    has_earned = vec["earnedLimit"] is not None
    earned = IntVal(vec["earnedLimit"] or 0)
    qp = IntVal(_vector_qualifying_persons(vec))
    add_expr = _addition_model(fed_ex, vec["year"], vec["status"], vec["mode"], mfs_exception=vec.get("mfsException", False), mutant=mutant)
    el_expr = _eligible_expenses_model(
        fed_ex, fed_el, dep_exp, earned, has_earned, qp,
        vec["year"], vec["status"], vec["mode"], mfs_exception=vec.get("mfsException", False), mutant=mutant,
    )
    vals = concrete_values({"additionCents": add_expr, "eligibleExpensesCents": el_expr})
    return {"limitCents": limit, **vals}


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_pre_obbba_dependent_care.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State pre-OBBBA dependent care Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State pre-OBBBA dependent care Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    base = dict(
        year=2026,
        status="single",
        mfsException=False,
        qss=False,
        spouseIncapable=False,
        fedExcluded=600_000,
        fedEligible=250_000,
        depExpenses=800_000,
        earnedLimit=900_000,
        explicitQp=2,
        dependents=None,
    )
    def dep(age=None, *, disabled=False, eic_disabled=False, birth_year=None):
        return dict(age=age, isDisabled=disabled, eicDisabled=eic_disabled, birthYear=birth_year)

    scenarios = (
        dict(base, label="pre_2026_passthrough", year=2025, fedExcluded=600_000, fedEligible=250_000),
        dict(base, label="2026_at_limit_passthrough", fedExcluded=500_000, fedEligible=250_000),
        dict(base, label="2026_one_cent_over_limit", fedExcluded=500_001, fedEligible=250_000),
        dict(base, label="2026_below_limit_neg_eligible", fedExcluded=400_000, fedEligible=-50_000),
        dict(base, label="2026_omitted_fed_fields", fedExcluded=None, fedEligible=None),
        dict(base, label="2026_negative_fed_excluded", fedExcluded=-10_000, fedEligible=120_000),
        dict(base, label="2026_fractional_cents_addition", fedExcluded=625_050, depExpenses=540_050),
        dict(base, label="2026_reduced_limit_binding", fedExcluded=750_000, depExpenses=800_000, earnedLimit=900_000),
        dict(base, label="2026_expenses_binding", fedExcluded=600_000, depExpenses=540_000, earnedLimit=900_000),
        dict(base, label="2026_expenses_below_excluded", fedExcluded=600_000, depExpenses=400_000, earnedLimit=900_000),
        dict(base, label="2026_zero_expenses", fedExcluded=600_000, depExpenses=0, earnedLimit=900_000),
        dict(base, label="2026_earned_limit_binding", fedExcluded=600_000, depExpenses=800_000, earnedLimit=60_000),
        dict(base, label="2026_earned_limit_omitted", fedExcluded=600_000, depExpenses=800_000, earnedLimit=None),
        dict(base, label="2026_mfs_no_exception", status="mfs", mfsException=False, fedExcluded=375_000),
        dict(base, label="2026_mfs_with_exception", status="mfs", mfsException=True, fedExcluded=750_000),
        dict(base, label="2026_mfs_with_exception_at_limit", status="mfs", mfsException=True, fedExcluded=500_000, fedEligible=175_000),
        dict(base, label="2026_qp_zero", explicitQp=0),
        dict(base, label="2026_qp_one", explicitQp=1),
        dict(base, label="2026_qp_three", explicitQp=3),
        dict(base, label="2026_inferred_no_deps", explicitQp=None, dependents=None),
        dict(base, label="2026_inferred_age_12_and_disabled", explicitQp=None, dependents=[dep(12), dep(20, disabled=True)]),
        dict(base, label="2026_inferred_age_13_and_eic_disabled", explicitQp=None, dependents=[dep(13), dep(22, eic_disabled=True)]),
        dict(base, label="2026_inferred_child_and_eic_disabled", explicitQp=None, dependents=[dep(10), dep(22, eic_disabled=True)]),
        dict(base, label="2026_inferred_mfj_spouse_incapable_only", status="mfj", spouseIncapable=True, explicitQp=None, dependents=[]),
        dict(base, label="2026_inferred_birth_year_12_and_13", explicitQp=None, dependents=[dep(birth_year=2014), dep(birth_year=2013), dep()]),
        dict(base, label="2026_inferred_birth_year_two_under_13", explicitQp=None, dependents=[dep(birth_year=2014), dep(birth_year=2015)]),
        dict(base, label="2026_inferred_mfj_spouse_incapable", status="mfj", spouseIncapable=True, explicitQp=None, dependents=[dep(10)]),
        dict(base, label="2026_inferred_mfj_qss_spouse_incapable", status="mfj", qss=True, spouseIncapable=True, explicitQp=None, dependents=[dep(10)]),
        dict(base, label="2026_inferred_single_spouse_incapable", status="single", spouseIncapable=True, explicitQp=None, dependents=[dep(10)]),
        dict(base, label="2026_inferred_mfj_spouse_capable", status="mfj", spouseIncapable=False, explicitQp=None, dependents=[dep(10)]),
    )
    return [dict(mode=mode, **sc) for mode in ROUNDING_MODES for sc in scenarios]


def replay_state_pre_obbba_dependent_care() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=expected(v)) for v in vectors]

    for mutant in (
        "cap_pre_2026",
        "use_obbba_limit",
        "wrong_mfs_limit",
        "ignore_mfs_exception",
        "sub_limit_without_min",
        "allow_mfs_credit",
        "max_instead_of_min_excluded",
        "ignore_earned_limit",
    ):
        if not any(expected(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State pre-OBBBA dependent care replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State pre-OBBBA dependent care incomplete replay: {checked} != {len(rows)}")
    print(f"  State pre-OBBBA dependent care replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
