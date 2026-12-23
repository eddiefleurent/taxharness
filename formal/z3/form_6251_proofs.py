"""Extracted helpers for form_6251."""

from __future__ import annotations

from z3 import And, BoolVal, Implies, Int, Ints, IntVal, Not, Or
from common import ROUNDING_MODES, _line_nonneg, _max0

from form_6251 import _amt_schedule_tax_z3, form_6251_model


def prove_form_6251(prove, expect_counterexample) -> None:
    (
        iso, pab, prior_mtc, ti_before, ti, ncg, salt, sec68, senior,
        base_ex, phase_thr, r28_thr, l1, l2, ftc, reg_tax, care_credit,
        edu_credit, savers_credit, ctc_odc, adoption_credit, excess_aptc,
    ) = Ints(
        "iso6251 pab6251 mtc6251 tib6251 ti6251 ncg6251 salt6251 s686251 sen6251 "
        "bex6251 pthr6251 r286251 l16251 l26251 ftc6251 reg6251 care6251 "
        "edu6251 sav6251 ctc6251 adp6251 aptc6251"
    )
    ded_addback = salt - sec68
    domain = And(
        iso >= 0, pab >= 0, prior_mtc >= 0, ti >= 0, ncg >= 0, salt >= 0, sec68 >= 0, senior >= 0,
        base_ex > 0, phase_thr > 0, r28_thr > 0,
        l1 > 0, l2 > l1, ftc >= 0, reg_tax >= 0, care_credit >= 0,
        edu_credit >= 0, savers_credit >= 0, ctc_odc >= 0, adoption_credit >= 0, excess_aptc >= 0,
    )

    for mode in ROUNDING_MODES:
        for pct in (25, 50):
            for married_separate in (False, True):
                mfs_tag = "mfs" if married_separate else "non-mfs"
                live = form_6251_model(
                    iso, prior_mtc, ti_before, ti, ncg, ded_addback,
                    base_ex, phase_thr, r28_thr, pct, (l1, l2), ftc, reg_tax, ctc_odc, mode,
                    senior=senior, pab=pab, married_separate=married_separate,
                    care_credit=care_credit, education_credit=edu_credit,
                    savers_credit=savers_credit, adoption_credit=adoption_credit,
                    excess_aptc=excess_aptc,
                )
                full_phaseout_span = ((base_ex + (50 if mode == "wholeDollar" else 1)) * 100) / pct + 1
                prove(
                    f"form-6251 {mode} {pct}% {mfs_tag} phase-out exemption, MFS adjustment, and signed add-back bounds",
                    [domain, Not(And(
                        live["exemptionCents"] >= 0,
                        live["exemptionCents"] <= base_ex,
                        live["mfsHighIncomeAdjustmentCents"] >= 0,
                        live["mfsHighIncomeAdjustmentCents"] <= base_ex,
                        Implies(Not(BoolVal(married_separate)), live["mfsHighIncomeAdjustmentCents"] == 0),
                        Implies(live["rawAmti"] <= live["mfsStart"], live["mfsHighIncomeAdjustmentCents"] == 0),
                        Implies(live["amtiCents"] <= phase_thr, live["exemptionCents"] == base_ex),
                        Implies(live["amtiCents"] >= phase_thr + full_phaseout_span, live["exemptionCents"] == 0),
                        live["amtTaxableExcessCents"] >= 0,
                    ))],
                )
                stepped = form_6251_model(
                    iso, prior_mtc, ti_before + 1, ti, ncg, ded_addback,
                    base_ex, phase_thr, r28_thr, pct, (l1, l2), ftc, reg_tax, ctc_odc, mode,
                    senior=senior, pab=pab, married_separate=married_separate,
                    care_credit=care_credit, education_credit=edu_credit,
                    savers_credit=savers_credit, adoption_credit=adoption_credit,
                    excess_aptc=excess_aptc,
                )
                pab_step = form_6251_model(
                    iso, prior_mtc, ti_before, ti, ncg, ded_addback,
                    base_ex, phase_thr, r28_thr, pct, (l1, l2), ftc, reg_tax, ctc_odc, mode,
                    senior=senior, pab=pab + 1, married_separate=married_separate,
                    care_credit=care_credit, education_credit=edu_credit,
                    savers_credit=savers_credit, adoption_credit=adoption_credit,
                    excess_aptc=excess_aptc,
                )
                prove(
                    f"form-6251 {mode} {pct}% {mfs_tag} exemption nonincreasing and MFS adjustment/excess nondecreasing in AMTI and PAB preference",
                    [domain, Not(And(
                        stepped["mfsHighIncomeAdjustmentCents"] >= live["mfsHighIncomeAdjustmentCents"],
                        stepped["amtiCents"] >= live["amtiCents"],
                        stepped["exemptionCents"] <= live["exemptionCents"],
                        stepped["amtTaxableExcessCents"] >= live["amtTaxableExcessCents"],
                        pab_step["amtiCents"] >= live["amtiCents"],
                        pab_step["exemptionCents"] <= live["exemptionCents"],
                        pab_step["amtTaxableExcessCents"] >= live["amtTaxableExcessCents"],
                    ))],
                )
                net_reg_cap = _max0(
                    reg_tax + excess_aptc - care_credit - edu_credit - savers_credit - ctc_odc - adoption_credit
                    - live["tentativeMinimumTaxCents"]
                )
                prove(
                    f"form-6251 {mode} {pct}% {mfs_tag} AMT and Form 8801 credit bounds and conservation",
                    [domain, Not(And(
                        live["tentativeMinimumTaxBeforeFtcCents"] >= 0,
                        live["tentativeMinimumTaxBeforeFtcCents"] <= live["rawAmtTax"],
                        live["amtForeignTaxCreditCents"] >= 0,
                        live["amtForeignTaxCreditCents"] <= live["tentativeMinimumTaxBeforeFtcCents"],
                        live["tentativeMinimumTaxCents"] >= 0,
                        reg_tax + live["amtCents"] >= live["tentativeMinimumTaxCents"],
                        live["priorYearAmtCreditUsedCents"] >= 0,
                        live["priorYearAmtCreditUsedCents"] <= net_reg_cap,
                        Implies(And(excess_aptc == 0, live["amtCents"] > 0), live["priorYearAmtCreditUsedCents"] == 0),
                        live["priorYearAmtCreditUsedCents"] + live["amtCreditCarryforwardOutCents"] == live["priorYearAmtCreditAvailableCents"],
                        live["amtCreditCarryforwardOutCents"] >= 0,
                    ))],
                )

        excess = Int("amt_excess")
        raw0 = _amt_schedule_tax_z3(excess, r28_thr, mode)
        raw1 = _amt_schedule_tax_z3(excess + 1, r28_thr, mode)
        prove(
            f"form-6251 {mode} tentative minimum tax 26%/28% schedule monotonicity",
            [excess >= 0, r28_thr > 0, Not(And(raw0 >= 0, raw1 >= raw0))],
        )
        tmt_step = form_6251_model(
            iso, prior_mtc, ti_before + 1, ti, IntVal(0), ded_addback,
            base_ex, phase_thr, r28_thr, 50, (l1, l2), ftc, reg_tax, ctc_odc, mode,
            senior=senior, married_separate=True, care_credit=care_credit,
        )
        tmt_base = form_6251_model(
            iso, prior_mtc, ti_before, ti, IntVal(0), ded_addback,
            base_ex, phase_thr, r28_thr, 50, (l1, l2), ftc, reg_tax, ctc_odc, mode,
            senior=senior, married_separate=True, care_credit=care_credit,
        )
        prove(
            f"form-6251 {mode} ordinary TMT nondecreasing in AMTI across 26%/28% cliff",
            [domain, Not(tmt_step["tentativeMinimumTaxCents"] >= tmt_base["tentativeMinimumTaxCents"])],
        )

    no_ex_floor = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 50, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        exemption_floor=False, senior=senior, care_credit=care_credit,
    )
    expect_counterexample(
        "form-6251 without zero floor on AMT exemption",
        [domain, Not(no_ex_floor["exemptionCents"] >= 0)],
    )
    no_amt_floor = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        amt_floor=False, senior=senior, care_credit=care_credit,
    )
    expect_counterexample(
        "form-6251 without zero floor on AMT",
        [domain, Not(no_amt_floor["amtCents"] >= 0)],
    )
    no_credit_cap = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        credit_cap=False, senior=senior, care_credit=care_credit,
    )
    expect_counterexample(
        "form-8801 without credit limit cap",
        [domain, Not(no_credit_cap["priorYearAmtCreditUsedCents"] <= _max0(reg_tax - no_credit_cap["tentativeMinimumTaxCents"]))],
    )
    no_care_in_net_reg = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        senior=senior, care_credit=care_credit, include_care_in_net_reg=False,
    )
    expect_counterexample(
        "form-8801 omitting Form 2441 care credit from net regular tax capacity",
        [domain, Not(no_care_in_net_reg["priorYearAmtCreditUsedCents"] <= _max0(reg_tax - care_credit - ctc_odc - no_care_in_net_reg["tentativeMinimumTaxCents"]))],
    )
    with_excess_aptc = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        senior=senior, care_credit=care_credit, education_credit=edu_credit,
        savers_credit=savers_credit, adoption_credit=adoption_credit, excess_aptc=excess_aptc,
    )
    expect_counterexample(
        "form-6251/8801 excess APTC repayment allows simultaneous AMT and prior-year MTC",
        [domain, excess_aptc > 0, with_excess_aptc["amtCents"] > 0, with_excess_aptc["priorYearAmtCreditUsedCents"] > 0],
    )
    no_pab = form_6251_model(
        iso, prior_mtc, ti_before, ti, ncg, ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        senior=senior, pab=pab, include_pab=False,
    )
    expect_counterexample(
        "form-6251 omitting private activity bond interest understates AMTI",
        [domain, pab > 0, Not(no_pab["amtiCents"] == ti_before + ded_addback + senior + iso + pab)],
    )
    f_paid, f_prior_cf, f_fi, f_wg, qa, ra, ql, rl = Ints("fp6251 fpcf6251 ffi6251 fwg6251 qa6251 ra6251 ql6251 rl6251")
    amt_f1116_spec = {
        "paid": f_paid,
        "priorCarryforward": f_prior_cf,
        "foreignPassive": f_fi,
        "worldwideGross": f_wg,
        "allocRatioVars": (qa, ra),
        "limRatioVars": (ql, rl),
    }
    reuse_f1116 = form_6251_model(
        iso, prior_mtc, ti_before, ti, IntVal(0), ded_addback,
        base_ex, phase_thr, r28_thr, 25, (l1, l2), ftc, reg_tax, ctc_odc, "cents",
        senior=senior, pab=pab, care_credit=care_credit,
        amt_f1116_passive=amt_f1116_spec, amt_deduction=IntVal(0), reuse_regular_f1116_for_amt=True,
    )
    expect_counterexample(
        "form-6251 reusing regular FTC instead of separate AMT Form 1116 allows credit with zero foreign income",
        [domain, f_paid >= 0, f_prior_cf >= 0, f_fi == 0, f_wg >= 0, Not(reuse_f1116["amtForeignTaxCreditCents"] == 0)],
    )
    for mode in ROUNDING_MODES:
        with_amt_f1116 = form_6251_model(
            iso, prior_mtc, ti_before, ti, IntVal(0), ded_addback,
            base_ex, phase_thr, r28_thr, 25, (l1, l2), IntVal(0), reg_tax, ctc_odc, mode,
            senior=senior, pab=pab, care_credit=care_credit, amt_f1116_passive=amt_f1116_spec, amt_deduction=IntVal(0),
        )
        prove(
            f"form-6251 {mode} separate AMT Form 1116 FTC bounds against AMTI and TMT before FTC",
            [domain, f_paid >= 0, f_prior_cf >= 0, f_fi >= 0, f_wg >= 0, with_amt_f1116["amtF1116Constraints"], Not(And(
                with_amt_f1116["amtForeignTaxCreditCents"] >= 0,
                with_amt_f1116["amtForeignTaxCreditCents"] <= _line_nonneg(f_paid, mode) + _line_nonneg(f_prior_cf, mode),
                with_amt_f1116["amtForeignTaxCreditCents"] <= with_amt_f1116["tentativeMinimumTaxBeforeFtcCents"],
                Implies(Or(with_amt_f1116["amtiCents"] <= 0, f_fi == 0), with_amt_f1116["amtForeignTaxCreditCents"] == 0),
                with_amt_f1116["tentativeMinimumTaxCents"] == with_amt_f1116["tentativeMinimumTaxBeforeFtcCents"] - with_amt_f1116["amtForeignTaxCreditCents"],
            ))],
        )
    f_qdcg, qa_q, ra_q, ql_q, rl_q = Ints("fq6251 qaq6251 raq6251 qlq6251 rlq6251")
    amt_f1116_qdcg_spec = {
        "paid": f_paid,
        "priorCarryforward": f_prior_cf,
        "foreignPassive": f_fi,
        "worldwideGross": f_wg,
        "qdcg": {"foreignQdcg": f_qdcg, "worldwideNcg": ncg},
        "allocRatioVars": (qa_q, ra_q),
        "limRatioVars": (ql_q, rl_q),
    }
    for mode in ROUNDING_MODES:
        for regime, cond in (("26%-bracket", lambda m: m["amtTaxableExcessCents"] <= r28_thr), ("28%-bracket", lambda m: m["amtTaxableExcessCents"] > r28_thr)):
            m_q = form_6251_model(
                iso, prior_mtc, ti_before, ti, ncg, ded_addback,
                base_ex, phase_thr, r28_thr, 25, (l1, l2), IntVal(0), reg_tax, ctc_odc, mode,
                senior=senior, pab=pab, care_credit=care_credit, amt_f1116_passive=amt_f1116_qdcg_spec, amt_deduction=IntVal(0),
            )
            prove(
                f"form-6251 {mode} AMT Form 1116 QDCG {regime} scaling and excess-stacking bounds",
                [domain, f_paid >= 0, f_prior_cf >= 0, f_fi >= 0, f_wg >= 0, f_qdcg >= 0, cond(m_q), m_q["amtF1116Constraints"], Not(And(
                    m_q["amtForeignTaxCreditCents"] >= 0,
                    m_q["amtForeignTaxCreditCents"] <= _line_nonneg(f_paid, mode) + _line_nonneg(f_prior_cf, mode),
                    m_q["amtForeignTaxCreditCents"] <= m_q["tentativeMinimumTaxBeforeFtcCents"],
                    m_q["tentativeMinimumTaxCents"] == m_q["tentativeMinimumTaxBeforeFtcCents"] - m_q["amtForeignTaxCreditCents"],
                ))],
            )
