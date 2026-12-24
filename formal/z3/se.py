"""Z3 proofs and model for Schedule SE self-employment tax and Form 1099-MISC SE routing."""

from __future__ import annotations

from z3 import And, Bools, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import (
    OASDI_BASES,
    ROUNDING_MODES,
    concrete_values,
    expect_counterexample,
    nonnegative_line,
    prove,
    rate_nonnegative,
    zmax,
    zmin,
)

_OWNER_CODE = {None: 0, "primary": 1, "spouse": 2}
_CODE_OWNER = {1: "primary", 2: "spouse"}


def se_model(profit, box3, cap, mode: str, *, coordinate_wages=True):
    owner_wages = nonnegative_line(box3, mode)
    raw_net = rate_nonnegative(zmax(0, profit), 9235, 10_000, mode)
    net = If(raw_net >= 40_000, raw_net, 0)
    oasdi_base = zmin(net, zmax(0, cap - owner_wages) if coordinate_wages else cap)
    tax = rate_nonnegative(oasdi_base, 124, 1_000, mode) + rate_nonnegative(net, 29, 1_000, mode)
    return {
        "rawNet": raw_net, "ownerWages": owner_wages, "oasdiBase": oasdi_base,
        "seNetEarningsCents": net, "seTaxCents": tax,
        "deductibleHalfSeTaxCents": rate_nonnegative(tax, 1, 2, mode),
    }


def form_1099_misc_model(
    b1,
    b2,
    b3,
    b5,
    b6,
    b8,
    subject_se,
    box6_se_false,
    explicit_owner,
    sched_c_owner,
    *,
    include_box6_owner: bool = True,
):
    """Form 1099-MISC Box 1/2/3/5/6/8 Schedule SE vs. Schedule 1 line 8z routing and owner attribution.

    Owner codes: 0 = omitted, 1 = primary, 2 = spouse (sched_c_owner is 1 or 2).
    """
    se_general = If(subject_se, b1 + b2 + b3 + b8, IntVal(0))
    box6_se = If(Not(box6_se_false), b6, IntVal(0))
    se_cents = se_general + b5 + box6_se
    other_general = If(Not(subject_se), b3 + b8, IntVal(0))
    box6_other = If(box6_se_false, b6, IntVal(0))
    other_cents = other_general + box6_other
    has_sched_c = Or(subject_se, b5 > 0, And(b6 > 0, Not(box6_se_false))) if include_box6_owner else Or(subject_se, b5 > 0)
    owner = If(explicit_owner != 0, explicit_owner, If(has_sched_c, sched_c_owner, IntVal(1)))
    return {
        "seCents": se_cents,
        "otherIncomeCents": other_cents,
        "hasScheduleC": has_sched_c,
        "ownerCode": owner,
    }


def misc_se_expected(case: dict) -> dict:
    m = case["misc"]
    res = form_1099_misc_model(
        IntVal(m.get("box1RentsCents", 0)),
        IntVal(m.get("box2RoyaltiesCents", 0)),
        IntVal(m.get("box3OtherIncomeCents", 0)),
        IntVal(m.get("box5FishingBoatProceedsCents", 0)),
        IntVal(m.get("box6MedicalHealthCarePaymentsCents", 0)),
        IntVal(m.get("box8SubstitutePaymentsCents", 0)),
        BoolVal(m.get("subjectToSeTax") is True),
        BoolVal(m.get("box6SubjectToSeTax") is False),
        IntVal(_OWNER_CODE[m.get("owner")]),
        IntVal(_OWNER_CODE[case["scheduleCOwner"]]),
    )
    vals = concrete_values({"seCents": res["seCents"], "otherIncomeCents": res["otherIncomeCents"], "ownerCode": res["ownerCode"]})
    return {
        "seCents": vals["seCents"],
        "otherIncomeCents": vals["otherIncomeCents"],
        "owner": _CODE_OWNER[vals["ownerCode"]],
    }


def prove_se() -> None:
    profit, box3, cap, higher_profit = Ints("profit box3 oasdiCap higherProfit")
    domain = [box3 >= 0, cap >= 0]
    for mode in ROUNDING_MODES:
        se = se_model(profit, box3, cap, mode)
        prove(f"schedule-se {mode} owner W-2 wages and SE earnings share the OASDI wage base", [
            *domain, Not(And(se["oasdiBase"] >= 0, se["oasdiBase"] + zmin(se["ownerWages"], cap) <= cap)),
        ])
        higher = se_model(higher_profit, box3, cap, mode)
        prove(f"schedule-se {mode} tax is nondecreasing in Schedule C profit", [
            *domain, higher_profit >= profit, higher["seTaxCents"] < se["seTaxCents"],
        ], tactic=("purify-arith", "smt"))
    uncoordinated = se_model(profit, box3, OASDI_BASES[2026], "cents", coordinate_wages=False)
    expect_counterexample("schedule-se ignoring the business owner's W-2 Box 3 wages", [
        box3 >= 0,
        uncoordinated["oasdiBase"] + zmin(uncoordinated["ownerWages"], OASDI_BASES[2026]) > OASDI_BASES[2026],
    ])
    b1, b2, b3, b5, b6, b8, exp_owner, sc_owner = Ints("mB1 mB2 mB3 mB5 mB6 mB8 mExpOwner mScOwner")
    subj_se, box6_false = Bools("mSubjSe mBox6False")
    misc_dom = [
        *[x >= 0 for x in (b1, b2, b3, b5, b6, b8)],
        Or(exp_owner == 0, exp_owner == 1, exp_owner == 2),
        Or(sc_owner == 1, sc_owner == 2),
    ]
    misc = form_1099_misc_model(b1, b2, b3, b5, b6, b8, subj_se, box6_false, exp_owner, sc_owner)
    prove(
        "form-1099-misc Box 3/5/6/8 conservation across Schedule SE and Schedule 1 line 8z",
        [
            *misc_dom,
            Not(
                And(
                    misc["seCents"] >= 0,
                    misc["otherIncomeCents"] >= 0,
                    misc["seCents"] + misc["otherIncomeCents"] == b3 + b5 + b6 + b8 + If(subj_se, b1 + b2, IntVal(0)),
                    Implies(And(b1 == 0, b2 == 0, b3 == 0, b6 == 0, b8 == 0), And(misc["seCents"] == b5, misc["otherIncomeCents"] == 0)),
                    Implies(
                        And(b1 == 0, b2 == 0, b3 == 0, b5 == 0, b8 == 0),
                        If(box6_false, And(misc["seCents"] == 0, misc["otherIncomeCents"] == b6), And(misc["seCents"] == b6, misc["otherIncomeCents"] == 0)),
                    ),
                )
            ),
        ],
    )
    prove(
        "form-1099-misc owner attribution preserves explicit owner and routes Schedule C boxes to scheduleCOwner",
        [
            *misc_dom,
            Not(
                And(
                    Implies(exp_owner != 0, misc["ownerCode"] == exp_owner),
                    Implies(And(exp_owner == 0, misc["hasScheduleC"]), misc["ownerCode"] == sc_owner),
                    Implies(And(exp_owner == 0, Not(misc["hasScheduleC"])), misc["ownerCode"] == 1),
                )
            ),
        ],
    )
    broken_owner = form_1099_misc_model(b1, b2, b3, b5, b6, b8, subj_se, box6_false, exp_owner, sc_owner, include_box6_owner=False)
    expect_counterexample(
        "form-1099-misc owner mutant ignoring Box 6 misroutes spouse Box 6 income to primary",
        [*misc_dom, exp_owner == 0, sc_owner == 2, b6 > 0, Not(box6_false), broken_owner["ownerCode"] != 2],
    )
