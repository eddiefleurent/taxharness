"""Extracted helpers for form_2441."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2

from form_2441 import FORM_2441_DEEMED_ONE, FORM_2441_DEEMED_TWO, FORM_2441_STAGES_2026_MFJ, FORM_2441_STAGES_2026_STD, FORM_2441_STAGES_LEGACY, _form_2441_rate_z3, form_2441_model


def prove_form_2441(prove, expect_counterexample) -> None:
    agi = Int("agi2441")
    for label, max_rate, stages, high_agi in (
        ("2022-2025 35%->20%", 35, FORM_2441_STAGES_LEGACY, 4_300_001),
        ("2026 single/hoh/mfs 50%->35%->20%", 50, FORM_2441_STAGES_2026_STD, 10_300_001),
        ("2026 mfj 50%->35%->20%", 50, FORM_2441_STAGES_2026_MFJ, 20_600_001),
    ):
        r0 = _form_2441_rate_z3(agi, max_rate, stages)
        r1 = _form_2441_rate_z3(agi + 1, max_rate, stages)
        prove(
            f"form-2441 rate schedule {label} bounds, cliffs, and monotonicity",
            [Not(And(
                r0 >= 20,
                r0 <= max_rate,
                Implies(agi <= 1_500_000, r0 == max_rate),
                Implies(agi >= high_agi, r0 == 20),
                r1 <= r0,
            ))],
        )

    (
        expenses, exp_ben, box10, box10_in_box1, qp, p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months, tax_after_ftc, p_feie, s_feie,
    ) = Ints(
        "exp2441 eb2441 b102441 b10ib12441 qp2441 pw2441 pse2441 phs2441 pm2441 sw2441 sse2441 shs2441 sm2441 tax2441 pfeie2441 sfeie2441"
    )
    mfs_ex = Bool("mfsex2441")
    domain = And(
        expenses >= 0, exp_ben >= 0, box10 >= 0, box10_in_box1 >= 0, qp >= 0,
        p_wages >= 0, p_half_se >= 0, p_months >= 0, p_months <= 12, p_feie >= 0,
        s_wages >= 0, s_half_se >= 0, s_months >= 0, s_months <= 12, s_feie >= 0,
    )

    for mode in ROUNDING_MODES:
        for label, includes_spouse, excl_limit, unmarried_excl_limit, mfs_needs_ex in (
            ("2025-single", False, 500_000, 500_000, False),
            ("2025-mfj", True, 500_000, 500_000, False),
            ("2025-mfs", False, 250_000, 500_000, True),
            ("2026-mfj", True, 750_000, 750_000, False),
            ("2026-mfs", False, 375_000, 750_000, True),
        ):
            live = form_2441_model(
                expenses, exp_ben, box10, qp, mfs_ex,
                p_wages, p_se, p_half_se, p_months,
                s_wages, s_se, s_half_se, s_months,
                agi, tax_after_ftc, includes_spouse, excl_limit, 50, mfs_needs_ex,
                FORM_2441_STAGES_2026_MFJ, mode, rate_override=IntVal(35),
                box10_in_box1=box10_in_box1, p_feie=p_feie, s_feie=s_feie,
                unmarried_excl_limit=unmarried_excl_limit,
            )
            deemed = If(qp >= 2, FORM_2441_DEEMED_TWO, If(qp == 1, FORM_2441_DEEMED_ONE, 0))
            eff_excl_cap = If(And(BoolVal(mfs_needs_ex), mfs_ex), IntVal(unmarried_excl_limit), IntVal(excl_limit))
            prove(
                f"form-2441 {mode} {label} caps, Box 10 Box-1 dedup, FEIE subtraction, deemed-month overlap cap, earned-income limit, MFS gate, and nonrefundability",
                [domain, Not(And(
                    Implies(box10_in_box1 >= box10, live["employerDependentCareBenefitsCents"] == _line_nonneg(exp_ben, mode)),
                    Implies(And(p_months == 0, p_feie >= _line_nonneg(p_wages, mode) + p_se), live["primaryEarnedIncomeCents"] == 0),
                    Implies(And(BoolVal(includes_spouse), s_months == 0, s_feie >= _line_nonneg(s_wages, mode) + s_se), live["spouseEarnedIncomeCents"] == 0),
                    live["excludedEmployerBenefitsCents"] >= 0,
                    live["excludedEmployerBenefitsCents"] <= live["qualifyingExpensesCents"],
                    live["excludedEmployerBenefitsCents"] <= eff_excl_cap,
                    Implies(
                        And(
                            BoolVal(mfs_needs_ex),
                            mfs_ex,
                            qp > 0,
                            live["qualifyingExpensesCents"] >= unmarried_excl_limit,
                            live["employerDependentCareBenefitsCents"] >= unmarried_excl_limit,
                            live["earnedIncomeLimitCents"] >= unmarried_excl_limit,
                        ),
                        live["excludedEmployerBenefitsCents"] == unmarried_excl_limit,
                    ),
                    live["excludedEmployerBenefitsCents"] <= live["earnedIncomeLimitCents"],
                    live["taxableEmployerBenefitsCents"] >= 0,
                    live["effectiveDeemedMonths"] >= 0,
                    live["effectiveDeemedMonths"] <= 12,
                    Implies(Not(BoolVal(includes_spouse)), And(live["effectiveDeemedMonths"] == 0, live["primaryEarnedIncomeCents"] == _max0(_line_nonneg(p_wages, mode) + p_se - p_half_se - p_feie))),
                    Implies(BoolVal(includes_spouse), And(
                        Implies(p_months + s_months <= 12, And(
                            live["primaryEarnedIncomeCents"] >= p_months * deemed,
                            live["spouseEarnedIncomeCents"] >= s_months * deemed,
                        )),
                        live["earnedIncomeLimitCents"] == _min2(live["primaryEarnedIncomeCents"], live["spouseEarnedIncomeCents"]),
                        live["eligibleExpensesCents"] <= live["spouseEarnedIncomeCents"],
                    )),
                    live["eligibleExpensesCents"] >= 0,
                    live["eligibleExpensesCents"] + live["excludedEmployerBenefitsCents"] <= live["qualifyingExpensesCents"],
                    Implies(live["excludedEmployerBenefitsCents"] <= live["dollarLimitCents"],
                            live["eligibleExpensesCents"] + live["excludedEmployerBenefitsCents"] <= live["dollarLimitCents"]),
                    live["eligibleExpensesCents"] <= live["reducedDollarLimitCents"],
                    live["eligibleExpensesCents"] <= live["primaryEarnedIncomeCents"],
                    Implies(live["mfsIneligible"], And(live["eligibleExpensesCents"] == 0, live["tentativeCreditCents"] == 0, live["creditCents"] == 0)),
                    live["creditCents"] >= 0,
                ))],
            )

        step_exp = form_2441_model(
            expenses + 1, exp_ben, box10, qp, mfs_ex,
            p_wages, p_se, p_half_se, p_months,
            s_wages, s_se, s_half_se, s_months,
            agi, tax_after_ftc, True, 750_000, 50, False,
            FORM_2441_STAGES_2026_MFJ, mode, rate_override=IntVal(35),
            box10_in_box1=box10_in_box1,
        )
        base_exp = form_2441_model(
            expenses, exp_ben, box10, qp, mfs_ex,
            p_wages, p_se, p_half_se, p_months,
            s_wages, s_se, s_half_se, s_months,
            agi, tax_after_ftc, True, 750_000, 50, False,
            FORM_2441_STAGES_2026_MFJ, mode, rate_override=IntVal(35),
            box10_in_box1=box10_in_box1,
        )
        step_ben = form_2441_model(
            expenses, exp_ben, box10 + 1, qp, mfs_ex,
            p_wages, p_se, p_half_se, p_months,
            s_wages, s_se, s_half_se, s_months,
            agi, tax_after_ftc, True, 750_000, 50, False,
            FORM_2441_STAGES_2026_MFJ, mode, rate_override=IntVal(35),
            box10_in_box1=box10_in_box1,
        )
        prove(
            f"form-2441 {mode} monotonicity in qualifying expenses and Box 10 employer benefits",
            [domain, Not(And(
                step_exp["eligibleExpensesCents"] >= base_exp["eligibleExpensesCents"],
                step_exp["creditCents"] >= base_exp["creditCents"],
                step_ben["reducedDollarLimitCents"] <= base_exp["reducedDollarLimitCents"],
                step_ben["creditCents"] <= base_exp["creditCents"],
            ))],
        )

    deemed_alone = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        deem_unmarried=True,
    )
    expect_counterexample(
        "form-2441 deeming student income to a filer without a joint return",
        [domain, p_wages == 0, p_se == 0, deemed_alone["creditCents"] > 0],
    )
    no_ben_offset = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        reduce_dollar_limit=False, box10_in_box1=box10_in_box1,
    )
    expect_counterexample(
        "form-2441 ignoring employer dependent care benefits reduction of dollar limit",
        [domain, Not(no_ben_offset["eligibleExpensesCents"] <= _max0(no_ben_offset["dollarLimitCents"] - no_ben_offset["excludedEmployerBenefitsCents"]))],
    )
    max_spouse = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, True, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        min_spouse_earned=False, box10_in_box1=box10_in_box1,
    )
    expect_counterexample(
        "form-2441 using max instead of min for MFJ per-spouse earned-income limit",
        [domain, Not(max_spouse["eligibleExpensesCents"] <= max_spouse["spouseEarnedIncomeCents"])],
    )
    no_mfs_gate = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 250_000, 35, True,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        apply_mfs_gate=False, box10_in_box1=box10_in_box1, unmarried_excl_limit=500_000,
    )
    expect_counterexample(
        "form-2441 ignoring MFS exception gate",
        [domain, no_mfs_gate["mfsIneligible"], Not(no_mfs_gate["creditCents"] == 0)],
    )
    no_tax_cap = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        nonrefundable_cap=False, box10_in_box1=box10_in_box1,
    )
    expect_counterexample(
        "form-2441 without nonrefundability cap against tax before credits",
        [domain, Not(no_tax_cap["creditCents"] <= _max0(tax_after_ftc))],
    )
    no_b10_dedup = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        box10_in_box1=box10_in_box1, deduct_box10_in_box1=False,
    )
    expect_counterexample(
        "form-2441 double-counting Box 10 benefits already included in W-2 Box 1",
        [domain, box10_in_box1 >= box10, no_b10_dedup["employerDependentCareBenefitsCents"] != exp_ben],
    )
    no_exp_cap = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        box10_in_box1=box10_in_box1, cap_excl_by_expenses=False,
    )
    expect_counterexample(
        "form-2441 Part III exclusion ignoring incurred qualifying expenses",
        [domain, no_exp_cap["excludedEmployerBenefitsCents"] > no_exp_cap["qualifyingExpensesCents"]],
    )
    reuse_exp = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, False, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        box10_in_box1=box10_in_box1, subtract_excl_from_expenses=False,
    )
    expect_counterexample(
        "form-2441 double-using excluded expenses for the dependent care credit",
        [domain, reuse_exp["eligibleExpensesCents"] + reuse_exp["excludedEmployerBenefitsCents"] > reuse_exp["qualifyingExpensesCents"]],
    )
    no_feie = form_2441_model(
        expenses, exp_ben, box10, qp, mfs_ex,
        p_wages, p_se, p_half_se, p_months,
        s_wages, s_se, s_half_se, s_months,
        agi, tax_after_ftc, True, 500_000, 35, False,
        FORM_2441_STAGES_LEGACY, "cents", rate_override=IntVal(20),
        box10_in_box1=box10_in_box1, p_feie=p_feie, s_feie=s_feie, subtract_feie=False,
    )
    expect_counterexample(
        "form-2441 ignoring excluded foreign earned income subtraction from earned income",
        [domain, p_months == 0, p_wages > 0, p_se >= 0, p_feie >= p_wages + p_se, no_feie["primaryEarnedIncomeCents"] > 0],
    )
    for yr_label, half_cap, full_cap, max_r, stg in (
        ("2025", 250_000, 500_000, 35, FORM_2441_STAGES_LEGACY),
        ("2026", 375_000, 750_000, 50, FORM_2441_STAGES_2026_STD),
    ):
        no_mfs_excl_ex = form_2441_model(
            expenses, exp_ben, box10, qp, BoolVal(True),
            p_wages, p_se, p_half_se, p_months,
            s_wages, s_se, s_half_se, s_months,
            agi, tax_after_ftc, False, half_cap, max_r, True,
            stg, "cents", rate_override=IntVal(20),
            box10_in_box1=box10_in_box1, unmarried_excl_limit=full_cap,
            apply_mfs_excl_exception=False,
        )
        expect_counterexample(
            f"form-2441 {yr_label} keeping MFS half exclusion cap when MFS living-apart exception applies",
            [domain, qp >= 1, expenses >= full_cap, exp_ben >= full_cap, p_wages >= full_cap, p_se == 0, p_half_se == 0, no_mfs_excl_ex["excludedEmployerBenefitsCents"] != full_cap],
        )
