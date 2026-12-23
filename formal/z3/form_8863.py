"""Z3 proofs and concrete evaluator for Form 8863 Education Credits (AOTC & LLC)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values
from tapers import taper_ratio_model

AOTC_FIRST_TIER = 200_000
AOTC_SECOND_TIER = 200_000
AOTC_MAX_PER_STUDENT = 250_000
LLC_EXPENSE_CAP = 1_000_000

FORM_8863_PHASEOUT: dict[str, tuple[bool, int, int]] = {
    "single": (True, 8_000_000, 9_000_000),
    "hoh": (True, 8_000_000, 9_000_000),
    "mfj": (True, 16_000_000, 18_000_000),
    "mfs": (False, 0, 0),
}


def _student_aotc(is_aotc, eligible, expenses, mode: str):
    exp_l = _line_nonneg(expenses, mode)
    first = _min2(IntVal(AOTC_FIRST_TIER), exp_l)
    second = _min2(IntVal(AOTC_SECOND_TIER), _max0(exp_l - AOTC_FIRST_TIER))
    credit = first + _round_nonneg(second, 4, mode)
    return If(And(is_aotc, eligible), credit, IntVal(0))


def _phase_out(tentative, agi, status: str, mode: str, *, enforce_mfs: bool = True):
    eligible, start_c, end_c = FORM_8863_PHASEOUT["single"] if (status == "mfs" and not enforce_mfs) else FORM_8863_PHASEOUT[status]
    if not eligible:
        return IntVal(0)
    taper_rounding = "wholeDollar" if mode == "wholeDollar" else "halfUp"
    max_c = _line_nonneg(tentative, mode)
    phased = taper_ratio_model(max_c, IntVal(0), agi, IntVal(start_c), IntVal(end_c - start_c), taper_rounding, "remaining")
    return If(tentative <= 0, IntVal(0), phased)


def form_8863_model(
    students: list[tuple],
    agi,
    tax_limit,
    kiddie_ineligible,
    status: str,
    mode: str,
    *,
    enforce_mfs: bool = True,
    cap_llc: bool = True,
    enforce_kiddie_gate: bool = True,
    cap_nonrefundable: bool = True,
    refundable_share_num: int = 2,
):
    per_student_aotc = [_student_aotc(is_aotc, elig, exp, mode) for is_aotc, elig, exp in students]
    tentative_aotc = sum(per_student_aotc, IntVal(0))
    raw_llc_exp = sum(
        (If(Not(is_aotc), _line_nonneg(exp, mode), IntVal(0)) for is_aotc, _, exp in students),
        IntVal(0),
    )
    llc_exp = _min2(IntVal(LLC_EXPENSE_CAP), raw_llc_exp) if cap_llc else raw_llc_exp
    tentative_llc = _round_nonneg(llc_exp, 5, mode)

    phased_aotc = _phase_out(tentative_aotc, agi, status, mode, enforce_mfs=enforce_mfs)
    phased_llc = _phase_out(tentative_llc, agi, status, mode, enforce_mfs=enforce_mfs)
    raw_ref_aotc = _round_nonneg(phased_aotc * refundable_share_num, 5, mode)
    ref_aotc = If(kiddie_ineligible, IntVal(0), raw_ref_aotc) if enforce_kiddie_gate else raw_ref_aotc
    nonref_aotc_tent = phased_aotc - ref_aotc
    tent_nonref = nonref_aotc_tent + phased_llc
    nonref_credit = _min2(_max0(tax_limit), tent_nonref) if cap_nonrefundable else tent_nonref
    eligible_count = sum((If(And(is_aotc, elig), IntVal(1), IntVal(0)) for is_aotc, elig, _ in students), IntVal(0))
    return {
        "perStudentAotc": per_student_aotc,
        "eligibleAotcStudentCount": eligible_count,
        "tentativeAotcCents": tentative_aotc,
        "llcQualifiedExpensesCents": llc_exp,
        "tentativeLlcCents": tentative_llc,
        "phasedOutAotcCents": phased_aotc,
        "phasedOutLlcCents": phased_llc,
        "refundableAotcCents": ref_aotc,
        "nonrefundableAotcTentativeCents": nonref_aotc_tent,
        "tentativeNonrefundableCents": tent_nonref,
        "nonrefundableCreditCents": nonref_credit,
    }


def form_8863_expected(case: dict) -> dict:
    students = [
        (
            BoolVal(s["creditType"] == "aotc"),
            BoolVal(s.get("meetsAotcEligibility", True)),
            IntVal(s["qualifiedExpensesCents"]),
        )
        for s in case["students"]
    ]
    model = form_8863_model(
        students,
        IntVal(case["agi"]),
        IntVal(case["taxLimit"]),
        BoolVal(case.get("underAge24KiddieTaxIneligible", False)),
        case["status"],
        case["mode"],
    )
    vals = concrete_values({k: v for k, v in model.items() if k != "perStudentAotc"})
    vals["perStudentAotcCents"] = [concrete_values({"v": v})["v"] for v in model["perStudentAotc"]]
    vals["studentTotals"] = [
        {"id": s["id"], "tentativeAotcCents": v}
        for s, v in zip(case["students"], vals["perStudentAotcCents"], strict=True)
    ]
    eligible, start_c, end_c = FORM_8863_PHASEOUT[case["status"]]
    vals["filingStatusEligible"] = eligible
    vals["magiCents"] = case["agi"]
    vals["section911AddBackCents"] = 0
    vals["phaseoutStartCents"] = start_c
    vals["phaseoutEndCents"] = end_c
    return vals


def prove_form_8863(prove, expect_counterexample) -> None:
    e1, e2, agi1, agi2, tlim, tent = Ints("f8863E1 f8863E2 f8863Agi1 f8863Agi2 f8863Tlim f8863Tent")
    is_a1, el1, is_a2, el2, kiddie = Bool("f8863A1"), Bool("f8863El1"), Bool("f8863A2"), Bool("f8863El2"), Bool("f8863Kiddie")
    students = [(is_a1, el1, e1), (is_a2, el2, e2)]
    dom = [e1 >= 0, e2 >= 0]

    for mode in ROUNDING_MODES:
        for status, (eligible, _, end_c) in FORM_8863_PHASEOUT.items():
            m1 = form_8863_model(students, agi1, tlim, kiddie, status, mode)
            s1_aotc, s2_aotc = m1["perStudentAotc"]
            prove(
                f"form-8863 {status} {mode} AOTC/LLC bounds, MFS zeroing, 40% refundable split, and liability cap",
                [
                    *dom,
                    Not(And(
                        s1_aotc >= 0,
                        s1_aotc <= AOTC_MAX_PER_STUDENT,
                        s2_aotc >= 0,
                        s2_aotc <= AOTC_MAX_PER_STUDENT,
                        m1["tentativeAotcCents"] == s1_aotc + s2_aotc,
                        m1["llcQualifiedExpensesCents"] >= 0,
                        m1["llcQualifiedExpensesCents"] <= LLC_EXPENSE_CAP,
                        m1["tentativeLlcCents"] >= 0,
                        m1["tentativeLlcCents"] <= 200_000,
                        m1["phasedOutAotcCents"] >= 0,
                        m1["phasedOutAotcCents"] <= m1["tentativeAotcCents"],
                        m1["phasedOutLlcCents"] >= 0,
                        m1["phasedOutLlcCents"] <= m1["tentativeLlcCents"],
                        Implies(Not(BoolVal(eligible)), And(
                            m1["phasedOutAotcCents"] == 0,
                            m1["phasedOutLlcCents"] == 0,
                            m1["refundableAotcCents"] == 0,
                            m1["nonrefundableCreditCents"] == 0,
                        )),
                        Implies(And(BoolVal(eligible), agi1 >= end_c), And(
                            m1["phasedOutAotcCents"] == 0,
                            m1["phasedOutLlcCents"] == 0,
                        )),
                        Implies(kiddie, m1["refundableAotcCents"] == 0),
                        Implies(And(BoolVal(eligible), Not(kiddie)),
                                m1["refundableAotcCents"] == _round_nonneg(m1["phasedOutAotcCents"] * 2, 5, mode)),
                        m1["refundableAotcCents"] >= 0,
                        m1["refundableAotcCents"] <= m1["phasedOutAotcCents"],
                        m1["refundableAotcCents"] + m1["nonrefundableAotcTentativeCents"] == m1["phasedOutAotcCents"],
                        m1["tentativeNonrefundableCents"] == m1["nonrefundableAotcTentativeCents"] + m1["phasedOutLlcCents"],
                        m1["nonrefundableCreditCents"] >= 0,
                        m1["nonrefundableCreditCents"] <= m1["tentativeNonrefundableCents"],
                        m1["nonrefundableCreditCents"] <= _max0(tlim),
                    )),
                ],
            )
            p1 = _phase_out(tent, agi1, status, mode)
            p2 = _phase_out(tent, agi2, status, mode)
            prove(
                f"form-8863 {status} {mode} AGI antitonicity via taper_ratio_model",
                [tent >= 0, agi2 >= agi1, Not(p2 <= p1)],
            )

    bad_mfs = form_8863_model(students, agi1, tlim, kiddie, "mfs", "cents", enforce_mfs=False)
    expect_counterexample(
        "form-8863 missing MFS zeroing mutant allows education credit on MFS",
        [*dom, Not(And(bad_mfs["phasedOutAotcCents"] == 0, bad_mfs["phasedOutLlcCents"] == 0))],
    )
    uncapped_llc = form_8863_model(students, agi1, tlim, kiddie, "single", "cents", cap_llc=False)
    expect_counterexample(
        "form-8863 uncapped LLC mutant exceeds $10,000 expense cap",
        [*dom, Not(uncapped_llc["llcQualifiedExpensesCents"] <= LLC_EXPENSE_CAP)],
    )
    no_kiddie = form_8863_model(students, agi1, tlim, BoolVal(True), "single", "cents", enforce_kiddie_gate=False)
    expect_counterexample(
        "form-8863 missing kiddie-tax gate mutant grants refundable AOTC",
        [*dom, Not(no_kiddie["refundableAotcCents"] == 0)],
    )
    wrong_rate = form_8863_model(students, agi1, tlim, BoolVal(False), "single", "cents", refundable_share_num=1)
    expect_counterexample(
        "form-8863 20% refundable-share mutant falsifies the exact 40% refundable law",
        [*dom, Not(wrong_rate["refundableAotcCents"] == _round_nonneg(wrong_rate["phasedOutAotcCents"] * 2, 5, "cents"))],
    )
    no_cap_nr = form_8863_model(students, agi1, tlim, kiddie, "single", "cents", cap_nonrefundable=False)
    expect_counterexample(
        "form-8863 missing nonrefundable tax cap mutant exceeds tax liability",
        [*dom, Not(no_cap_nr["nonrefundableCreditCents"] <= _max0(tlim))],
    )
