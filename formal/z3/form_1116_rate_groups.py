"""Z3 proofs for Form 1116 regular 25%/28% rate groups and QDCG scaling."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2

FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS = 2_000_000


def resolve_regular_form_1116_rate_groups_model(
    line18,
    net_capital_gain,
    unrecaptured_s1250,
    rate28_gain,
    schedule_d_line10,
    ceiling24,
):
    ncg = _max0(net_capital_gain)
    taxable = _max0(line18)
    rate_gain_cap = _min2(ncg, _max0(schedule_d_line10))
    s1250 = _min2(rate_gain_cap, _max0(unrecaptured_s1250))
    rate28 = _min2(rate_gain_cap - s1250, _max0(rate28_gain))
    adj_ncg = ncg - s1250 - rate28
    zft = _min2(taxable, adj_ncg)
    ord_ti = _max0(taxable - ncg)
    ti_minus_ltcg = taxable - zft
    cap24 = _min2(ceiling24, ti_minus_ltcg)
    ord_base = If(ord_ti > cap24, ord_ti, cap24)
    absorbed = ncg + ord_base - taxable
    ww25_calc = _max0(s1250 - absorbed)
    ww28_calc = _max0(taxable - ord_base - zft - ww25_calc)

    no_extra = And(unrecaptured_s1250 <= 0, rate28_gain <= 0)
    ww_ncg = If(ncg <= 0, IntVal(0), If(no_extra, ncg, zft))
    ww25 = If(Or(ncg <= 0, no_extra), IntVal(0), ww25_calc)
    ww28 = If(Or(ncg <= 0, no_extra), IntVal(0), ww28_calc)
    return {
        "worldwideNetCapitalGainCents": ww_ncg,
        "worldwide25Cents": ww25,
        "worldwide28Cents": ww28,
    }


def prove_form_1116_qdcg_and_rate_groups(prove, expect_counterexample, form_1116_model) -> None:
    line18, ncg, s1250, r28, sd10, ceil24 = Ints("rgL18 rgNcg rg1250 rg28 rgSd10 rgC24")
    rg = resolve_regular_form_1116_rate_groups_model(line18, ncg, s1250, r28, sd10, ceil24)
    has_extra = Or(s1250 > 0, r28 > 0)
    prove(
        "form-1116 resolveRegularForm1116RateGroups non-negativity, partition cap, and 25%/28% bounds",
        [
            ceil24 >= 0,
            Not(And(
                rg["worldwideNetCapitalGainCents"] >= 0,
                rg["worldwide25Cents"] >= 0,
                rg["worldwide28Cents"] >= 0,
                Implies(ncg <= 0, And(
                    rg["worldwideNetCapitalGainCents"] == 0,
                    rg["worldwide25Cents"] == 0,
                    rg["worldwide28Cents"] == 0,
                )),
                Implies(And(ncg > 0, Not(has_extra)), And(
                    rg["worldwideNetCapitalGainCents"] == ncg,
                    rg["worldwide25Cents"] == 0,
                    rg["worldwide28Cents"] == 0,
                )),
                Implies(And(ncg > 0, has_extra), And(
                    rg["worldwideNetCapitalGainCents"] + rg["worldwide25Cents"] + rg["worldwide28Cents"] <= _max0(line18),
                    rg["worldwide25Cents"] <= _max0(s1250),
                    rg["worldwide28Cents"] <= _max0(r28),
                )),
            )),
        ],
    )

    paid, fi, wg, ded, ti, reg = Ints("qPaid1116 qFi1116 qWg1116 qDed1116 qTi1116 qReg1116")
    qa0, ra0, q0, r0 = Ints("qQa01116 qRa01116 qQ01116 qR01116")
    fqdcg, ww_ncg, ww_25, ww_28, l1, l2 = Ints("fqdcg1116 wwncg1116 ww251116 ww281116 l11116 l21116")
    domain = And(paid >= 0, fi >= 0, wg >= 0, ded >= 0, reg >= 0)
    qdcg_spec = {"foreignQdcg": fqdcg, "worldwideNcg": ww_ncg, "l1": l1, "l2": l2}
    qdcg_domain = And(domain, fqdcg >= 0, ww_ncg >= 0, ww_25 >= 0, ww_28 >= 0, l1 > 0, l2 > l1)

    for mode in ROUNDING_MODES:
        uncapped_fq = _line_nonneg(fqdcg, mode)
        ww_pref = _min2(_max0(ti), ww_ncg)
        ww_ord = _max0(ti) - ww_pref
        ww_20 = _max0(_max0(ti) - If(ww_ord > l2, ww_ord, l2))
        for top_rate in (37, 28):
            qm = form_1116_model(
                paid, fi, ti, reg, mode, worldwide_gross=wg, deduction=ded,
                qdcg={**qdcg_spec, "topRate": top_rate}, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
            )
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

            rg_spec = {**qdcg_spec, "worldwide25": ww_25, "worldwide28": ww_28, "topRate": top_rate}
            rg_m = form_1116_model(
                paid, fi, ti, reg, mode, worldwide_gross=wg, deduction=ded,
                qdcg=rg_spec, alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
            )
            prove(
                f"form-1116 {mode} 25%/28% rate-group scaling bounds (topRate={top_rate})",
                [qdcg_domain, rg_m["ratioConstraints"], Not(And(
                    rg_m["adjustedWorldwideTaxableIncomeCents"] >= 0,
                    rg_m["adjustedWorldwideTaxableIncomeCents"] <= rg_m["worldwideTaxableIncomeCents"],
                    rg_m["limitationCents"] >= 0,
                    rg_m["limitationCents"] <= rg_m["regularTaxCents"],
                ))],
            )

    qa1, ra1, q1, r1 = Ints("qQa11116 qRa11116 qQ11116 qR11116")
    amt_no_ww28 = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg={**qdcg_spec, "worldwide25": IntVal(0), "worldwide28": ww_28, "topRate": 28},
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
    )
    amt_zero_ww28 = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg={**qdcg_spec, "worldwide25": IntVal(0), "worldwide28": IntVal(0), "topRate": 28},
        alloc_ratio_vars=(qa1, ra1), ratio_vars=(q1, r1),
    )
    prove(
        "form-1116 AMT topRate=28 zeroes worldwide28Cents identically to worldwide28=0",
        [qdcg_domain, amt_no_ww28["ratioConstraints"], amt_zero_ww28["ratioConstraints"],
         Not(amt_no_ww28["adjustedWorldwideTaxableIncomeCents"] == amt_zero_ww28["adjustedWorldwideTaxableIncomeCents"])],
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
    no_25_28_scale = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg={**qdcg_spec, "worldwide25": ww_25, "worldwide28": ww_28, "topRate": 37},
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), scale_rate_25_28=False,
    )
    expect_counterexample(
        "form-1116 ignoring 25%/28% rate-group scaling on Line 18 worldwide taxable income",
        [qdcg_domain, ti == 20_000_000, ww_ncg == 0, ww_25 == 2_000_000, ww_28 == 1_000_000,
         fqdcg == FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
         no_25_28_scale["ratioConstraints"], no_25_28_scale["adjustedWorldwideTaxableIncomeCents"] == ti],
    )
    bad_amt_28 = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded,
        qdcg={**qdcg_spec, "worldwide25": IntVal(0), "worldwide28": ww_28, "topRate": 28},
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), zero_ww28_at_amt=False,
    )
    expect_counterexample(
        "form-1116 failing to zero worldwide28Cents when AMT topRate=28",
        [qdcg_domain, ti == 10_000_000, ww_ncg == 5_000_000, ww_28 == 6_000_000,
         fqdcg == FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS, l1 == 4_835_000, l2 == 53_340_000,
         bad_amt_28["ratioConstraints"], amt_zero_ww28["ratioConstraints"],
         bad_amt_28["adjustedWorldwideTaxableIncomeCents"] != amt_zero_ww28["adjustedWorldwideTaxableIncomeCents"]],
    )
