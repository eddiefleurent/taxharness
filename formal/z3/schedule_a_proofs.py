"""Z3 theorem proofs and mutant checks for Schedule A itemized deductions."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, SALT_LIMITS, expect_counterexample, nonnegative_line, prove, rate_nonnegative, zmax, zmin
from itemized_deductions_state import state_charity_model
from schedule_a import (
    boat_or_rv_qualified_z3,
    charitable_after_floor,
    charitable_before_floor,
    medical_deduction,
    salt_effective_bounds,
    salt_limit,
    salt_params,
    schedule_a_model,
)


def prove_schedule_a(tables: list[dict]) -> None:
    agi, higher_agi, medical, higher_medical = Ints("agi higherAgi medical higherMedical")
    cash, noncash, floor, cash_cap, noncash_cap, combined_cap, more_cash, more_noncash = Ints(
        "cash noncash floor cashCap noncashCap combinedCap moreCash moreNoncash"
    )
    cash_post_floor, noncash_post_floor = charitable_after_floor(cash, noncash, floor)
    cash_after, noncash_after = charitable_before_floor(cash_post_floor, noncash_post_floor, cash_cap, noncash_cap, combined_cap)
    total = cash_after + noncash_after
    charitable_domain = [term >= 0 for term in (cash, noncash, floor, cash_cap, noncash_cap, combined_cap)]

    def noncash_first(post_cash, post_noncash):
        return And(
            Implies(noncash >= floor, And(
                post_cash == cash, post_noncash == noncash - floor,
            )),
            Implies(noncash < floor, And(
                post_noncash == 0, post_cash == zmax(0, cash + noncash - floor),
            )),
        )

    prove("schedule-a charitable floor consumes gross noncash before cash and preserves rounded caps", [
        *charitable_domain, Not(And(
            noncash_first(cash_post_floor, noncash_post_floor),
            0 <= cash_after, cash_after <= cash_cap,
            0 <= noncash_after, noncash_after <= noncash_cap,
            total <= zmax(cash_cap, combined_cap),
        )),
    ])
    more_cash_total = sum(charitable_before_floor(
        *charitable_after_floor(more_cash, noncash, floor), cash_cap, noncash_cap, combined_cap,
    ))
    more_noncash_total = sum(charitable_before_floor(
        *charitable_after_floor(cash, more_noncash, floor), cash_cap, noncash_cap, combined_cap,
    ))
    prove("schedule-a total charitable deduction is nondecreasing in either gift", [
        *charitable_domain, more_cash >= cash, more_noncash >= noncash,
        Not(And(total <= more_cash_total, total <= more_noncash_total)),
    ])
    state_pools = {"cash": cash, "nc30": noncash, "nc50": IntVal(0), "cons": IntVal(0)}
    for mode in ROUNDING_MODES:
        lined_cash, lined_noncash, agi_cap = nonnegative_line(cash, mode), nonnegative_line(noncash, mode), zmax(0, agi)
        federal_total = sum(charitable_before_floor(
            *charitable_after_floor(lined_cash, lined_noncash, floor),
            rate_nonnegative(agi_cap, 3, 5, mode),
            rate_nonnegative(agi_cap, 3, 10, mode),
            rate_nonnegative(agi_cap, 1, 2, mode),
        ))
        state_total = state_charity_model(state_pools, IntVal(0), BoolVal(False), floor, agi, mode)
        prove(f"schedule-a {mode} charitable cap matches the state helper for cash and 30 percent gifts", [
            cash >= 0, noncash >= 0, floor >= 0, Not(federal_total == state_total),
        ])
    salts_s, real_est_s, personal_s, mort_s, other_s, ibi_s, more_ibi_s, top_br_s = Ints(
        "saltsSA realEstSA personalSA mortSA otherSA ibiSA moreIbiSA topBrSA"
    )
    sa_exps = (salts_s, medical, cash, noncash, mort_s, other_s)
    sa_domain = [v >= 0 for v in (salts_s, real_est_s, personal_s, medical, cash, noncash, mort_s, other_s, top_br_s)]
    for mode in ROUNDING_MODES:
        for params in sorted({salt_params(table) for table in tables}):
            cap, salt_floor = salt_effective_bounds(params)
            threshold, rate = params[2], params[3]
            limit = salt_limit(agi, params, mode)
            prove(f"schedule-a {mode} SALT {cap}/{salt_floor}/{threshold}/{rate} bounds and AGI antitonicity", [
                higher_agi >= agi, Not(And(
                    salt_floor <= limit, limit <= cap, limit >= salt_limit(higher_agi, params, mode),
                )),
            ])
        deduction = medical_deduction(agi, medical, mode)
        prove(f"schedule-a {mode} medical deduction has the 7.5% floor and is nondecreasing in expenses", [
            medical >= 0, higher_medical >= medical, Not(And(
                deduction >= 0,
                Implies(40 * medical <= 3 * agi, deduction == 0),
                deduction <= medical_deduction(agi, higher_medical, mode),
            )),
        ])
        sa26 = schedule_a_model(agi, sa_exps, SALT_LIMITS[2026][0], 2026, mode, top_br_s, ibi_s, real_estate=real_est_s, personal_property=personal_s)
        sa26_more = schedule_a_model(agi, sa_exps, SALT_LIMITS[2026][0], 2026, mode, top_br_s, more_ibi_s, real_estate=real_est_s, personal_property=personal_s)
        allowed = sa26["itemizedDeductionsCents"]
        before68 = sa26["itemizedBeforeSection68Cents"]
        red68 = sa26["section68ReductionCents"]
        prove(f"schedule-a {mode} 2026 section 68 (2/37 cap) bounds and incomeBeforeItemizing antitonicity", [
            *sa_domain, more_ibi_s >= ibi_s, Not(And(
                red68 >= 0,
                red68 <= before68,
                allowed >= 0,
                Implies(ibi_s <= top_br_s, red68 == 0),
                sa26_more["itemizedDeductionsCents"] <= allowed,
            )),
        ])
    uncapped_sec68 = schedule_a_model(
        agi, sa_exps, SALT_LIMITS[2026][0], 2026, "cents", top_br_s, ibi_s, cap_sec68_by_itemized=False,
    )
    expect_counterexample("schedule-a section 68 without itemized cap drives itemized deductions negative", [
        *sa_domain, uncapped_sec68["itemizedDeductionsCents"] < 0,
    ])
    salt_2026 = SALT_LIMITS[2026][0]
    expect_counterexample("schedule-a dropping the SALT floor", [
        salt_limit(agi, salt_2026, "cents", keep_floor=False) < salt_2026[1],
    ])
    for year in (2025, 2026):
        mfs_salt = SALT_LIMITS[year][1]
        prove(f"schedule-a {year} MFS SALT worksheet halves line 9 after the full phase-down and $10,000 floor", [
            Not(And(
                salt_limit(IntVal(mfs_salt[2]), mfs_salt, "cents") == mfs_salt[0] // 2,
                salt_limit(IntVal(mfs_salt[2] + 2_000_000), mfs_salt, "cents") == (mfs_salt[0] - 600_000) // 2,
                salt_limit(IntVal(mfs_salt[2] + 20_000_000), mfs_salt, "cents") == mfs_salt[1] // 2,
                salt_limit(IntVal(mfs_salt[2] + 11), mfs_salt, "cents") == (mfs_salt[0] - 3 + 1) // 2,
            )),
        ])
        expect_counterexample(f"schedule-a {year} MFS SALT halving the cap and floor before the phase-down", [
            agi >= 0, salt_limit(agi, mfs_salt, "cents") != salt_limit(agi, mfs_salt, "cents", halve_last=False),
        ])
    expect_counterexample("schedule-a dropping the 7.5% medical floor", [
        medical >= 0, 40 * medical <= 3 * agi, medical_deduction(agi, medical, "cents", keep_floor=False) != 0,
    ])
    swapped_noncash, swapped_cash = charitable_after_floor(noncash, cash, floor)
    expect_counterexample("schedule-a applying the charitable floor to cash first", [
        *charitable_domain, Not(noncash_first(swapped_cash, swapped_noncash)),
    ])

    avg_bal, mort_lim, mq0, mrem0 = Ints("avgBalSA mortLimSA mq0SA mrem0SA")
    mort_dom = [*sa_domain, avg_bal >= 0, mort_lim > 0]
    for mode in ROUNDING_MODES:
        sa25_m = schedule_a_model(
            agi, sa_exps, SALT_LIMITS[2025][0], 2025, mode, top_br_s, ibi_s,
            mortgage_debt_limit=mort_lim, mortgage_avg_balance=avg_bal, mortgage_ratio_vars=(mq0, mrem0),
        )
        sa26_m = schedule_a_model(
            agi, sa_exps, SALT_LIMITS[2026][0], 2026, mode, top_br_s, ibi_s,
            mortgage_debt_limit=mort_lim, mortgage_avg_balance=avg_bal, mortgage_ratio_vars=(mq0, mrem0),
        )
        raw_m = nonnegative_line(mort_s, mode)
        cash_l = nonnegative_line(cash, mode)
        noncash_l = nonnegative_line(noncash, mode)
        floor26 = rate_nonnegative(zmax(0, agi), 1, 200, mode)
        cash_after_floor26, noncash_after_floor26 = charitable_after_floor(cash_l, noncash_l, floor26)
        cash_excess26 = cash_after_floor26 > sa26_m["charitableCashDeductibleCents"]
        noncash_excess26 = noncash_after_floor26 > sa26_m["charitableNonCashDeductibleCents"]
        prove(f"schedule-a {mode} mortgage debt proration and pre-2026 vs 2026 section 170(d)(1)(C) charitable carryover laws", [
            *mort_dom, sa25_m["mortConstraints"], Not(And(
                sa25_m["mortgageInterestCents"] >= 0,
                sa25_m["mortgageInterestDisallowedCents"] >= 0,
                Implies(nonnegative_line(avg_bal, mode) <= mort_lim, sa25_m["mortgageInterestDisallowedCents"] == 0),
                sa25_m["charitableCashCarryoverOutCents"] >= 0,
                sa25_m["charitableNonCashCarryoverOutCents"] >= 0,
                sa25_m["charitableCashDeductibleCents"] + sa25_m["charitableCashCarryoverOutCents"] == cash_l,
                sa25_m["charitableNonCashDeductibleCents"] + sa25_m["charitableNonCashCarryoverOutCents"] == noncash_l,
                sa26_m["charitableCashCarryoverOutCents"] >= 0,
                sa26_m["charitableNonCashCarryoverOutCents"] >= 0,
                Implies(cash_excess26, sa26_m["charitableCashDeductibleCents"] + sa26_m["charitableCashCarryoverOutCents"] == cash_l),
                Implies(Not(cash_excess26), sa26_m["charitableCashCarryoverOutCents"] == 0),
                Implies(noncash_excess26, sa26_m["charitableNonCashDeductibleCents"] + sa26_m["charitableNonCashCarryoverOutCents"] == noncash_l),
                Implies(Not(noncash_excess26), sa26_m["charitableNonCashCarryoverOutCents"] == 0),
                Implies(And(Not(cash_excess26), Not(noncash_excess26)),
                    (cash_l - sa26_m["charitableCashDeductibleCents"]) + (noncash_l - sa26_m["charitableNonCashDeductibleCents"]) <= floor26),
            )),
        ])

    post_bal, mq_mix, mrem_mix = Ints("postBalSA mqMixSA mremMixSA")
    gf_flag = Bool("gfFlagSA")
    for mode in ROUNDING_MODES:
        for post_lim, gf_lim, label in ((75_000_000, 100_000_000, "joint"), (37_500_000, 50_000_000, "mfs")):
            sa_mix = schedule_a_model(
                agi, sa_exps, SALT_LIMITS[2025][0], 2025, mode, top_br_s, ibi_s,
                mortgage_debt_limit=If(gf_flag, IntVal(gf_lim), IntVal(post_lim)),
                mortgage_avg_balance=avg_bal,
                mortgage_post2017_avg_balance=post_bal,
                mortgage_grandfathered=gf_flag,
                post2017_limit=IntVal(post_lim),
                grandfathered_limit=IntVal(gf_lim),
                mortgage_ratio_vars=(mq_mix, mrem_mix),
            )
            raw_m = nonnegative_line(mort_s, mode)  # noqa: F841
            post_l = nonnegative_line(post_bal, mode)
            pre_l = nonnegative_line(avg_bal, mode)
            prove(f"schedule-a {mode} {label} Pub 936 mixed pre/post-2017 mortgage waterfall bounds and interest conservation", [
                *sa_domain, avg_bal >= 0, post_l > 0, sa_mix["mortConstraints"], Not(And(
                    sa_mix["mortgageDebtLimitCents"] >= 0,
                    sa_mix["mortgageDebtLimitCents"] <= gf_lim,
                    Implies(Not(gf_flag), sa_mix["mortgageDebtLimitCents"] == post_lim),
                    Implies(And(gf_flag, pre_l >= post_lim), sa_mix["mortgageDebtLimitCents"] == zmin(pre_l, gf_lim)),
                    Implies(And(gf_flag, pre_l <= post_lim), sa_mix["mortgageDebtLimitCents"] <= post_lim),
                    sa_mix["mortgageInterestCents"] >= 0,
                    sa_mix["mortgageInterestDisallowedCents"] >= 0,
                    Implies(pre_l + post_l <= sa_mix["mortgageDebtLimitCents"], sa_mix["mortgageInterestDisallowedCents"] == 0),
                )),
            ])

    no_waterfall = schedule_a_model(
        agi, sa_exps, SALT_LIMITS[2025][0], 2025, "cents", top_br_s, ibi_s,
        mortgage_debt_limit=IntVal(100_000_000),
        mortgage_avg_balance=avg_bal,
        mortgage_post2017_avg_balance=post_bal,
        mortgage_grandfathered=True,
        post2017_limit=IntVal(75_000_000),
        grandfathered_limit=IntVal(100_000_000),
        apply_mixed_waterfall=False,
        mortgage_ratio_vars=(mq_mix, mrem_mix),
    )
    expect_counterexample(
        "schedule-a omitting Pub 936 mixed waterfall allows combined limit above $1M cap",
        [*sa_domain, avg_bal >= 75_000_000, post_bal > 0, no_waterfall["mortConstraints"],
         no_waterfall["mortgageDebtLimitCents"] > 100_000_000],
    )
    no_prorate = schedule_a_model(
        agi, sa_exps, SALT_LIMITS[2025][0], 2025, "cents", top_br_s, ibi_s,
        mortgage_debt_limit=mort_lim, mortgage_avg_balance=avg_bal, prorate_mortgage=False,
        mortgage_ratio_vars=(mq0, mrem0),
    )
    expect_counterexample(
        "schedule-a omitting mortgage debt proration allows full deduction above debt limit",
        [*mort_dom, avg_bal > mort_lim, mort_s > 0, no_prorate["mortConstraints"],
         no_prorate["mortgageInterestDisallowedCents"] == 0],
    )
    always_carry_floor = schedule_a_model(
        agi, sa_exps, SALT_LIMITS[2026][0], 2026, "cents", top_br_s, ibi_s,
        carry_floor_reduction=True,
    )
    expect_counterexample(
        "schedule-a 2026 carrying forward 0.5% charitable floor without ceiling excess violates section 170(d)(1)(C)",
        [*sa_domain, agi > 0, cash > 0, cash <= rate_nonnegative(agi, 3, 5, "cents"), noncash == 0,
         always_carry_floor["charitableCashCarryoverOutCents"] > 0],
    )
    drop_floor_on_excess = schedule_a_model(
        agi, sa_exps, SALT_LIMITS[2026][0], 2026, "cents", top_br_s, ibi_s,
        carry_floor_on_ceiling_excess=False,
    )
    expect_counterexample(
        "schedule-a 2026 dropping 0.5% floor carryover when ceiling excess exists loses section 170(d)(1)(C) carryover",
        [*sa_domain, agi > 0, cash > rate_nonnegative(agi, 3, 5, "cents"), noncash == 0,
         drop_floor_on_excess["charitableCashDeductibleCents"] + drop_floor_on_excess["charitableCashCarryoverOutCents"] < cash],
    )
    b_pres, b_slp, b_ck, b_tlt, b_rent = Bool("bPres"), Bool("bSlp"), Bool("bCk"), Bool("bTlt"), Bool("bRent")
    b_rdays, b_pdays = Ints("bRdays bPdays")
    boat_dom = [b_rdays >= 0, b_rdays <= 366, b_pdays >= 0, b_pdays <= 366]
    boat_ok = boat_or_rv_qualified_z3(b_pres, b_slp, b_ck, b_tlt, b_rent, b_rdays, b_pdays)
    prove("schedule-a second-home boat/RV qualification enforces IRC 163(h)(4)(A) facilities and rental personal-use rules", [
        *boat_dom,
        Not(And(
            Implies(Not(b_pres), Not(boat_ok)),
            Implies(Or(Not(b_slp), Not(b_ck), Not(b_tlt)), Not(boat_ok)),
            Implies(And(b_pres, b_slp, b_ck, b_tlt, Not(b_rent), b_rdays == 0), boat_ok),
            Implies(And(Or(b_rent, b_rdays > 0), Or(b_pdays <= 14, b_pdays * 10 <= b_rdays)), Not(boat_ok)),
        )),
    ])
    boat_no14 = boat_or_rv_qualified_z3(b_pres, b_slp, b_ck, b_tlt, b_rent, b_rdays, b_pdays, require_14_days=False)
    expect_counterexample(
        "schedule-a boat/RV mutant dropping >14 personal-use days qualifies rented boat with <=14 personal days",
        [*boat_dom, b_pres, b_slp, b_ck, b_tlt, b_rdays == 100, b_pdays == 14, boat_no14],
    )
    boat_no10 = boat_or_rv_qualified_z3(b_pres, b_slp, b_ck, b_tlt, b_rent, b_rdays, b_pdays, require_10pct_rule=False)
    expect_counterexample(
        "schedule-a boat/RV mutant dropping 10% rental rule qualifies boat rented 200 days with 15 personal days",
        [*boat_dom, b_pres, b_slp, b_ck, b_tlt, b_rdays == 200, b_pdays == 15, boat_no10],
    )
    ce_cur, ce_cf, nc50_s = Ints("ceCurSA ceCfSA nc50SA")
    ce_dom = [*sa_domain, ce_cur >= 0, ce_cf >= 0, nc50_s >= 0]
    for mode in ROUNDING_MODES:
        sa_cf = schedule_a_model(
            agi, (IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0)),
            SALT_LIMITS[2026][0], 2026, mode, top_br_s, ibi_s,
            conservation_current=IntVal(0), conservation_carryforward=ce_cf, conservation_is_100=False,
        )
        cap50 = rate_nonnegative(zmax(0, agi), 1, 2, mode)
        prove(f"schedule-a {mode} 2026 conservation carryforward is exempt from 0.5% floor", [
            *ce_dom, Not(And(
                sa_cf["charitableConservationDeductibleCents"] == zmin(ce_cf, cap50),
                sa_cf["charitableConservationCarryoverOutCents"] == ce_cf - zmin(ce_cf, cap50),
            )),
        ])
        sa_farmer = schedule_a_model(
            agi, (IntVal(0), IntVal(0), cash, IntVal(0), IntVal(0), IntVal(0)),
            SALT_LIMITS[2026][0], 2026, mode, top_br_s, ibi_s,
            additional_noncash50=nc50_s, conservation_current=ce_cur, conservation_carryforward=ce_cf, conservation_is_100=True,
        )
        cash_line = nonnegative_line(cash, mode)
        floor26_ce = rate_nonnegative(zmax(0, agi), 1, 200, mode)
        prove(f"schedule-a {mode} 2026 100%-limit farmer conservation absorbs floor after nc50 and cash", [
            *ce_dom, nc50_s + cash_line >= floor26_ce, agi >= 0,
            cash_line <= rate_nonnegative(agi, 3, 5, mode),
            ce_cur + ce_cf + cash_line + nc50_s <= agi,
            Not(sa_farmer["charitableConservationDeductibleCents"] == ce_cur + ce_cf),
        ])
