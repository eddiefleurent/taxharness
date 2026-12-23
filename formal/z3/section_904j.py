"""Bounded Z3 proofs and concrete evaluator for the IRC 904(j) direct-credit election versus Form 1116."""

from __future__ import annotations

from z3 import And, BoolVal, If, Ints, IntVal, Not, Or

from common import concrete_values


def _max0(value):
    return If(value > 0, value, IntVal(0))


def section_904j_model(paid, tax, cap, prior, credit, eligible, *, cap_by_tax: bool = True):
    """904(j)(1): no section 904 limitation and no carryover; the credit is the foreign tax paid up to regular tax."""
    paid0 = _max0(paid)
    direct = If(paid0 < _max0(tax), paid0, _max0(tax)) if cap_by_tax else paid0
    forfeited = paid0 - direct
    return {
        "direct": direct,
        "forfeited": forfeited,
        "directWarning": And(eligible, forfeited > 0),
        "electionWarning": And(paid <= cap, prior <= 0, direct > credit),
    }


def section_904j_expected(case: dict) -> dict:
    m = section_904j_model(
        IntVal(case["paid"]), IntVal(case["tax"]), IntVal(case["cap"]), IntVal(case["prior"]), IntVal(case["credit"]),
        BoolVal(case["eligible"]),
    )
    v = concrete_values(m)
    return {"direct": v["direct"], "forfeited": v["forfeited"], "warnings": [bool(v["directWarning"]), bool(v["electionWarning"])]}


def section_904j_cases() -> list[dict]:
    def c(paid, tax, cap=30_000, prior=0, credit=0, carry=0, eligible=True):
        return {"paid": paid, "tax": tax, "cap": cap, "prior": prior, "credit": credit, "carry": carry, "eligible": eligible}

    return [
        c(25_000, 10_000),
        c(25_000, 10_000, eligible=False),
        c(25_000, 25_000),
        c(25_000, 25_001),
        c(25_000, 24_999),
        c(0, 10_000),
        c(-5, 10_000),
        c(25_000, -1),
        c(25_000, 100_000, credit=10_000, carry=15_000),
        c(25_000, 100_000, credit=25_000),
        c(25_000, 100_000, credit=24_999, carry=1),
        c(30_000, 100_000, credit=0, carry=30_000),
        c(30_001, 100_000, credit=0, carry=30_001),
        c(60_000, 100_000, cap=60_000, credit=40_000, carry=20_000),
        c(25_000, 100_000, prior=1, credit=10_000, carry=15_001),
        c(25_000, 100_000, prior=0, credit=10_000, carry=15_000, eligible=False),
        c(1, 1, cap=1, credit=0, carry=1),
    ]


def prove_section_904j(prove, expect_counterexample) -> None:
    paid, tax, cap, prior, credit = Ints("s904jPaid s904jTax s904jCap s904jPrior s904jCredit")
    bound = 10**9
    domain = And(paid >= -bound, paid <= bound, tax >= -bound, tax <= bound, cap >= 0, cap <= bound, prior >= 0, credit >= 0, credit <= paid)
    m = section_904j_model(paid, tax, cap, prior, credit, BoolVal(True))
    prove("904(j) direct credit never exceeds foreign tax paid or regular tax", [domain, Or(m["direct"] > _max0(paid), m["direct"] > _max0(tax))])
    prove("904(j) direct credit plus forfeited tax equals foreign tax paid", [domain, paid >= 0, m["direct"] + m["forfeited"] != paid])
    prove("904(j) forfeiture warning fires exactly when paid tax exceeds regular tax", [domain, paid >= 0, m["directWarning"] != (paid > _max0(tax))])
    prove("904(j) election advisory requires the cap, no prior carryover and a larger current credit", [
        domain, m["electionWarning"], Or(paid > cap, prior > 0, m["direct"] <= credit),
    ])
    prove("904(j) election advisory never fires when Form 1116 credit already equals the paid tax", [
        domain, credit == paid, m["electionWarning"],
    ])
    loose = section_904j_model(paid, tax, cap, prior, credit, BoolVal(True), cap_by_tax=False)
    expect_counterexample("904(j) direct credit without the regular-tax ceiling", [domain, Not(loose["direct"] <= _max0(tax))])
