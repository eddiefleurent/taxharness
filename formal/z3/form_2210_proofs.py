"""Extracted helpers for form_2210."""

from __future__ import annotations

from z3 import And, Implies, Int, Ints, IntVal, Not
from common import ROUNDING_MODES, _line_nonneg, _round_nonneg

from form_2210 import FORM_2210_DE_MINIMIS_CENTS, form_2210_installments_model, form_2210_model, form_2210_schedule_ai_model


def prove_form_2210(prove, expect_counterexample) -> None:
    total_tax, actc, other_ref, excess_ss, prior_tax, prior_agi, withheld, estimated = Ints(
        "tt2210 actc2210 oref2210 ess2210 pt2210 pagi2210 wh2210 est2210"
    )
    domain = And(
        total_tax >= 0, actc >= 0, other_ref >= 0, excess_ss >= 0,
        prior_tax >= 0, withheld >= 0, estimated >= 0,
    )

    for mode in ROUNDING_MODES:
        for label, threshold in (("general-150k", 15_000_000), ("mfs-75k", 7_500_000)):
            live = form_2210_model(
                total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(threshold), withheld, estimated, mode,
                other_refundable=other_ref,
            )
            prove(
                f"form-2210 {mode} {label} safe-harbor soundness (including negative prior AGI) and shortfall equivalence",
                [domain, Not(And(
                    live["shortfallCents"] >= 0,
                    live["safeHarborMet"] == (live["shortfallCents"] == 0),
                    Implies(live["taxAfterWithholdingCents"] < FORM_2210_DE_MINIMIS_CENTS, And(live["safeHarborMet"], live["shortfallCents"] == 0)),
                    Implies(live["totalPaidCents"] >= live["currentYearThresholdCents"], And(live["safeHarborMet"], live["shortfallCents"] == 0)),
                    Implies(live["totalPaidCents"] >= live["priorYearThresholdCents"], And(live["safeHarborMet"], live["shortfallCents"] == 0)),
                    Implies(live["priorYearAgiCents"] <= threshold, live["priorYearThresholdCents"] == live["priorYearTaxCents"]),
                    Implies(prior_agi <= 0, live["priorYearSafeHarborPercent"] == 100),
                    Implies(live["priorYearAgiCents"] > threshold, live["priorYearThresholdCents"] >= live["priorYearTaxCents"]),
                ))],
            )
            step_wh = form_2210_model(
                total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(threshold), withheld + 1, estimated, mode,
                other_refundable=other_ref,
            )
            step_est = form_2210_model(
                total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(threshold), withheld, estimated + 1, mode,
                other_refundable=other_ref,
            )
            prove(
                f"form-2210 {mode} {label} extra withholding or estimated payment never hurts safe harbor",
                [domain, Not(And(
                    Implies(live["safeHarborMet"], step_wh["safeHarborMet"]),
                    step_wh["shortfallCents"] <= live["shortfallCents"],
                    Implies(live["safeHarborMet"], step_est["safeHarborMet"]),
                    step_est["shortfallCents"] <= live["shortfallCents"],
                ))],
            )

        req_ann = Int("reqAnn2210")
        ai_q = Ints("ai12210 ai22210 ai32210 ai42210")
        est_q = Ints("est12210 est22210 est32210 est42210")
        wh_q = Ints("wh12210 wh22210 wh32210 wh42210")
        inst_dom = And(
            req_ann >= 0, excess_ss >= 0, excess_ss == _line_nonneg(excess_ss, mode),
            *[v >= 0 for v in (*ai_q, *est_q, *wh_q)],
            withheld == _line_nonneg(sum(wh_q), mode),
        )
        inst = form_2210_installments_model(req_ann, ai_q, est_q, wh_q, withheld, excess_ss, mode, use_ai=True, use_detailed_wh=True)
        q_checks = []
        for idx, q in enumerate(inst["installments"]):
            prev_req = IntVal(0) if idx == 0 else inst["installments"][idx - 1]["requiredToDate"]
            q_checks.extend([
                q["requiredCents"] >= 0,
                q["requiredToDate"] <= q["regularCum"],
                Implies(q["aiCum"] <= prev_req, q["requiredCents"] == 0),
                (q["underpaymentCents"] == 0) == (q["paidToDate"] >= q["requiredToDate"]),
            ])
        prove(
            f"form-2210 {mode} quarterly Schedule AI caps, withholding/payment conservation, and installment underpayment",
            [inst_dom, Not(And(
                sum(inst["withheldShares"]) == withheld + excess_ss,
                sum(q["paidCents"] for q in inst["installments"]) == withheld + excess_ss + sum(_line_nonneg(e, mode) for e in est_q),
                *q_checks,
            ))],
        )

        covered = form_2210_installments_model(req_ann, ai_q, est_q, wh_q, withheld, excess_ss, mode, use_ai=True, use_detailed_wh=False)
        cover_dom = And(req_ann >= 0, withheld >= 0, excess_ss >= 0, *[v >= 0 for v in (*ai_q, *est_q)])
        underpaid = Not(And(*[q["underpaymentCents"] == 0 for q in covered["installments"]]))
        prove(
            f"form-2210 {mode} withholding covering the required annual payment leaves no installment underpaid for any estimated payments",
            [cover_dom, withheld + excess_ss >= req_ann, underpaid],
        )
        expect_counterexample(
            f"form-2210 {mode} withholding below the required annual payment can leave an installment underpaid",
            [cover_dom, withheld + excess_ss < req_ann, underpaid],
        )

        alone = form_2210_installments_model(req_ann, ai_q, [IntVal(0)] * 4, wh_q, withheld, excess_ss, mode, use_ai=True, use_detailed_wh=True)
        alone_covered = And(*[q["underpaymentCents"] == 0 for q in alone["installments"]])
        detailed_underpaid = Not(And(*[q["underpaymentCents"] == 0 for q in inst["installments"]]))
        prove(
            f"form-2210 {mode} quarterly withholding covering every installment alone leaves none underpaid for any estimated payments",
            [inst_dom, alone_covered, detailed_underpaid],
        )
        expect_counterexample(
            f"form-2210 {mode} annual withholding coverage alone can leave a quarterly installment underpaid despite estimated payments",
            [inst_dom, withheld + excess_ss >= req_ann, sum(est_q) > 0, detailed_underpaid],
        )

    bad_agi = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, "cents",
        strict_agi=False,
    )
    expect_counterexample(
        "form-2210 using >= instead of > on $150k prior-year AGI threshold",
        [domain, prior_agi == 15_000_000, Not(bad_agi["priorYearThresholdCents"] == bad_agi["priorYearTaxCents"])],
    )
    bad_dm = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, "cents",
        strict_deminimis=False,
    )
    expect_counterexample(
        "form-2210 using <= instead of < on $1,000 de minimis threshold",
        [domain, bad_dm["taxAfterWithholdingCents"] == FORM_2210_DE_MINIMIS_CENTS, Not(Not(bad_dm["deMinimisExempt"]))],
    )
    bad_req = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, "cents",
        use_min_required=False,
    )
    expect_counterexample(
        "form-2210 using max instead of min for required annual payment",
        [domain, Not(bad_req["safeHarborMet"] == (bad_req["shortfallCents"] == 0))],
    )
    req_ann = Int("reqAnn2210")
    ai_q = Ints("ai12210 ai22210 ai32210 ai42210")
    est_q = Ints("est12210 est22210 est32210 est42210")
    wh_q = Ints("wh12210 wh22210 wh32210 wh42210")
    inst_dom_wd = And(
        req_ann >= 0, excess_ss >= 0, excess_ss == _line_nonneg(excess_ss, "wholeDollar"),
        *[v >= 0 for v in (*ai_q, *est_q, *wh_q)],
        withheld == _line_nonneg(sum(wh_q), "wholeDollar"),
    )
    no_residual = form_2210_installments_model(
        req_ann, ai_q, est_q, wh_q, withheld, excess_ss, "wholeDollar",
        use_detailed_wh=True, apply_wh_residual=False,
    )
    expect_counterexample(
        "form-2210 whole-dollar quarterly withholding without Q4 rounding residual",
        [inst_dom_wd, sum(no_residual["withheldShares"]) != withheld + excess_ss],
    )
    inst_dom_cents = And(
        req_ann >= 0, excess_ss >= 0,
        *[v >= 0 for v in (*ai_q, *est_q, *wh_q)],
        withheld == sum(wh_q),
    )
    late_credit = form_2210_installments_model(
        req_ann, ai_q, est_q, wh_q, withheld, excess_ss, "cents",
        use_ai=True, credit_late_payment=True,
    )
    expect_counterexample(
        "form-2210 crediting a Q2 estimated payment against Q1 breaks payment conservation",
        [inst_dom_cents, sum(q["paidCents"] for q in late_credit["installments"]) != withheld + excess_ss + sum(est_q)],
    )
    honest_q1 = form_2210_installments_model(
        req_ann, ai_q, est_q, wh_q, withheld, excess_ss, "cents",
        use_ai=True, credit_late_payment=False,
    )
    no_ai = form_2210_installments_model(
        req_ann, ai_q, est_q, wh_q, withheld, excess_ss, "cents",
        use_ai=False,
    )
    expect_counterexample(
        "form-2210 ignoring Schedule AI annualized installment cap",
        [inst_dom_cents, no_ai["installments"][0]["requiredCents"] > honest_q1["installments"][0]["aiCum"]],
    )

    spouse_pt, r_num = Ints("spt2210 rnum2210")
    box_e_dom = And(domain, spouse_pt >= 0, r_num >= 0, r_num <= 100)
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        j2s = form_2210_model(
            total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(7_500_000), withheld, estimated, mode,
            prior_is_joint=True, current_is_joint=False, alloc_ratio_num=r_num, alloc_ratio_den=IntVal(100),
        )
        j2s_comp = form_2210_model(
            total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(7_500_000), withheld, estimated, mode,
            prior_is_joint=True, current_is_joint=False, alloc_ratio_num=100 - r_num, alloc_ratio_den=IntVal(100),
        )
        s2j = form_2210_model(
            total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, mode,
            prior_is_joint=False, current_is_joint=True, spouse_prior_tax=spouse_pt,
        )
        raw_pt = _line_nonneg(prior_tax, mode)
        prove(
            f"form-2210 {mode} Box E joint->separate allocation, separate->joint combined tax, current-year threshold, and Line 8 < Line 5 gate",
            [box_e_dom, Not(And(
                j2s["priorYearTaxCents"] >= 0,
                j2s["priorYearTaxCents"] <= raw_pt,
                Implies(j2s["priorYearAgiCents"] == 10_000_000, j2s["priorYearSafeHarborPercent"] == 110),
                Implies(r_num == 0, j2s["priorYearTaxCents"] == 0),
                Implies(r_num == 100, j2s["priorYearTaxCents"] == raw_pt),
                j2s["priorYearTaxCents"] + j2s_comp["priorYearTaxCents"] >= raw_pt - unit,
                j2s["priorYearTaxCents"] + j2s_comp["priorYearTaxCents"] <= raw_pt + unit,
                Implies(s2j["priorYearAgiCents"] == 10_000_000, s2j["priorYearSafeHarborPercent"] == 100),
            ))],
        )
    unconditional_box_e = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, "cents",
        prior_is_joint=False, current_is_joint=True, spouse_prior_tax=spouse_pt, require_prior_less_for_box_e=False,
    )
    expect_counterexample(
        "form-2210 triggering Box E even when Line 8 >= Line 5",
        [box_e_dom, unconditional_box_e["priorYearThresholdCents"] >= unconditional_box_e["currentYearThresholdCents"],
         unconditional_box_e["boxETriggered"]],
    )
    no_box_e_alloc = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(7_500_000), withheld, estimated, "cents",
        prior_is_joint=True, current_is_joint=False, alloc_ratio_num=r_num, alloc_ratio_den=IntVal(100),
        apply_box_e_allocation=False,
    )
    expect_counterexample(
        "form-2210 Box E omitting joint->separate allocation ratio",
        [box_e_dom, r_num == 0, prior_tax > 0, no_box_e_alloc["priorYearTaxCents"] > 0],
    )
    no_box_e_sum = form_2210_model(
        total_tax, actc, excess_ss, prior_tax, prior_agi, IntVal(15_000_000), withheld, estimated, "cents",
        prior_is_joint=False, current_is_joint=True, spouse_prior_tax=spouse_pt,
        apply_box_e_spouse_sum=False,
    )
    expect_counterexample(
        "form-2210 Box E omitting spouse prior-year tax on separate->joint transition",
        [box_e_dom, spouse_pt > 0, no_box_e_sum["priorYearTaxCents"] < prior_tax + spouse_pt],
    )

    p_agi = Ints("saiAgi1 saiAgi2 saiAgi3 saiAgi4")
    p_item = Ints("saiItem1 saiItem2 saiItem3 saiItem4")
    p_qbi = Ints("saiQbi1 saiQbi2 saiQbi3 saiQbi4")
    p_s1a = Ints("saiS1a1 saiS1a2 saiS1a3 saiS1a4")
    p_l14 = Ints("saiL141 saiL142 saiL143 saiL144")
    p_se = Ints("saiSe1 saiSe2 saiSe3 saiSe4")
    p_w2 = Ints("saiW21 saiW22 saiW23 saiW24")
    p_oth = Ints("saiOth1 saiOth2 saiOth3 saiOth4")
    p_cred = Ints("saiCred1 saiCred2 saiCred3 saiCred4")
    std_ded, oasdi_cap = Ints("saiStdDed saiOasdiCap")
    sai_dom = And(
        std_ded >= 0,
        oasdi_cap >= 0,
        *[v >= 0 for v in (*p_agi, *p_item, *p_qbi, *p_s1a, *p_l14, *p_se, *p_w2, *p_oth, *p_cred)],
    )
    ss_rates = ((496, 1000), (2976, 10000), (186, 1000), (124, 1000))
    for mode in ROUNDING_MODES:
        std_rows = form_2210_schedule_ai_model(
            p_agi, p_item, std_ded, p_qbi, p_s1a, p_l14, p_se, p_w2, oasdi_cap, p_oth, p_cred, mode,
            is_mfs=False, spouse_itemizes=False,
        )
        mfs_rows = form_2210_schedule_ai_model(
            p_agi, p_item, std_ded, p_qbi, p_s1a, p_l14, p_se, p_w2, oasdi_cap, p_oth, p_cred, mode,
            is_mfs=True, spouse_itemizes=True,
        )
        checks = []
        for idx in range(4):
            s_num, s_den = ss_rates[idx]
            r = std_rows[idx]
            m = mfs_rows[idx]
            checks.extend([
                r["line3"] >= r["line1"],
                r["line8"] >= r["line6"],
                r["line8"] >= r["line7"],
                r["line13"] >= 0,
                r["line31"] >= 0,
                r["line31"] <= r["line29"],
                r["line33"] <= _round_nonneg(r["line29"] * s_num, s_den, mode),
                r["line36"] >= 0,
                r["line15"] == r["line36"],
                r["line19"] >= 0,
                m["line7"] == 0,
                m["line8"] == m["line6"],
                m["line19"] >= 0,
            ])
        prove(
            f"form-2210 schedule AI {mode} annualization factors, MFS zero standard deduction, Part II SE cap, and Line 19 floor",
            [sai_dom, Not(And(*checks))],
        )

    bad_mfs = form_2210_schedule_ai_model(
        p_agi, p_item, std_ded, p_qbi, p_s1a, p_l14, p_se, p_w2, oasdi_cap, p_oth, p_cred, "cents",
        is_mfs=True, spouse_itemizes=True, apply_mfs_zero_std=False,
    )
    expect_counterexample(
        "form-2210 schedule AI ignoring MFS zero standard deduction when spouse itemizes",
        [sai_dom, std_ded > 0, bad_mfs[0]["line7"] > 0],
    )
    bad_se_cap = form_2210_schedule_ai_model(
        p_agi, p_item, std_ded, p_qbi, p_s1a, p_l14, p_se, p_w2, oasdi_cap, p_oth, p_cred, "cents",
        cap_se_ss=False,
    )
    expect_counterexample(
        "form-2210 schedule AI Part II omitting prorated SS wage-base cap",
        [sai_dom, p_se[0] > bad_se_cap[0]["line29"], bad_se_cap[0]["line33"] > _round_nonneg(bad_se_cap[0]["line29"] * 496, 1000, "cents")],
    )
    bad_l19 = form_2210_schedule_ai_model(
        p_agi, p_item, std_ded, p_qbi, p_s1a, p_l14, p_se, p_w2, oasdi_cap, p_oth, p_cred, "cents",
        floor_line19=False,
    )
    expect_counterexample(
        "form-2210 schedule AI omitting Line 19 non-negativity floor",
        [sai_dom, bad_l19[0]["line19"] < 0],
    )
