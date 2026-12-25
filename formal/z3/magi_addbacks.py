"""Z3 proofs and Bun sync evaluators for student-loan MAGI add-backs and IRA MAGI Form 8815 overlap."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_cents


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
    return cases


def prove_magi_addbacks(prove, expect_counterexample) -> None:
    ib, fb, fp, fi, fq, fa, ia, f8a, f5a, bm = Ints(
        "maIb maFb maFp maFi maFq maFa maIa maF8a maF5a maBm"
    )
    dom = [ib >= 0, fb >= 0, fp >= 0, fi >= 0, fq >= 0, fa >= 0, ia >= 0, f8a >= 0, f5a >= 0, bm >= 0]
    for mode in ROUNDING_MODES:
        sl = student_loan_addback_model(ib, fb, fp, fi, fq, fa, ia, f8a, f5a, mode)
        has_8815 = Or(_line_nonneg(fp, mode) > 0, _line_nonneg(fi, mode) > 0, _line_nonneg(fq, mode) > 0)
        max_adopt = _max3(_line_nonneg(ia, mode), _line_nonneg(f8a, mode), _line_nonneg(f5a, mode))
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
