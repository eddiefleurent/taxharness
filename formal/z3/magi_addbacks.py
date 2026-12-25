"""Z3 proofs and Bun sync evaluators for student-loan MAGI add-backs and IRA MAGI Form 8815 overlap."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_cents
from obbb import territory_total


def _max2(a, b):
    return If(a >= b, a, b)


def _max3(a, b, c):
    return _max2(_max2(a, b), c)


def student_loan_addback_model(
    ira_bond,
    f8582_bond,
    f8815_proc,
    f8815_int,
    f8815_qual,
    f8815_applied,
    ira_adopt,
    f8815_adopt,
    f8582_adopt,
    mode: str,
    *,
    use_f8815_when_active: bool = True,
    dedupe_adoption_max: bool = True,
):
    manual_bond = _max2(_line_nonneg(ira_bond, mode), _line_nonneg(f8582_bond, mode))
    has_8815 = Or(
        _line_nonneg(f8815_proc, mode) > 0,
        _line_nonneg(f8815_int, mode) > 0,
        _line_nonneg(f8815_qual, mode) > 0,
    )
    savings_bond = If(has_8815, f8815_applied, manual_bond) if use_f8815_when_active else manual_bond
    a_ira = _line_nonneg(ira_adopt, mode)
    a_8815 = _line_nonneg(f8815_adopt, mode)
    a_8582 = _line_nonneg(f8582_adopt, mode)
    adoption = _max3(a_ira, a_8815, a_8582) if dedupe_adoption_max else (a_ira + a_8815 + a_8582)
    return {
        "addBackCents": savings_bond + adoption,
    }


def social_security_addback_model(
    ira_bond,
    f8582_bond,
    f8815_proc,
    f8815_int,
    f8815_qual,
    ira_adopt,
    f8815_adopt,
    f8582_adopt,
    sched_a_poss,
    f8582_poss,
    mode: str,
    *,
    puerto_rico=IntVal(0),
    form_4563=IntVal(0),
    omit_bond_when_f8815_active: bool = True,
    dedupe_adoption_max: bool = True,
    include_possession: bool = True,
):
    manual_bond = _max2(_line_nonneg(ira_bond, mode), _line_nonneg(f8582_bond, mode))
    has_8815 = Or(
        _line_nonneg(f8815_proc, mode) > 0,
        _line_nonneg(f8815_int, mode) > 0,
        _line_nonneg(f8815_qual, mode) > 0,
    )
    savings_bond = If(has_8815, IntVal(0), manual_bond) if omit_bond_when_f8815_active else manual_bond
    a_ira = _line_nonneg(ira_adopt, mode)
    a_8815 = _line_nonneg(f8815_adopt, mode)
    a_8582 = _line_nonneg(f8582_adopt, mode)
    adoption = _max3(a_ira, a_8815, a_8582) if dedupe_adoption_max else (a_ira + a_8815 + a_8582)
    possession = territory_total(puerto_rico, form_4563, sched_a_poss, f8582_poss, mode) if include_possession else IntVal(0)
    return {
        "addBackCents": savings_bond + adoption + possession,
    }


def ira_magi_overlap_model(
    base_magi,
    ira_bond,
    f8815_int,
    f8815_proc,
    ira_adopt,
    f8815_adopt,
    f8582_adopt,
    mode: str,
    *,
    has_form_8815: bool = True,
    deduct_8815_overlap: bool = True,
    dedupe_adoption_max: bool = True,
):
    f8815_bond = (
        _min2(_line_nonneg(f8815_int, mode), _line_nonneg(f8815_proc, mode))
        if has_form_8815
        else IntVal(0)
    )
    raw_ira_bond = _line_nonneg(ira_bond, mode)
    bond_addback = _max0(raw_ira_bond - f8815_bond) if deduct_8815_overlap else raw_ira_bond
    a_ira = _line_nonneg(ira_adopt, mode)
    a_8815 = _line_nonneg(f8815_adopt, mode)
    a_8582 = _line_nonneg(f8582_adopt, mode)
    adopt_addback = _max3(a_ira, a_8815, a_8582) if dedupe_adoption_max else (a_ira + a_8815 + a_8582)
    return {
        "magiCents": base_magi + bond_addback + adopt_addback,
    }


TEN_DOLLARS_CENTS = 1_000
MIN_PARTIAL_DEDUCTION_CENTS = 20_000


def ira_roth_phaseout_model(
    cap_cents,
    magi_cents,
    start_cents,
    end_cents,
    *,
    ceiling_offset: int = 1,
):
    span = end_cents - start_cents
    remaining = end_cents - magi_cents
    num = cap_cents * remaining
    denom = span * TEN_DOLLARS_CENTS
    ten_dollar_units = (num + denom - IntVal(ceiling_offset)) / denom
    rounded_up = ten_dollar_units * TEN_DOLLARS_CENTS
    partial = _min2(cap_cents, _max2(IntVal(MIN_PARTIAL_DEDUCTION_CENTS), rounded_up))
    limit = If(
        cap_cents <= 0,
        IntVal(0),
        If(magi_cents <= start_cents, cap_cents, If(magi_cents >= end_cents, IntVal(0), partial)),
    )
    return {
        "rothPhaseoutLimitCents": limit,
    }


def magi_addbacks_expected(case: dict) -> dict:
    mode = case["mode"]
    if case["kind"] == "studentLoan":
        res = student_loan_addback_model(
            IntVal(case.get("iraBond", 0)),
            IntVal(case.get("f8582Bond", 0)),
            IntVal(case.get("f8815Proc", 0)),
            IntVal(case.get("f8815Int", 0)),
            IntVal(case.get("f8815Qual", 0)),
            IntVal(case.get("f8815Applied", 0)),
            IntVal(case.get("iraAdopt", 0)),
            IntVal(case.get("f8815Adopt", 0)),
            IntVal(case.get("f8582Adopt", 0)),
            mode,
        )
        return concrete_cents(res)
    if case["kind"] == "socialSecurity":
        res = social_security_addback_model(
            IntVal(case.get("iraBond", 0)),
            IntVal(case.get("f8582Bond", 0)),
            IntVal(case.get("f8815Proc", 0)),
            IntVal(case.get("f8815Int", 0)),
            IntVal(case.get("f8815Qual", 0)),
            IntVal(case.get("iraAdopt", 0)),
            IntVal(case.get("f8815Adopt", 0)),
            IntVal(case.get("f8582Adopt", 0)),
            IntVal(case.get("schedAPoss", 0)),
            IntVal(case.get("f8582Poss", 0)),
            mode,
            puerto_rico=IntVal(case.get("puertoRico", 0)),
            form_4563=IntVal(case.get("form4563", 0)),
        )
        return concrete_cents(res)
    if case["kind"] == "iraRothPhaseout":
        res = ira_roth_phaseout_model(
            IntVal(case["capCents"]),
            IntVal(case["baseMagi"]),
            IntVal(case["startCents"]),
            IntVal(case["endCents"]),
        )
        return concrete_cents(res)
    res = ira_magi_overlap_model(
        IntVal(case["baseMagi"]),
        IntVal(case.get("iraBond", 0)),
        IntVal(case.get("f8815Int", 0)),
        IntVal(case.get("f8815Proc", 0)),
        IntVal(case.get("iraAdopt", 0)),
        IntVal(case.get("f8815Adopt", 0)),
        IntVal(case.get("f8582Adopt", 0)),
        mode,
        has_form_8815=bool(case.get("hasForm8815", True)),
    )
    return concrete_cents(res)


def magi_addbacks_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.extend([
            dict(
                kind="studentLoan", mode=mode,
                iraBond=500_050, f8582Bond=300_000,
                f8815Proc=0, f8815Int=0, f8815Qual=0, f8815Applied=99_900,
                iraAdopt=200_050, f8815Adopt=350_050, f8582Adopt=100_000,
            ),
            dict(
                kind="studentLoan", mode=mode,
                iraBond=500_050, f8582Bond=300_000,
                f8815Proc=400_000, f8815Int=120_000, f8815Qual=250_000, f8815Applied=75_000,
                iraAdopt=200_000, f8815Adopt=200_000, f8582Adopt=200_000,
            ),
            dict(
                kind="studentLoan", mode=mode,
                iraBond=0, f8582Bond=250_049,
                f8815Proc=0, f8815Int=0, f8815Qual=100_000, f8815Applied=0,
                iraAdopt=0, f8815Adopt=0, f8582Adopt=150_050,
            ),
            dict(
                kind="socialSecurity", mode=mode,
                iraBond=500_050, f8582Bond=300_000,
                f8815Proc=0, f8815Int=0, f8815Qual=0,
                iraAdopt=200_050, f8815Adopt=350_050, f8582Adopt=100_000,
                schedAPoss=400_050, f8582Poss=150_000,
            ),
            dict(
                kind="socialSecurity", mode=mode,
                iraBond=500_050, f8582Bond=300_000,
                f8815Proc=400_000, f8815Int=120_000, f8815Qual=250_000,
                iraAdopt=100_000, f8815Adopt=200_050, f8582Adopt=300_050,
                schedAPoss=100_000, f8582Poss=250_050,
            ),
            dict(kind="socialSecurity", mode=mode, omitNested=True),
            dict(kind="socialSecurity", mode=mode, puertoRico=1_000_050, form4563=1_000_050, schedAPoss=2_000_100, f8582Poss=2_000_100),
            dict(kind="socialSecurity", mode=mode, puertoRico=1_000_040, form4563=1_000_040, schedAPoss=2_000_080),
            dict(kind="socialSecurity", mode=mode, puertoRico=300_000, form4563=200_000, f8582Poss=800_000),
            dict(kind="socialSecurity", mode=mode, puertoRico=300_000, form4563=200_000),
            dict(
                kind="iraMagiOverlap", mode=mode, hasForm8815=True,
                baseMagi=7_500_000, iraBond=500_050, f8815Int=300_050, f8815Proc=400_000,
                iraAdopt=100_050, f8815Adopt=250_050, f8582Adopt=200_000,
            ),
            dict(
                kind="iraMagiOverlap", mode=mode, hasForm8815=True,
                baseMagi=7_500_000, iraBond=200_000, f8815Int=500_000, f8815Proc=350_000,
                iraAdopt=300_000, f8815Adopt=300_000, f8582Adopt=300_000,
            ),
            dict(
                kind="iraMagiOverlap", mode=mode, hasForm8815=False,
                baseMagi=8_000_000, iraBond=400_050, f8815Int=0, f8815Proc=0,
                iraAdopt=150_000, f8815Adopt=0, f8582Adopt=250_050,
            ),
        ])
    cases.append(
        dict(
            kind="iraRothPhaseout", mode="cents", status="mfs",
            baseMagi=248_999, capCents=249_001, startCents=0, endCents=1_000_000,
        )
    )
    return cases


def prove_magi_addbacks(prove, expect_counterexample) -> None:
    ib, fb, fp, fi, fq, fa, ia, f8a, f5a, bm, sp, fp5 = Ints(
        "maIb maFb maFp maFi maFq maFa maIa maF8a maF5a maBm maSp maFp5"
    )
    dom = [ib >= 0, fb >= 0, fp >= 0, fi >= 0, fq >= 0, fa >= 0, ia >= 0, f8a >= 0, f5a >= 0, bm >= 0, sp >= 0, fp5 >= 0]
    for mode in ROUNDING_MODES:
        sl = student_loan_addback_model(ib, fb, fp, fi, fq, fa, ia, f8a, f5a, mode)
        has_8815 = Or(_line_nonneg(fp, mode) > 0, _line_nonneg(fi, mode) > 0, _line_nonneg(fq, mode) > 0)
        max_adopt = _max3(_line_nonneg(ia, mode), _line_nonneg(f8a, mode), _line_nonneg(f5a, mode))
        max_poss = _max2(_line_nonneg(sp, mode), _line_nonneg(fp5, mode))
        prove(
            f"student-loan MAGI add-backs {mode} Form 8815 precedence and adoption max-deduplication",
            [
                *dom,
                Not(And(
                    sl["addBackCents"] >= 0,
                    Implies(has_8815, sl["addBackCents"] == fa + max_adopt),
                    Implies(Not(has_8815), sl["addBackCents"] == _max2(_line_nonneg(ib, mode), _line_nonneg(fb, mode)) + max_adopt),
                    sl["addBackCents"] <= If(has_8815, fa, _max2(_line_nonneg(ib, mode), _line_nonneg(fb, mode))) + max_adopt,
                )),
            ],
        )
        ss = social_security_addback_model(ib, fb, fp, fi, fq, ia, f8a, f5a, sp, fp5, mode)
        prove(
            f"social-security MAGI add-backs {mode} Form 8815 non-double-counting, adoption, and possession reconciliation",
            [
                *dom,
                Not(And(
                    ss["addBackCents"] >= 0,
                    Implies(has_8815, ss["addBackCents"] == max_adopt + max_poss),
                    Implies(Not(has_8815), ss["addBackCents"] == _max2(_line_nonneg(ib, mode), _line_nonneg(fb, mode)) + max_adopt + max_poss),
                )),
            ],
        )
        ira = ira_magi_overlap_model(bm, ib, fi, fp, ia, f8a, f5a, mode)
        f8815_cap = _min2(_line_nonneg(fi, mode), _line_nonneg(fp, mode))
        prove(
            f"ira-deduction MAGI Form 8815 overlap {mode} prevents double-counting savings bond interest and adoption benefits",
            [
                *dom,
                Not(And(
                    ira["magiCents"] >= bm,
                    ira["magiCents"] <= bm + _line_nonneg(ib, mode) + max_adopt,
                    Implies(f8815_cap >= _line_nonneg(ib, mode), ira["magiCents"] == bm + max_adopt),
                )),
            ],
        )

    pr, f4 = Ints("maPr maF4563")
    for mode in ROUNDING_MODES:
        total = territory_total(pr, f4, sp, fp5, mode)
        itemized = _line_nonneg(pr, mode) + _line_nonneg(f4, mode)
        prove(
            f"territory exclusion {mode} matching raw entries keep the itemized Schedule 8812 total",
            [*dom, pr >= 0, f4 >= 0, itemized > 0, Or(sp == 0, sp == pr + f4), Or(fp5 == 0, fp5 == pr + f4), Not(total == itemized)],
        )
        prove(
            f"territory exclusion {mode} total never falls below the itemized Schedule 8812 lines",
            [*dom, pr >= 0, f4 >= 0, Not(total >= itemized)],
        )
    expect_counterexample(
        "territory exclusion wholeDollar comparison of separately rounded lines rejects matching raw entries",
        [
            pr > 0, f4 > 0, sp == pr + f4,
            _line_nonneg(pr, "wholeDollar") + _line_nonneg(f4, "wholeDollar") != _line_nonneg(sp, "wholeDollar"),
        ],
    )

    bad_ss_8815 = social_security_addback_model(
        ib, fb, fp, fi, fq, ia, f8a, f5a, sp, fp5, "cents", omit_bond_when_f8815_active=False,
    )
    expect_counterexample(
        "social-security MAGI add-back mutant double-counting manual savings bond interest when Form 8815 is active",
        [*dom, fp > 0, ib > 0, bad_ss_8815["addBackCents"] > _max3(ia, f8a, f5a) + _max2(sp, fp5)],
    )
    bad_ss_poss = social_security_addback_model(
        ib, fb, fp, fi, fq, ia, f8a, f5a, sp, fp5, "cents", include_possession=False,
    )
    expect_counterexample(
        "social-security MAGI add-back mutant omitting IRC 931/933 possession income exclusion",
        [*dom, sp > 0, bad_ss_poss["addBackCents"] < _max2(sp, fp5)],
    )
    bad_sl_8815 = student_loan_addback_model(
        ib, fb, fp, fi, fq, fa, ia, f8a, f5a, "cents", use_f8815_when_active=False,
    )
    expect_counterexample(
        "student-loan MAGI add-back mutant ignoring active Form 8815 applied exclusion",
        [*dom, fp > 0, ib > fa, bad_sl_8815["addBackCents"] != fa + _max3(ia, f8a, f5a)],
    )
    bad_ira_ov = ira_magi_overlap_model(
        bm, ib, fi, fp, ia, f8a, f5a, "cents", deduct_8815_overlap=False,
    )
    expect_counterexample(
        "ira-deduction MAGI mutant double-counting Form 8815 savings bond interest",
        [*dom, ib > 0, fi >= ib, fp >= ib, bad_ira_ov["magiCents"] > bm + _max3(ia, f8a, f5a)],
    )
    bad_ira_adopt = ira_magi_overlap_model(
        bm, ib, fi, fp, ia, f8a, f5a, "cents", dedupe_adoption_max=False,
    )
    expect_counterexample(
        "ira-deduction MAGI mutant summing duplicate adoption benefits instead of taking max",
        [*dom, ia > 0, f8a > 0, bad_ira_adopt["magiCents"] > bm + ib + _max3(ia, f8a, f5a)],
    )
    cap, roth_magi, r_start, r_end = Ints("iraCap iraRothMagi iraRStart iraREnd")
    roth_dom = [cap >= 0, roth_magi >= 0, r_start >= 0, r_end > r_start]
    roth = ira_roth_phaseout_model(cap, roth_magi, r_start, r_end)
    prove(
        "ira-deduction Roth phaseout bounds and $200 partial-deduction floor",
        [
            *roth_dom,
            Not(And(
                roth["rothPhaseoutLimitCents"] >= 0,
                roth["rothPhaseoutLimitCents"] <= cap,
                Implies(roth_magi <= r_start, roth["rothPhaseoutLimitCents"] == cap),
                Implies(roth_magi >= r_end, roth["rothPhaseoutLimitCents"] == 0),
                Implies(
                    And(cap > 0, roth_magi > r_start, roth_magi < r_end),
                    roth["rothPhaseoutLimitCents"] >= _min2(cap, IntVal(MIN_PARTIAL_DEDUCTION_CENTS)),
                ),
            )),
        ],
    )
    bad_roth_ceil = ira_roth_phaseout_model(cap, roth_magi, r_start, r_end, ceiling_offset=2)
    expect_counterexample(
        "ira-deduction Roth phaseout mutant using ceiling offset 2 instead of 1 on compensation-capped limit",
        [
            *roth_dom,
            r_start == 0,
            r_end == 1_000_000,
            cap == 249_001,
            roth_magi == 248_999,
            bad_roth_ceil["rothPhaseoutLimitCents"] != roth["rothPhaseoutLimitCents"],
        ],
    )
