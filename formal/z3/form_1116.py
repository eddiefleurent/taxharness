"""Z3 proofs and concrete evaluator for Form 1116 passive Foreign Tax Credit."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or, substitute

from common import (
    ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_div_rel, _round_nonneg, concrete_values,
)

FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS = 2_000_000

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
    qdcg: dict | None = None,
    alloc_ratio_vars=None,
    ratio_vars=None,
    allocate_deduction: bool = True,
    subtract_line_2: bool = True,
    cap_ratio_one: bool = True,
    clamp_nonpos_ti: bool = True,
    cap_by_limit: bool = True,
    enforce_qdcg_exception: bool = True,
    use_uncapped_qdcg_for_exception: bool = True,
    scale_qdcg_numerator: bool = True,
    scale_qdcg_denominator: bool = True,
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
        ww_pref = _min2(stacking_base, _max0(qdcg["worldwideNcg"]))
        stack_ord = stacking_base - ww_pref
        ww_non_pref = ti_pos - ww_pref
        l1 = qdcg["l1"]
        l2 = qdcg["l2"]
        rate_base = qdcg.get("rateBase", stack_ord)
        ww_15 = _max0(_min2(rate_base + ww_pref, l2) - If(rate_base > l1, rate_base, l1))
        ww_20 = _max0(rate_base + ww_pref - If(rate_base > l2, rate_base, l2))
        exc_qdcg = uncapped_foreign_qdcg if use_uncapped_qdcg_for_exception else foreign_qdcg
        # Return-level verdict when the caller knows it; else the direct-calculator proxy.
        exc = qdcg.get("exception", And(ww_20 == 0, exc_qdcg < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS))
        must_adjust = qdcg.get("mustAdjust", BoolVal(True))
        qdcg_applied = And(must_adjust, ww_pref > 0, Not(exc)) if enforce_qdcg_exception else And(must_adjust, ww_pref > 0)
        f20 = _min2(foreign_qdcg, ww_20)
        f15 = _min2(foreign_qdcg - f20, ww_15)
        f_ord = fi_l - foreign_qdcg
        top_rate = qdcg.get("topRate", 37)

        def _scale_pref(amount, pct):
            return _round_nonneg(amount * pct, top_rate, mode)

        scaled_fi = _min2(fi_l, f_ord + _scale_pref(f15, 15) + _scale_pref(f20, 20))
        scaled_ti = _min2(ti_pos, ww_non_pref + _scale_pref(ww_15, 15) + _scale_pref(ww_20, 20))
        adj_fi = If(qdcg_applied, scaled_fi, fi_l) if scale_qdcg_numerator else fi_l
        adj_ti = If(And(qdcg_applied, qdcg.get("adjustLine18", True)), scaled_ti, ti_pos) if scale_qdcg_denominator else ti_pos
    net_fi = _max0(adj_fi - alloc_ded if related_expenses is None or not subtract_line_2 else adj_fi - exp_l - alloc_ded)
    reg_pos = _max0(regular_tax)
    capped_fi = _min2(net_fi, adj_ti) if cap_ratio_one else net_fi
    active = And(adj_ti > 0, reg_pos > 0, capped_fi > 0)
    den = If(adj_ti > 0, adj_ti, 1)
    raw_lim, lim_constraints = _round_div_rel(reg_pos * capped_fi, den, mode, ratio_vars)
    ratio_constraints = And(alloc_constraints, lim_constraints)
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

    fqdcg, ww_ncg, l1, l2 = Ints("fqdcg1116 wwncg1116 l11116 l21116")
    qdcg_spec = {"foreignQdcg": fqdcg, "worldwideNcg": ww_ncg, "l1": l1, "l2": l2}
    qdcg_domain = And(domain, fqdcg >= 0, ww_ncg >= 0, l1 > 0, l2 > l1)
    for mode in ROUNDING_MODES:
        uncapped_fq = _line_nonneg(fqdcg, mode)
        ww_pref = _min2(_max0(ti), ww_ncg)
        ww_ord = _max0(ti) - ww_pref
        ww_20 = _max0(_max0(ti) - If(ww_ord > l2, ww_ord, l2))
        by_rate = {}
        for top_rate in (37, 28):
            qm = form_1116_model(
                paid, fi, ti, reg, mode, worldwide_gross=wg, deduction=ded,
                qdcg={**qdcg_spec, "topRate": top_rate}, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
            )
            by_rate[top_rate] = qm
            prove(
                f"form-1116 {mode} QDCG adjustment exception (uncapped) and exact 0/{top_rate}-15/{top_rate}-20/{top_rate} bounds",
                [qdcg_domain, qm["ratioConstraints"], Not(And(
                    qm["adjustedForeignPassiveIncomeCents"] >= 0,
                    qm["adjustedForeignPassiveIncomeCents"] <= qm["foreignPassiveIncomeCents"],
                    qm["adjustedWorldwideTaxableIncomeCents"] >= 0,
                    qm["adjustedWorldwideTaxableIncomeCents"] <= qm["worldwideTaxableIncomeCents"],
                    Implies(And(ww_20 == 0, uncapped_fq < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS), And(
                        Not(qm["qdcgAdjustmentApplied"]),
                        qm["adjustedForeignPassiveIncomeCents"] == qm["foreignPassiveIncomeCents"],
                        qm["adjustedWorldwideTaxableIncomeCents"] == qm["worldwideTaxableIncomeCents"],
                    )),
                    Implies(And(ww_pref > 0, Or(ww_20 > 0, uncapped_fq >= FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS)),
                            qm["qdcgAdjustmentApplied"]),
                    qm["limitationCents"] >= 0,
                    qm["limitationCents"] <= qm["regularTaxCents"],
                    qm["allowedCreditCents"] + qm["carryforwardOutCents"] == qm["foreignTaxPaidCents"] + qm["priorCarryforwardCents"],
                ))],
            )
    capped_exc = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg=qdcg_spec, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), use_uncapped_qdcg_for_exception=False,
    )
    expect_counterexample(
        "form-1116 checking $20,000 QDCG exception against capped foreignQdcg instead of uncapped foreignQdcg",
        [qdcg_domain, fi == 1_500_000, fqdcg == 2_500_000, ww_ncg == 2_500_000, ti == 10_000_000, l1 == 4_835_000, l2 == 53_340_000,
         capped_exc["ratioConstraints"], Not(capped_exc["qdcgAdjustmentApplied"])],
    )
    no_exc = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg=qdcg_spec, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), enforce_qdcg_exception=False,
    )
    ww_pref_e = _min2(_max0(ti), ww_ncg)
    ww_ord_e = _max0(ti) - ww_pref_e
    ww_20_e = _max0(_max0(ti) - If(ww_ord_e > l2, ww_ord_e, l2))
    expect_counterexample(
        "form-1116 ignoring the $20,000 QDCG adjustment exception",
        [qdcg_domain, ww_20_e == 0, no_exc["foreignQdcgCents"] < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
         no_exc["ratioConstraints"], no_exc["qdcgAdjustmentApplied"]],
    )
    no_num_scale = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg=qdcg_spec, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), scale_qdcg_numerator=False,
    )
    expect_counterexample(
        "form-1116 scaling Line 18 denominator without scaling Line 1a foreign QDCG numerator",
        [qdcg_domain, ti <= l1, ww_ncg >= fi, fqdcg == fi, fi >= FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
         no_num_scale["ratioConstraints"], no_num_scale["adjustedForeignPassiveIncomeCents"] != 0],
    )
    no_den_scale = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg=qdcg_spec, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), scale_qdcg_denominator=False,
    )
    expect_counterexample(
        "form-1116 scaling foreign QDCG numerator without scaling Line 18 worldwide taxable income",
        [qdcg_domain, ti > 0, ti <= l1, ww_ncg == ti, fqdcg >= FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
         no_den_scale["ratioConstraints"], no_den_scale["adjustedWorldwideTaxableIncomeCents"] != 0],
    )
