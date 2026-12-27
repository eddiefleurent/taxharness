"""Z3 proofs and concrete evaluator for Form 2441 Child and Dependent Care Expenses."""

from __future__ import annotations

from z3 import Bool as Bool, Implies as Implies, Int as Int, Ints as Ints
from common import ROUNDING_MODES as ROUNDING_MODES

from z3 import And, BoolVal, If, IntVal, Not

from common import _line_nonneg, _max0, _min2, _round_nonneg, concrete_values

FORM_2441_ONE_LIMIT = 300_000
FORM_2441_TWO_LIMIT = 600_000
FORM_2441_DEEMED_ONE = 25_000
FORM_2441_DEEMED_TWO = 50_000
FORM_2441_STAGES_LEGACY = ((1_500_000, 200_000, 20),)
FORM_2441_STAGES_2026_STD = ((1_500_000, 200_000, 35), (7_500_000, 200_000, 20))
FORM_2441_STAGES_2026_MFJ = ((1_500_000, 200_000, 35), (15_000_000, 400_000, 20))


def form_2441_cfg(year: int, status: str) -> dict:
    if year == 2026:
        stages = FORM_2441_STAGES_2026_MFJ if status == "mfj" else FORM_2441_STAGES_2026_STD
        single_excl = 750_000
        excl = 375_000 if status == "mfs" else single_excl
        max_rate = 50
    else:
        stages = FORM_2441_STAGES_LEGACY
        single_excl = 500_000
        excl = 250_000 if status == "mfs" else single_excl
        max_rate = 35
    return {
        "oneLimit": FORM_2441_ONE_LIMIT,
        "twoLimit": FORM_2441_TWO_LIMIT,
        "exclLimit": excl,
        "singleExclLimit": single_excl,
        "deemedOne": FORM_2441_DEEMED_ONE,
        "deemedTwo": FORM_2441_DEEMED_TWO,
        "maxRate": max_rate,
        "mfsNeedsEx": status == "mfs",
        "stages": stages,
    }

def _form_2441_rate_z3(agi, max_rate: int, stages: tuple[tuple[int, int, int], ...]):
    rate = IntVal(max_rate)
    for at, step, floor in stages:
        steps = (agi - at + step - 1) / step
        max_drop = rate - floor
        drop = If(steps > max_drop, max_drop, steps)
        rate = If(And(agi > at, rate > floor), rate - drop, rate)
    return rate


def form_2441_model(
    expenses,
    explicit_benefits,
    box10_benefits,
    qualifying_persons,
    mfs_exception,
    p_wages,
    p_se,
    p_half_se,
    p_months,
    s_wages,
    s_se,
    s_half_se,
    s_months,
    agi,
    tax_after_ftc,
    includes_spouse: bool,
    excl_limit: int,
    max_rate: int,
    mfs_needs_ex: bool,
    stages: tuple[tuple[int, int, int], ...],
    mode: str,
    rate_override=None,
    reduce_dollar_limit: bool = True,
    min_spouse_earned: bool = True,
    apply_mfs_gate: bool = True,
    nonrefundable_cap: bool = True,
    box10_in_box1=0,
    deduct_box10_in_box1: bool = True,
    cap_excl_by_expenses: bool = True,
    subtract_excl_from_expenses: bool = True,
    p_feie=0,
    s_feie=0,
    subtract_feie: bool = True,
    unmarried_excl_limit: int | None = None,
    apply_mfs_excl_exception: bool = True,
    deem_unmarried: bool = False,
):
    q_exp = _line_nonneg(expenses, mode)
    net_box10 = _max0(box10_benefits - box10_in_box1) if deduct_box10_in_box1 else box10_benefits
    emp_ben = _line_nonneg(explicit_benefits, mode) + _line_nonneg(net_box10, mode)
    mfs_ineligible = And(BoolVal(mfs_needs_ex), Not(mfs_exception))
    deemed_monthly = If(
        qualifying_persons >= 2,
        FORM_2441_DEEMED_TWO,
        If(qualifying_persons == 1, FORM_2441_DEEMED_ONE, 0),
    )
    p_wages_l = _line_nonneg(p_wages, mode)
    p_actual = _max0(p_wages_l + p_se - p_half_se - (p_feie if subtract_feie else IntVal(0)))
    p_deemed = p_months * deemed_monthly
    p_earned_raw = If(p_actual > p_deemed, p_actual, p_deemed)
    if includes_spouse:
        s_wages_l = _line_nonneg(s_wages, mode)
        s_actual = _max0(s_wages_l + s_se - s_half_se - (s_feie if subtract_feie else IntVal(0)))
        s_deemed = s_months * deemed_monthly
        s_earned_raw = If(s_actual > s_deemed, s_actual, s_deemed)
        overlap = p_months + s_months - 12
        p_no_ov_deemed = (p_months - overlap) * deemed_monthly
        s_no_ov_deemed = (s_months - overlap) * deemed_monthly
        p_without_ov = If(p_actual > p_no_ov_deemed, p_actual, p_no_ov_deemed)
        s_without_ov = If(s_actual > s_no_ov_deemed, s_actual, s_no_ov_deemed)
        pick_spouse_drop = _min2(p_earned_raw, s_without_ov) >= _min2(p_without_ov, s_earned_raw)
        p_earned = If(overlap > 0, If(pick_spouse_drop, p_earned_raw, p_without_ov), p_earned_raw)
        s_earned = If(overlap > 0, If(pick_spouse_drop, s_without_ov, s_earned_raw), s_earned_raw)
        eff_deemed_months = If(
            overlap > 0,
            If(pick_spouse_drop, p_months + (s_months - overlap), (p_months - overlap) + s_months),
            p_months + s_months,
        )
        earned_limit = _min2(p_earned, s_earned) if min_spouse_earned else If(p_earned > s_earned, p_earned, s_earned)
    else:
        p_earned = p_earned_raw if deem_unmarried else p_actual
        s_earned = IntVal(0)
        eff_deemed_months = p_months if deem_unmarried else IntVal(0)
        earned_limit = p_earned
    dollar_limit = If(
        qualifying_persons >= 2,
        FORM_2441_TWO_LIMIT,
        If(qualifying_persons == 1, FORM_2441_ONE_LIMIT, 0),
    )
    excl_base = _min2(emp_ben, q_exp) if cap_excl_by_expenses else emp_ben
    eff_excl_limit = (
        If(
            And(BoolVal(mfs_needs_ex), mfs_exception),
            IntVal(unmarried_excl_limit if unmarried_excl_limit is not None else excl_limit),
            IntVal(excl_limit),
        )
        if apply_mfs_excl_exception
        else IntVal(excl_limit)
    )
    excluded = If(qualifying_persons > 0, _min2(_min2(excl_base, eff_excl_limit), earned_limit), 0)
    taxable_ben = _max0(emp_ben - excluded)
    reduced_limit = _max0(dollar_limit - excluded) if reduce_dollar_limit else dollar_limit
    remaining_exp = (q_exp - excluded) if subtract_excl_from_expenses else q_exp
    raw_eligible = _min2(_min2(remaining_exp, reduced_limit), earned_limit)
    eligible = If(mfs_ineligible, 0, raw_eligible) if apply_mfs_gate else raw_eligible
    rate = _form_2441_rate_z3(agi, max_rate, stages) if rate_override is None else rate_override
    raw_tentative = _round_nonneg(eligible * rate, 100, mode)
    tentative = If(mfs_ineligible, 0, raw_tentative) if apply_mfs_gate else raw_tentative
    credit = _min2(tentative, _max0(tax_after_ftc)) if nonrefundable_cap else tentative
    return {
        "qualifyingPersons": qualifying_persons,
        "qualifyingExpensesCents": q_exp,
        "employerDependentCareBenefitsCents": emp_ben,
        "excludedEmployerBenefitsCents": excluded,
        "taxableEmployerBenefitsCents": taxable_ben,
        "dollarLimitCents": dollar_limit,
        "reducedDollarLimitCents": reduced_limit,
        "primaryEarnedIncomeCents": p_earned,
        "spouseEarnedIncomeCents": s_earned,
        "earnedIncomeLimitCents": earned_limit,
        "eligibleExpensesCents": eligible,
        "applicableRatePercent": rate,
        "tentativeCreditCents": tentative,
        "creditCents": credit,
        "mfsIneligible": mfs_ineligible,
        "effectiveDeemedMonths": eff_deemed_months,
    }


FORM_2441_OUTPUT_KEYS = (
    "qualifyingPersons",
    "qualifyingExpensesCents",
    "employerDependentCareBenefitsCents",
    "excludedEmployerBenefitsCents",
    "taxableEmployerBenefitsCents",
    "dollarLimitCents",
    "reducedDollarLimitCents",
    "primaryEarnedIncomeCents",
    "spouseEarnedIncomeCents",
    "earnedIncomeLimitCents",
    "eligibleExpensesCents",
    "applicableRatePercent",
    "tentativeCreditCents",
    "creditCents",
    "mfsIneligible",
)


def form_2441_expected(case: dict) -> dict | None:
    cfg = form_2441_cfg(case["year"], case["status"])
    res = form_2441_model(
        IntVal(case["expenses"]),
        IntVal(case["explicitBenefits"]),
        IntVal(case["box10Benefits"]),
        IntVal(case["qualifyingPersons"]),
        BoolVal(case["mfsException"]),
        IntVal(case["primaryWages"]),
        IntVal(case["primarySe"]),
        IntVal(case["primaryHalfSe"]),
        IntVal(case["primaryMonths"]),
        IntVal(case["spouseWages"]),
        IntVal(case["spouseSe"]),
        IntVal(case["spouseHalfSe"]),
        IntVal(case["spouseMonths"]),
        IntVal(case["agi"]),
        IntVal(case["taxAfterFtc"]),
        case["status"] == "mfj",
        cfg["exclLimit"],
        cfg["maxRate"],
        cfg["mfsNeedsEx"],
        cfg["stages"],
        case["mode"],
        box10_in_box1=IntVal(case.get("box10InBox1", 0)),
        p_feie=IntVal(case.get("primaryFeie", 0)),
        s_feie=IntVal(case.get("spouseFeie", 0)),
        unmarried_excl_limit=cfg["singleExclLimit"],
    )
    vals = concrete_values({k: res[k] for k in FORM_2441_OUTPUT_KEYS})
    if vals["qualifyingExpensesCents"] == 0 and vals["employerDependentCareBenefitsCents"] == 0:
        return None
    return vals


def prove_form_2441(*args, **kwargs):
    from form_2441_proofs import prove_form_2441 as _prove

    return _prove(*args, **kwargs)
