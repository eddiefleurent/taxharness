"""Z3 proofs and model for Schedule A itemized deductions and 2026 IRC § 68."""

from __future__ import annotations

from z3 import And, BoolVal, If, IntVal, Not, Or

from common import (
    SALT_LIMITS, nonnegative_line, rate_nonnegative, z3_round_half_up_nonneg, zmax, zmin,
)

def salt_params(table: dict) -> tuple:
    return SALT_LIMITS[table["year"]][table["status"] == "mfs"]


def salt_effective_bounds(salt: tuple) -> tuple[int, int]:
    cap, floor, _threshold, _rate, divisor = salt
    return cap // divisor, floor // divisor


def salt_magi(agi, section911_addback=IntVal(0), territory_addback=IntVal(0)):
    return agi + section911_addback + territory_addback


def salt_limit(agi, salt: tuple, mode: str, *, keep_floor=True, halve_last=True):
    cap, floor, threshold, rate, divisor = salt
    if not halve_last:
        cap, floor, divisor = cap // divisor, floor // divisor, 1
    reduction = rate_nonnegative(zmax(0, agi - threshold), rate, 100, mode)
    reduced = cap - reduction
    line9 = zmax(floor, reduced) if keep_floor else reduced
    return line9 if divisor == 1 else rate_nonnegative(line9, 1, divisor, mode)


def medical_deduction(agi, medical, mode: str, *, keep_floor=True):
    floor = rate_nonnegative(zmax(0, agi), 3, 40, mode) if keep_floor else 0
    return zmax(0, nonnegative_line(medical, mode) - floor)


def charitable_before_floor(cash, noncash, cash_cap, noncash_cap, combined_cap):
    allowed_cash = zmin(cash, cash_cap)
    allowed_noncash = zmin(zmin(noncash, noncash_cap), zmax(0, combined_cap - allowed_cash))
    return allowed_cash, allowed_noncash


def charitable_after_floor(cash, noncash, floor):
    return zmax(0, cash - zmax(0, floor - noncash)), zmax(0, noncash - floor)


def pmi_deduction(agi, pmi_premiums, year: int, mode: str, *, is_mfs: bool = False):
    pmi_entered = nonnegative_line(pmi_premiums, mode)
    if year < 2026:
        return pmi_entered, IntVal(0), pmi_entered
    pmi_start, pmi_step, pmi_end = (5_000_000, 50_000, 5_450_000) if is_mfs else (10_000_000, 100_000, 10_900_000)
    steps = zmin(IntVal(10), (agi - pmi_start + pmi_step - 1) / pmi_step)
    product = (10 - steps) * pmi_entered
    phased = z3_round_half_up_nonneg(product, 10) if mode == "cents" else ((product + 500) / 1000) * 100
    pmi_ded = If(pmi_entered <= 0, IntVal(0), If(agi <= pmi_start, pmi_entered, If(agi <= pmi_end, phased, IntVal(0))))
    return pmi_entered, pmi_ded, pmi_entered - pmi_ded


def boat_or_rv_qualified_z3(
    present,
    has_sleeping,
    has_cooking,
    has_toilet,
    rented_during_year,
    rental_days,
    personal_use_days,
    *,
    require_14_days: bool = True,
    require_10pct_rule: bool = True,
):
    facilities = And(has_sleeping, has_cooking, has_toilet)
    rented = Or(rented_during_year, rental_days > 0)
    personal_ok = And(
        personal_use_days > 14 if require_14_days else BoolVal(True),
        personal_use_days * 10 > rental_days if require_10pct_rule else BoolVal(True),
    )
    return And(present, facilities, Or(Not(rented), personal_ok))


def schedule_a_model(
    agi,
    expenses,
    salt: tuple,
    year: int,
    mode: str,
    top_bracket,
    income_before_itemizing=None,
    *,
    cap_sec68_by_itemized: bool = True,
    mortgage_debt_limit=75_000_000,
    mortgage_avg_balance=0,
    mortgage_post2017_avg_balance=0,
    mortgage_grandfathered=False,
    post2017_limit=75_000_000,
    grandfathered_limit=100_000_000,
    apply_mixed_waterfall: bool = True,
    mortgage_ratio_vars=None,
    prorate_mortgage: bool = True,
    carry_floor_reduction: bool = False,
    carry_floor_on_ceiling_excess: bool = True,
    real_estate=0,
    personal_property=0,
    gambling_losses=0,
    gambling_winnings=0,
    investment_interest=0,
    other_taxes=0,
    pmi_premiums=0,
    is_mfs: bool = False,
    additional_medical=0,
    additional_cash60=0,
    additional_noncash50=0,
    additional_noncash30=0,
    conservation_current=0,
    conservation_carryforward=0,
    conservation_is_100: bool = False,
    second_home_qualified=False,
    second_home_interest=0,
    second_home_balance=0,
    second_home_grandfathered=False,
):
    salts, medical, cash, noncash, mortgage, other = expenses
    limit = salt_limit(agi, salt, mode)
    positive_agi = zmax(0, agi)
    cash_l = nonnegative_line(cash, mode) + additional_cash60
    noncash30_l = nonnegative_line(noncash, mode) + additional_noncash30
    noncash50_l = additional_noncash50
    floor = rate_nonnegative(positive_agi, int(year == 2026), 200, mode)
    cons_100_cond = conservation_is_100 if not isinstance(conservation_is_100, bool) else BoolVal(conservation_is_100)
    noncash30_after_floor = zmax(0, noncash30_l - floor)
    floor_after_nc30 = zmax(0, floor - noncash30_l)
    cons50_after_floor = zmax(0, conservation_current - floor_after_nc30)
    floor_after_cons50 = zmax(0, floor_after_nc30 - conservation_current)
    nc50_after_50 = zmax(0, noncash50_l - floor_after_cons50)
    floor_before_cash_50 = zmax(0, floor_after_cons50 - noncash50_l)
    cash_after_50 = zmax(0, cash_l - floor_before_cash_50)
    nc50_after_100 = zmax(0, noncash50_l - floor_after_nc30)
    floor_before_cash_100 = zmax(0, floor_after_nc30 - noncash50_l)
    cash_after_100 = zmax(0, cash_l - floor_before_cash_100)
    floor_before_cons100 = zmax(0, floor_before_cash_100 - cash_l)
    cons100_after_floor = zmax(0, conservation_current - floor_before_cons100)
    if isinstance(conservation_is_100, bool):
        noncash50_after_floor = nc50_after_100 if conservation_is_100 else nc50_after_50
        cash_after_floor = cash_after_100 if conservation_is_100 else cash_after_50
        cons_cur_after_floor = cons100_after_floor if conservation_is_100 else cons50_after_floor
    else:
        noncash50_after_floor = If(cons_100_cond, nc50_after_100, nc50_after_50)
        cash_after_floor = If(cons_100_cond, cash_after_100, cash_after_50)
        cons_cur_after_floor = If(cons_100_cond, cons100_after_floor, cons50_after_floor)
    cash_cap = rate_nonnegative(positive_agi, 3, 5, mode)
    noncash_cap = rate_nonnegative(positive_agi, 3, 10, mode)
    combined_cap = rate_nonnegative(positive_agi, 1, 2, mode)
    cash_after = zmin(cash_after_floor, cash_cap)
    remaining_50 = zmax(0, combined_cap - cash_after)
    noncash50_after = zmin(noncash50_after_floor, remaining_50)
    noncash30_after = zmin(zmin(noncash30_after_floor, noncash_cap), zmax(0, remaining_50 - noncash50_after))
    noncash_after = noncash50_after + noncash30_after
    cons_ceil = (positive_agi if conservation_is_100 else combined_cap) if isinstance(conservation_is_100, bool) else If(cons_100_cond, positive_agi, combined_cap)
    cons_room = zmax(0, cons_ceil - cash_after - noncash_after)
    cons_cur_after = zmin(cons_cur_after_floor, cons_room)
    cons_cf_after = zmin(conservation_carryforward, cons_room - cons_cur_after)
    cons_after = cons_cur_after + cons_cf_after
    if carry_floor_reduction:
        cash_carry = cash_l - cash_after
        noncash_carry = (noncash50_l - noncash50_after) + (noncash30_l - noncash30_after)
    elif carry_floor_on_ceiling_excess:
        cash_carry = If(cash_after_floor > cash_after, cash_l - cash_after, IntVal(0))
        noncash50_carry = If(noncash50_after_floor > noncash50_after, noncash50_l - noncash50_after, IntVal(0))
        noncash30_carry = If(noncash30_after_floor > noncash30_after, noncash30_l - noncash30_after, IntVal(0))
        noncash_carry = noncash50_carry + noncash30_carry
    else:
        cash_carry = cash_after_floor - cash_after
        noncash_carry = (noncash50_after_floor - noncash50_after) + (noncash30_after_floor - noncash30_after)
    cons_cur_carry = If(cons_cur_after_floor > cons_cur_after, conservation_current - cons_cur_after, IntVal(0))
    cons_cf_carry = conservation_carryforward - cons_cf_after
    cons_carry = cons_cur_carry + cons_cf_carry
    sh_qual = second_home_qualified if not isinstance(second_home_qualified, bool) else BoolVal(second_home_qualified)
    sh_gf = second_home_grandfathered if not isinstance(second_home_grandfathered, bool) else BoolVal(second_home_grandfathered)
    sh_int_l = nonnegative_line(second_home_interest, mode)
    sh_bal_l = nonnegative_line(second_home_balance, mode)
    sh_qual_int = If(sh_qual, sh_int_l, IntVal(0))
    sh_dis_int = sh_int_l - sh_qual_int
    sh_pre_bal = If(And(sh_qual, sh_gf), sh_bal_l, IntVal(0))
    sh_post_bal = If(And(sh_qual, Not(sh_gf)), sh_bal_l, IntVal(0))
    raw_mort = nonnegative_line(mortgage, mode) + sh_qual_int
    gf_cond = mortgage_grandfathered if not isinstance(mortgage_grandfathered, bool) else BoolVal(mortgage_grandfathered)
    avg_bal_l = nonnegative_line(mortgage_avg_balance, mode)
    post_bal_l = nonnegative_line(mortgage_post2017_avg_balance, mode)
    primary_pre_bal = If(gf_cond, avg_bal_l, IntVal(0))
    primary_post_bal = If(gf_cond, post_bal_l, avg_bal_l + post_bal_l)
    eff_gf = Or(gf_cond, sh_pre_bal > 0)
    pre_total = primary_pre_bal + sh_pre_bal
    post_total = primary_post_bal + sh_post_bal
    has_post_total = post_total > 0
    qual_pre = zmin(pre_total, grandfathered_limit)
    rem_post = zmax(0, post2017_limit - qual_pre) if apply_mixed_waterfall else post2017_limit
    qual_post = zmin(post_total, rem_post)
    mixed_limit = If(eff_gf, qual_pre + qual_post, post2017_limit)
    base_limit = If(eff_gf, grandfathered_limit, post2017_limit)
    # Preserve mortgage_debt_limit override when no second home and no post2017 split
    no_second_home_bal = And(sh_pre_bal == 0, sh_post_bal == 0)
    has_post_bal = post_bal_l > 0
    eff_mort_limit = If(
        no_second_home_bal,
        If(has_post_bal, If(gf_cond, zmin(avg_bal_l, grandfathered_limit) + zmin(post_bal_l, zmax(0, post2017_limit - zmin(avg_bal_l, grandfathered_limit)) if apply_mixed_waterfall else post2017_limit), post2017_limit), mortgage_debt_limit),
        If(has_post_total, mixed_limit, base_limit),
    )
    eff_avg_bal = If(no_second_home_bal, If(has_post_bal, avg_bal_l + post_bal_l, avg_bal_l), pre_total + post_total)
    mort_den = If(eff_avg_bal > 0, eff_avg_bal, IntVal(1))
    if mortgage_ratio_vars is None:
        ratio_milli = z3_round_half_up_nonneg(eff_mort_limit * 1000, mort_den)
        mort_c = BoolVal(True)
    else:
        mq, mrem = mortgage_ratio_vars
        mort_c = And(2 * mort_den * mq + mrem == 2 * eff_mort_limit * 1000 + mort_den, mrem >= 0, mrem < 2 * mort_den)
        ratio_milli = mq
    raw_prorated = (
        z3_round_half_up_nonneg(raw_mort * ratio_milli, 1000)
        if mode == "cents"
        else ((raw_mort * ratio_milli + 50 * 1000) / (100 * 1000)) * 100
    )
    mort_ded = If(And(eff_avg_bal > eff_mort_limit, raw_mort > 0), zmin(raw_mort, raw_prorated), raw_mort) if prorate_mortgage else raw_mort
    mort_dis = raw_mort - mort_ded
    salt_paid = nonnegative_line(salts, mode) + nonnegative_line(real_estate, mode) + nonnegative_line(personal_property, mode)
    total_med = nonnegative_line(medical, mode) + additional_medical
    med_ded = zmax(0, total_med - rate_nonnegative(positive_agi, 3, 40, mode))
    deductions = (
        zmin(salt_paid, limit), med_ded,
        cash_after, noncash_after, mort_ded, nonnegative_line(other, mode),
    )
    gambling_entered = nonnegative_line(gambling_losses, mode)
    gambling_cap = rate_nonnegative(gambling_entered, 9, 10, mode) if year >= 2026 else gambling_entered
    gambling_ded = zmin(zmin(gambling_entered, nonnegative_line(gambling_winnings, mode)), gambling_cap)
    other_taxes_l = nonnegative_line(other_taxes, mode)
    pmi_entered, pmi_ded, pmi_dis = pmi_deduction(agi, pmi_premiums, year, mode, is_mfs=is_mfs)
    before_limit = sum(deductions) + cons_after + pmi_ded + gambling_ded + investment_interest + other_taxes_l
    ibi = agi if income_before_itemizing is None else income_before_itemizing
    top_income = zmax(0, ibi - top_bracket)
    sec68_base = zmin(before_limit, top_income) if cap_sec68_by_itemized else top_income
    reduction = rate_nonnegative(sec68_base, 2, 37, mode) if year >= 2026 else IntVal(0)
    return {
        "mortConstraints": mort_c,
        "itemizedBeforeSection68Cents": before_limit,
        "section68ReductionCents": reduction,
        "saltLimitCents": limit,
        **dict(zip((
            "saltCappedCents", "medicalDeductibleCents", "charitableCashDeductibleCents",
            "charitableNonCashDeductibleCents", "mortgageInterestCents", "otherItemizedCents",
        ), deductions, strict=True)),
        "charitableConservationDeductibleCents": cons_after,
        "charitableCashCarryoverOutCents": cash_carry,
        "charitableNonCashCarryoverOutCents": noncash_carry,
        "charitableConservationCarryoverOutCents": cons_carry,
        "mortgageDebtLimitCents": eff_mort_limit,
        "mortgageInterestDisallowedCents": mort_dis,
        "secondHomeBoatOrRvQualified": sh_qual,
        "secondHomeBoatOrRvDisallowedInterestCents": sh_dis_int,
        "mortgageInsurancePremiumsEnteredCents": pmi_entered,
        "mortgageInsurancePremiumsCents": pmi_ded,
        "mortgageInsurancePremiumsDisallowedCents": pmi_dis,
        "investmentInterestCents": investment_interest,
        "otherTaxesCents": other_taxes_l,
        "gamblingLossesCents": gambling_ded,
        "gamblingLossesEnteredCents": gambling_entered,
        "gamblingLossesDisallowedCents": gambling_entered - gambling_ded,
        "impairmentRelatedWorkExpensesCents": IntVal(0),
        "irc1341DeductionCents": IntVal(0),
        "excessEducatorExpensesCents": IntVal(0),
        "itemizedDeductionsCents": before_limit - reduction,
    }

from schedule_a_proofs import prove_schedule_a as prove_schedule_a  # noqa: E402
