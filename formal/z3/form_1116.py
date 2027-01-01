"""Z3 proofs and concrete evaluator for Form 1116 passive Foreign Tax Credit."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, substitute

from common import (
    ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_div_rel, _round_nonneg, concrete_values,
)
from form_1116_rate_groups import (
    FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
    prove_form_1116_qdcg_and_rate_groups,
)

FORM_1116_INTEREST_DE_MINIMIS_CENTS = 500_000


def form_1116_model(
    paid,
    foreign_passive,
    worldwide_ti,
    regular_tax,
    mode: str,
    *,
    prior_carryforward=0,
    worldwide_gross=0,
    deduction=0,
    related_expenses=None,
    gross_foreign=None,
    home_mortgage_interest=0,
    investment_interest=0,
    total_gross_foreign=None,
    foreign_assets=0,
    worldwide_assets=0,
    qdcg: dict | None = None,
    alloc_ratio_vars=None, line4a_ratio_vars=None, line4b_ratio_vars=None, ratio_vars=None,
    allocate_deduction: bool = True, subtract_line_2: bool = True, subtract_line_4: bool = True,
    cap_ratio_one: bool = True, clamp_nonpos_ti: bool = True, cap_by_limit: bool = True,
    enforce_qdcg_exception: bool = True, use_uncapped_qdcg_for_exception: bool = True,
    scale_qdcg_numerator: bool = True, scale_qdcg_denominator: bool = True,
    scale_rate_25_28: bool = True, zero_ww28_at_amt: bool = True,
):
    paid_l = _line_nonneg(paid, mode)
    prior_cf_l = _line_nonneg(_max0(prior_carryforward), mode)
    total_avail_tax = paid_l + prior_cf_l
    fi_l = _line_nonneg(foreign_passive, mode)
    exp_l = IntVal(0) if related_expenses is None else _line_nonneg(_max0(related_expenses), mode)
    gross_l = fi_l if gross_foreign is None else _line_nonneg(gross_foreign, mode)
    gross_fi = fi_l if gross_foreign is None else If(gross_l > fi_l, gross_l, fi_l)
    wg_pos = _max0(worldwide_gross)
    ded_l = _line_nonneg(_max0(deduction), mode)
    eff_gross = If(gross_fi > wg_pos, gross_fi, wg_pos)
    alloc_den = If(eff_gross > 0, eff_gross, 1)
    raw_alloc, alloc_constraints = _round_div_rel(ded_l * gross_fi, alloc_den, mode, alloc_ratio_vars)
    alloc_active = And(ded_l > 0, gross_fi > 0, eff_gross > 0)
    alloc_ded = If(alloc_active, _min2(ded_l, raw_alloc), IntVal(0)) if allocate_deduction else IntVal(0)
    ti_pos = _max0(worldwide_ti)
    if qdcg is None:
        qdcg_applied = BoolVal(False)
        foreign_qdcg = IntVal(0)
        adj_fi = fi_l
        adj_ti = ti_pos
    else:
        uncapped_foreign_qdcg = _line_nonneg(_max0(qdcg["foreignQdcg"]), mode)
        foreign_qdcg = _min2(uncapped_foreign_qdcg, fi_l)
        stacking_base = _min2(ti_pos, _max0(qdcg["stackingBase"])) if "stackingBase" in qdcg else ti_pos
        top_rate = qdcg.get("topRate", 37)
        raw_ww25 = _max0(qdcg.get("worldwide25", IntVal(0)))
        raw_ww28 = _max0(qdcg.get("worldwide28", IntVal(0)))
        ww_25 = _min2(stacking_base, raw_ww25) if scale_rate_25_28 else IntVal(0)
        if scale_rate_25_28 and (not zero_ww28_at_amt or top_rate != 28):
            ww_28 = _min2(stacking_base - ww_25, raw_ww28)
        else:
            ww_28 = IntVal(0)
        ww_pref = _min2(stacking_base - ww_25 - ww_28, _max0(qdcg["worldwideNcg"]))
        total_ww_pref = ww_pref + ww_25 + ww_28
        stack_ord = stacking_base - total_ww_pref
        ww_non_pref = ti_pos - total_ww_pref
        l1 = qdcg["l1"]
        l2 = qdcg["l2"]
        rate_base = qdcg.get("rateBase", stack_ord)
        ww_15 = _max0(_min2(rate_base + ww_pref, l2) - If(rate_base > l1, rate_base, l1))
        ww_20 = _max0(rate_base + ww_pref - If(rate_base > l2, rate_base, l2))
        # Form 6251 lines 30 and 33 replace the recomputed groups on the AMT Form 1116.
        ww_15, ww_20 = qdcg.get("line30", ww_15), qdcg.get("line33", ww_20)
        exc_qdcg = uncapped_foreign_qdcg if use_uncapped_qdcg_for_exception else foreign_qdcg
        # Return-level verdict when the caller knows it; else the direct-calculator proxy.
        exc = qdcg.get("exception", And(ww_20 == 0, exc_qdcg < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS))
        if "amtCeiling" in qdcg:
            exc = And(exc, stack_ord <= qdcg["amtCeiling"])
        must_adjust = qdcg.get("mustAdjust", BoolVal(True))
        qdcg_applied = And(must_adjust, total_ww_pref > 0, Not(exc)) if enforce_qdcg_exception else And(must_adjust, total_ww_pref > 0)
        f20 = _min2(foreign_qdcg, ww_20)
        f15 = _min2(foreign_qdcg - f20, ww_15)
        f_ord = fi_l - foreign_qdcg

        def _scale_pref(amount, pct):
            return _round_nonneg(amount * pct, top_rate, mode)

        scaled_fi = _min2(fi_l, f_ord + _scale_pref(f15, 15) + _scale_pref(f20, 20))
        scaled_ti = _min2(
            ti_pos,
            ww_non_pref + _scale_pref(ww_15, 15) + _scale_pref(ww_20, 20) + _scale_pref(ww_25, 25) + _scale_pref(ww_28, 28),
        )
        adj_fi = If(qdcg_applied, scaled_fi, fi_l) if scale_qdcg_numerator else fi_l
        adj_ti = If(And(qdcg_applied, qdcg.get("adjustLine18", True)), scaled_ti, ti_pos) if scale_qdcg_denominator else ti_pos
    tot_gross_in = IntVal(0) if total_gross_foreign is None else _line_nonneg(_max0(total_gross_foreign), mode)
    tot_gross_fi = If(tot_gross_in > gross_fi, tot_gross_in, gross_fi)
    above_de_minimis = tot_gross_fi > FORM_1116_INTEREST_DE_MINIMIS_CENTS
    mort_l = _line_nonneg(_max0(home_mortgage_interest), mode)
    raw_4a, l4a_constraints = _round_div_rel(mort_l * gross_fi, alloc_den, mode, line4a_ratio_vars)
    line_4a = If(And(above_de_minimis, mort_l > 0, gross_fi > 0, eff_gross > 0), _min2(mort_l, raw_4a), IntVal(0))
    inv_l = _line_nonneg(_max0(investment_interest), mode)
    fa_pos = _max0(foreign_assets)
    wa_pos = _max0(worldwide_assets)
    eff_wa = If(wa_pos > 0, If(fa_pos > wa_pos, fa_pos, wa_pos), IntVal(0))
    wa_den = If(eff_wa > 0, eff_wa, 1)
    raw_4b, l4b_constraints = _round_div_rel(inv_l * fa_pos, wa_den, mode, line4b_ratio_vars)
    line_4b = If(And(above_de_minimis, inv_l > 0, fa_pos > 0, eff_wa > 0), _min2(inv_l, raw_4b), IntVal(0))
    base_net = adj_fi - alloc_ded if related_expenses is None or not subtract_line_2 else adj_fi - exp_l - alloc_ded
    net_fi = _max0(base_net - line_4a - line_4b if subtract_line_4 else base_net)
    reg_pos = _max0(regular_tax)
    capped_fi = _min2(net_fi, adj_ti) if cap_ratio_one else net_fi
    active = And(adj_ti > 0, reg_pos > 0, capped_fi > 0)
    den = If(adj_ti > 0, adj_ti, 1)
    raw_lim, lim_constraints = _round_div_rel(reg_pos * capped_fi, den, mode, ratio_vars)
    ratio_constraints = And(alloc_constraints, l4a_constraints, l4b_constraints, lim_constraints)
    bounded_lim = _min2(reg_pos, raw_lim) if cap_ratio_one else raw_lim
    limitation = If(active, bounded_lim, IntVal(0) if clamp_nonpos_ti else If(worldwide_ti <= 0, reg_pos, IntVal(0)))
    allowed = _min2(total_avail_tax, limitation) if cap_by_limit else total_avail_tax
    carryforward = total_avail_tax - allowed
    return {
        "allocConstraints": alloc_constraints,
        "limConstraints": lim_constraints,
        "ratioConstraints": ratio_constraints,
        "foreignTaxPaidCents": paid_l,
        "priorCarryforwardCents": prior_cf_l,
        "foreignPassiveIncomeCents": fi_l,
        "relatedExpensesCents": exp_l,
        "grossForeignIncomeCents": gross_fi,
        "worldwideGrossIncomeCents": eff_gross,
        "line3aDeductionCents": ded_l,
        "allocatedDeductionCents": alloc_ded,
        "line4aInterestCents": line_4a,
        "line4bInterestCents": line_4b,
        "netForeignPassiveIncomeCents": net_fi,
        "worldwideTaxableIncomeCents": ti_pos,
        "regularTaxCents": reg_pos,
        "limitationCents": limitation,
        "allowedCreditCents": allowed,
        "carryforwardOutCents": carryforward,
        "qdcgAdjustmentApplied": qdcg_applied,
        "foreignQdcgCents": foreign_qdcg,
        "adjustedForeignPassiveIncomeCents": adj_fi,
        "adjustedWorldwideTaxableIncomeCents": adj_ti,
    }


FORM_1116_OUTPUT_KEYS = (
    "foreignTaxPaidCents",
    "priorCarryforwardCents",
    "foreignPassiveIncomeCents",
    "relatedExpensesCents",
    "grossForeignIncomeCents",
    "worldwideGrossIncomeCents",
    "line3aDeductionCents",
    "allocatedDeductionCents",
    "line4aInterestCents",
    "line4bInterestCents",
    "netForeignPassiveIncomeCents",
    "worldwideTaxableIncomeCents",
    "regularTaxCents",
    "limitationCents",
    "allowedCreditCents",
    "carryforwardOutCents",
    "qdcgAdjustmentApplied",
    "foreignQdcgCents",
    "adjustedForeignPassiveIncomeCents",
    "adjustedWorldwideTaxableIncomeCents",
)


def form_1116_expected(case: dict) -> dict:
    raw_qdcg = case.get("qdcg")
    qdcg_arg = (
        {
            "foreignQdcg": IntVal(raw_qdcg["foreignQdcgCents"]),
            "worldwideNcg": IntVal(raw_qdcg["worldwideNetCapitalGainCents"]),
            "l1": IntVal(raw_qdcg["l1"]),
            "l2": IntVal(raw_qdcg["l2"]),
            "topRate": raw_qdcg.get("topRatePercent", 37),
            **({"worldwide25": IntVal(raw_qdcg["worldwide25Cents"])} if "worldwide25Cents" in raw_qdcg else {}),
            **({"worldwide28": IntVal(raw_qdcg["worldwide28Cents"])} if "worldwide28Cents" in raw_qdcg else {}),
            **({"stackingBase": IntVal(raw_qdcg["stackingBaseCents"])} if "stackingBaseCents" in raw_qdcg else {}),
        }
        if raw_qdcg is not None
        else None
    )
    res = form_1116_model(
        IntVal(case["paid"]),
        IntVal(case["foreignPassive"]),
        IntVal(case["worldwideTi"]),
        IntVal(case["regularTax"]),
        case["mode"],
        prior_carryforward=IntVal(case.get("priorCarryforward", 0)),
        worldwide_gross=IntVal(case.get("worldwideGross", 0)),
        deduction=IntVal(case.get("deduction", 0)),
        related_expenses=IntVal(case.get("relatedExpenses", 0)),
        gross_foreign=IntVal(case.get("grossForeign", 0)),
        home_mortgage_interest=IntVal(case.get("homeMortgageInterest", 0)),
        investment_interest=IntVal(case.get("investmentInterest", 0)),
        total_gross_foreign=IntVal(case["totalGrossForeign"]) if "totalGrossForeign" in case else None,
        foreign_assets=IntVal(case.get("foreignAssets", 0)),
        worldwide_assets=IntVal(case.get("worldwideAssets", 0)),
        qdcg=qdcg_arg,
    )
    return concrete_values({k: res[k] for k in FORM_1116_OUTPUT_KEYS})


def prove_form_1116(prove, expect_counterexample) -> None:
    paid, prior_cf, fi, wg, ded, ti, reg, reg_d, fi_d0, fi_d1, ded_d = Ints(
        "paid1116 pcf1116 fi1116 wg1116 ded1116 ti1116 reg1116 regd1116 fid01116 fid11116 dedd1116"
    )
    qa0, ra0, qa1, ra1, qa2, ra2 = Ints("qa01116 ra01116 qa11116 ra11116 qa21116 ra21116")
    q0, r0, q1, r1, q2, r2 = Ints("q01116 r01116 q11116 r11116 q21116 r21116")
    domain = And(paid >= 0, prior_cf >= 0, fi >= 0, wg >= 0, ded >= 0, reg >= 0)
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        live = form_1116_model(
            paid, fi, ti, reg, mode, prior_carryforward=prior_cf, worldwide_gross=wg, deduction=ded,
            alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
        )
        total_avail = live["foreignTaxPaidCents"] + live["priorCarryforwardCents"]
        prove(
            f"form-1116 {mode} passive FTC deduction allocation, limitation bounds, zero-income clamp, and carryforward conservation",
            [domain, live["ratioConstraints"], Not(And(
                live["allocatedDeductionCents"] >= 0,
                live["allocatedDeductionCents"] <= _line_nonneg(ded, mode),
                live["netForeignPassiveIncomeCents"] >= 0,
                live["netForeignPassiveIncomeCents"] <= live["foreignPassiveIncomeCents"],
                live["netForeignPassiveIncomeCents"] == _max0(live["foreignPassiveIncomeCents"] - live["allocatedDeductionCents"]),
                Implies(ded == 0, live["allocatedDeductionCents"] == 0),
                live["limitationCents"] >= 0,
                live["limitationCents"] <= live["regularTaxCents"],
                live["allowedCreditCents"] >= 0,
                live["allowedCreditCents"] <= total_avail,
                live["allowedCreditCents"] <= live["limitationCents"],
                live["allowedCreditCents"] <= live["regularTaxCents"],
                live["carryforwardOutCents"] >= 0,
                live["allowedCreditCents"] + live["carryforwardOutCents"] == total_avail,
                Implies(ti <= 0, And(
                    live["limitationCents"] == 0,
                    live["allowedCreditCents"] == 0,
                    live["carryforwardOutCents"] == total_avail,
                )),
                Implies(live["netForeignPassiveIncomeCents"] == 0, And(
                    live["limitationCents"] == 0,
                    live["allowedCreditCents"] == 0,
                    live["carryforwardOutCents"] == total_avail,
                )),
                Implies(reg == 0, And(
                    live["limitationCents"] == 0,
                    live["allowedCreditCents"] == 0,
                    live["carryforwardOutCents"] == total_avail,
                )),
            ))],
        )
        full_ratio = form_1116_model(
            paid, unit * fi_d0, ti, unit * reg_d, mode, worldwide_gross=wg, deduction=unit * ded_d,
            alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
        )
        prove(
            f"form-1116 {mode} full net foreign-ratio caps limitation at regular tax",
            [paid >= 0, fi_d0 >= 0, wg >= 0, ded_d >= 0, reg_d > 0, ti > 0,
             full_ratio["netForeignPassiveIncomeCents"] >= ti, full_ratio["ratioConstraints"],
             Not(full_ratio["limitationCents"] == unit * reg_d)],
        )
        m_base = form_1116_model(
            paid, unit * fi_d0, ti, reg, mode, worldwide_gross=wg, deduction=unit * ded_d,
            alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
        )
        m_more_fi = form_1116_model(
            paid, unit * (fi_d0 + 1), ti, reg, mode, worldwide_gross=wg, deduction=unit * ded_d,
            alloc_ratio_vars=(qa1, ra1), ratio_vars=(q1, r1),
        )
        subs = [
            (_line_nonneg(unit * fi_d0, mode), unit * fi_d0),
            (_line_nonneg(unit * (fi_d0 + 1), mode), unit * (fi_d0 + 1)),
            (_line_nonneg(_max0(unit * ded_d), mode), unit * ded_d),
        ]
        c0 = substitute(m_base["allocConstraints"], *subs)
        c1 = substitute(m_more_fi["allocConstraints"], *subs)
        net_step_ok = substitute(m_more_fi["netForeignPassiveIncomeCents"] >= m_base["netForeignPassiveIncomeCents"], *subs)
        l1 = Implies(And(wg >= unit * (fi_d0 + 1), unit * ded_d <= wg), qa1 <= qa0 + 1)
        l2 = Implies(And(wg > unit * fi_d0, unit * ded_d > wg), qa0 >= fi_d0)
        l3 = Implies(And(wg <= unit * fi_d0, fi_d0 > 0), And(qa0 == ded_d, qa1 == ded_d))
        l4 = Implies(And(wg > unit * fi_d0, wg < unit * (fi_d0 + 1), unit * ded_d <= wg), And(qa1 == ded_d, qa0 + 1 >= ded_d))
        prove(f"form-1116 {mode} allocation step bound (wg >= next, ded <= wg)", [wg >= 0, ded_d >= 0, fi_d0 >= 0, c0, c1, Not(l1)])
        prove(f"form-1116 {mode} allocation zero-floor bound (ded > wg)", [wg >= 0, ded_d >= 0, fi_d0 >= 0, c0, Not(l2)])
        prove(f"form-1116 {mode} allocation saturation bound (wg <= fi)", [wg >= 0, ded_d >= 0, fi_d0 >= 0, c0, c1, Not(l3)])
        prove(f"form-1116 {mode} allocation boundary step bound (fi < wg < next)", [wg >= 0, ded_d >= 0, fi_d0 >= 0, c0, c1, Not(l4)])
        prove(
            f"form-1116 {mode} Line 17 net foreign passive income step monotonicity with deduction allocation",
            [wg >= 0, ded_d >= 0, fi_d0 >= 0, l1, l2, l3, l4, Not(net_step_ok)],
        )
        m_lim_base = form_1116_model(
            paid, unit * fi_d0, ti, reg, mode, worldwide_gross=IntVal(0), deduction=IntVal(0),
            ratio_vars=(q0, r0),
        )
        m_lim_more = form_1116_model(
            paid, unit * fi_d1, ti, reg, mode, worldwide_gross=IntVal(0), deduction=IntVal(0),
            ratio_vars=(q1, r1),
        )
        m_more_paid = form_1116_model(
            paid + 1, unit * fi_d0, ti, reg, mode, worldwide_gross=IntVal(0), deduction=IntVal(0),
            ratio_vars=(q2, r2),
        )
        prove(
            f"form-1116 {mode} limitation and credit monotonicity in net foreign passive income and foreign tax paid",
            [paid >= 0, reg >= 0, fi_d0 >= 0, fi_d1 >= fi_d0,
             m_lim_base["ratioConstraints"], m_lim_more["ratioConstraints"], m_more_paid["ratioConstraints"],
             Not(And(
                 m_lim_more["limitationCents"] >= m_lim_base["limitationCents"],
                 m_lim_more["allowedCreditCents"] >= m_lim_base["allowedCreditCents"],
                 m_lim_more["carryforwardOutCents"] <= m_lim_base["carryforwardOutCents"],
                 m_more_paid["allowedCreditCents"] >= m_lim_base["allowedCreditCents"],
                 m_more_paid["carryforwardOutCents"] >= m_lim_base["carryforwardOutCents"],
             ))],
        )

    no_ded_alloc = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), allocate_deduction=False,
    )
    expect_counterexample(
        "form-1116 feeding gross foreign passive income into Line 17 without allocating standard/itemized deduction",
        [domain, fi > 0, ded > 0, wg >= fi, no_ded_alloc["ratioConstraints"],
         Not(no_ded_alloc["netForeignPassiveIncomeCents"] < fi)],
    )
    uncapped_ratio = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), cap_ratio_one=False,
    )
    expect_counterexample(
        "form-1116 without 1.0 ratio cap when net foreign passive income exceeds worldwide taxable income",
        [domain, ti > 0, uncapped_ratio["ratioConstraints"], Not(uncapped_ratio["limitationCents"] <= uncapped_ratio["regularTaxCents"])],
    )
    no_ti_clamp = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), clamp_nonpos_ti=False,
    )
    expect_counterexample(
        "form-1116 without non-positive worldwide taxable income clamp",
        [domain, ti <= 0, no_ti_clamp["ratioConstraints"], Not(no_ti_clamp["limitationCents"] == 0)],
    )
    uncapped_credit = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), cap_by_limit=False,
    )
    expect_counterexample(
        "form-1116 without limitation cap on allowed foreign tax credit",
        [domain, uncapped_credit["ratioConstraints"], Not(uncapped_credit["allowedCreditCents"] <= uncapped_credit["limitationCents"])],
    )
    mort, inv, fa, wa = Ints("mort1116 inv1116 fa1116 wa1116")
    q4a, r4a, q4b, r4b = Ints("q4a1116 r4a1116 q4b1116 r4b1116")
    int_domain = And(domain, mort >= 0, inv >= 0, fa >= 0, wa >= 0)
    with_int = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded, home_mortgage_interest=mort,
        investment_interest=inv, foreign_assets=fa, worldwide_assets=wa,
        alloc_ratio_vars=(qa0, ra0), line4a_ratio_vars=(q4a, r4a), line4b_ratio_vars=(q4b, r4b), ratio_vars=(q0, r0),
    )
    prove(
        "form-1116 Line 4a and Line 4b interest bounds, $5,000 de minimis exemption, and net income subtraction",
        [int_domain, with_int["ratioConstraints"], Not(And(
            with_int["line4aInterestCents"] >= 0, with_int["line4aInterestCents"] <= mort,
            with_int["line4bInterestCents"] >= 0, with_int["line4bInterestCents"] <= inv,
            with_int["netForeignPassiveIncomeCents"] >= 0,
            with_int["netForeignPassiveIncomeCents"] == _max0(
                fi - with_int["allocatedDeductionCents"] - with_int["line4aInterestCents"] - with_int["line4bInterestCents"],
            ),
            Implies(fi <= FORM_1116_INTEREST_DE_MINIMIS_CENTS, And(
                with_int["line4aInterestCents"] == 0, with_int["line4bInterestCents"] == 0,
            )),
        ))],
    )
    no_line4 = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded, home_mortgage_interest=mort,
        investment_interest=inv, foreign_assets=fa, worldwide_assets=wa,
        alloc_ratio_vars=(qa0, ra0), line4a_ratio_vars=(q4a, r4a), line4b_ratio_vars=(q4b, r4b), ratio_vars=(q0, r0),
        subtract_line_4=False,
    )
    expect_counterexample(
        "form-1116 omitting Lines 4a and 4b interest subtraction overstates net foreign income",
        [int_domain, fi > FORM_1116_INTEREST_DE_MINIMIS_CENTS, mort > 0, wg >= fi, no_line4["ratioConstraints"],
         Not(no_line4["netForeignPassiveIncomeCents"] < fi)],
    )

    prove_form_1116_qdcg_and_rate_groups(prove, expect_counterexample, form_1116_model)
