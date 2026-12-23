"""Z3 theorems and theorem-falsifying mutants for the ten-stage federal credit waterfall."""

from __future__ import annotations

from z3 import And, Implies, Ints, Not

from common import _min2


def prove_credit_waterfall(prove, expect_counterexample) -> None:
    from credit_waterfall import credit_waterfall_model

    reg, tmt, aptc = Ints("cwReg cwTmt cwAptc")
    tc, te, tsr, ts, tf5695_2 = Ints("cwCare cwEdu cwSchedR cwSav cwF5695P2")
    td, tm, ta, tf5695_1, t8801 = Ints("cwCtc cwMort cwAdop cwF5695P1 cwMtc")
    dom = [
        reg >= 0, tmt >= 0, aptc >= 0,
        tc >= 0, te >= 0, tsr >= 0, ts >= 0, tf5695_2 >= 0,
        td >= 0, tm >= 0, ta >= 0, tf5695_1 >= 0, t8801 >= 0,
    ]

    def _model(**kwargs):
        return credit_waterfall_model(
            reg, tmt, aptc, tc, te, ts, td, tm, ta, t8801,
            t_schedule_r=tsr, t_form5695_part2=tf5695_2, t_form5695_part1=tf5695_1,
            **kwargs,
        )

    m = _model()
    pre_mtc_sum = (
        m["childAndDependentCareCreditCents"]
        + m["educationNonrefundableCreditCents"]
        + m["scheduleRCreditCents"]
        + m["saversCreditCents"]
        + m["form5695PartIICreditCents"]
        + m["childTaxCreditAndOdcCents"]
        + m["mortgageInterestCreditCents"]
        + m["adoptionNonrefundableCreditCents"]
        + m["form5695PartICreditCents"]
    )
    prove(
        "credit-waterfall non-negative liability at every stage, conservation, and zero sign-inversion",
        [
            *dom,
            Not(And(
                m["taxAfterCareCreditCents"] >= 0,
                m["taxAfterEducationCreditCents"] >= 0,
                m["taxAfterScheduleRCents"] >= 0,
                m["taxAfterSaversCreditCents"] >= 0,
                m["taxAfterForm5695PartIICents"] >= 0,
                m["taxAfterDependentCreditsCents"] >= 0,
                m["taxAfterMortgageCreditCents"] >= 0,
                m["taxAfterAdoptionCreditCents"] >= 0,
                m["taxAfterForm5695PartICents"] >= 0,
                m["federalIncomeTaxAfterCreditsCents"] >= 0,
                m["childAndDependentCareCreditCents"] >= 0,
                m["childAndDependentCareCreditCents"] <= tc,
                m["educationNonrefundableCreditCents"] >= 0,
                m["educationNonrefundableCreditCents"] <= te,
                m["scheduleRCreditCents"] >= 0,
                m["scheduleRCreditCents"] <= tsr,
                m["saversCreditCents"] >= 0,
                m["saversCreditCents"] <= ts,
                m["form5695PartIICreditCents"] >= 0,
                m["form5695PartIICreditCents"] <= tf5695_2,
                m["childTaxCreditAndOdcCents"] >= 0,
                m["childTaxCreditAndOdcCents"] <= td,
                m["mortgageInterestCreditCents"] >= 0,
                m["mortgageInterestCreditCents"] <= tm,
                m["adoptionNonrefundableCreditCents"] >= 0,
                m["adoptionNonrefundableCreditCents"] <= ta,
                m["form5695PartICreditCents"] >= 0,
                m["form5695PartICreditCents"] <= tf5695_1,
                m["priorYearAmtCreditUsedCents"] >= 0,
                m["priorYearAmtCreditUsedCents"] <= t8801,
                m["totalNonrefundableCreditsCents"] <= m["taxAfterForeignCreditCents"],
                m["taxAfterForeignCreditCents"] - m["totalNonrefundableCreditsCents"] == m["federalIncomeTaxAfterCreditsCents"],
                pre_mtc_sum == _min2(m["taxAfterForeignCreditCents"], tc + te + tsr + ts + tf5695_2 + td + tm + ta + tf5695_1),
            )),
        ],
    )

    prove(
        "credit-waterfall Form 8801 net regular tax consistency and AMT exclusion",
        [
            *dom,
            Not(And(
                m["priorYearAmtCreditUsedCents"] <= m["taxAfterForm5695PartICents"],
                Implies(And(aptc == 0, m["amtCents"] > 0), m["priorYearAmtCreditUsedCents"] == 0),
                Implies(m["amtCents"] == 0, m["netRegularTaxFor8801Cents"] == m["taxAfterForm5695PartICents"]),
            )),
        ],
    )

    def _priority_law(wf):
        # Statutory ten-stage waterfall order: FTC-fed tax -> care -> education
        # -> Schedule R -> Saver's -> Form 5695 Part II -> CTC/ODC -> mortgage
        # -> adoption -> Form 5695 Part I -> Form 8801 MTC. Each earlier credit
        # must be exhausted (used == tentative) before any later credit is used.
        stages = [
            (wf["childAndDependentCareCreditCents"], tc),
            (wf["educationNonrefundableCreditCents"], te),
            (wf["scheduleRCreditCents"], tsr),
            (wf["saversCreditCents"], ts),
            (wf["form5695PartIICreditCents"], tf5695_2),
            (wf["childTaxCreditAndOdcCents"], td),
            (wf["mortgageInterestCreditCents"], tm),
            (wf["adoptionNonrefundableCreditCents"], ta),
            (wf["form5695PartICreditCents"], tf5695_1),
            (wf["priorYearAmtCreditUsedCents"], t8801),
        ]
        return And(*[
            Implies(later_used > 0, earlier_used == earlier_tentative)
            for i, (earlier_used, earlier_tentative) in enumerate(stages)
            for later_used, _ in stages[i + 1:]
        ])

    prove(
        "credit-waterfall priority: every earlier credit is exhausted before any later credit is used",
        [*dom, Not(_priority_law(m))],
    )

    expect_counterexample(
        "credit-waterfall Saver's-before-Schedule-R stage-swap mutant violates the priority law",
        [*dom, Not(_priority_law(_model(swap_schedule_r_savers=True)))],
    )
    expect_counterexample(
        "credit-waterfall CTC-before-Form-5695-Part-II stage-swap mutant violates the priority law",
        [*dom, Not(_priority_law(_model(swap_form5695_part2_ctc=True)))],
    )
    expect_counterexample(
        "credit-waterfall adoption-before-mortgage stage-swap mutant violates the priority law",
        [*dom, Not(_priority_law(_model(swap_mortgage_adoption=True)))],
    )
    expect_counterexample(
        "credit-waterfall Form-5695-Part-I-before-adoption stage-swap mutant violates the priority law",
        [*dom, Not(_priority_law(_model(swap_adoption_form5695_part1=True)))],
    )
    unchained = _model(chain_caps=False)
    expect_counterexample(
        "credit-waterfall unchained Saver's credit cap drives federal tax negative",
        [*dom, Not(unchained["federalIncomeTaxAfterCreditsCents"] >= 0)],
    )
    no_sched_r_8801 = _model(deduct_schedule_r_in_8801=False)
    expect_counterexample(
        "credit-waterfall omitting Schedule R from Form 8801 net regular tax drives federal tax negative",
        [*dom, Not(no_sched_r_8801["federalIncomeTaxAfterCreditsCents"] >= 0)],
    )
    no_f5695_8801 = _model(deduct_form5695_in_8801=False)
    expect_counterexample(
        "credit-waterfall omitting Form 5695 from Form 8801 net regular tax drives federal tax negative",
        [*dom, Not(no_f5695_8801["federalIncomeTaxAfterCreditsCents"] >= 0)],
    )
    no_adopt_8801 = _model(deduct_adoption_in_8801=False)
    expect_counterexample(
        "credit-waterfall omitting adoption credit from Form 8801 net regular tax drives federal tax negative",
        [*dom, Not(no_adopt_8801["federalIncomeTaxAfterCreditsCents"] >= 0)],
    )
    no_tmt_8801 = _model(subtract_tmt_in_8801=False)
    expect_counterexample(
        "credit-waterfall omitting TMT subtraction in Form 8801 allows MTC when AMT > 0 and excess APTC == 0",
        [*dom, aptc == 0, no_tmt_8801["amtCents"] > 0, Not(no_tmt_8801["priorYearAmtCreditUsedCents"] == 0)],
    )
