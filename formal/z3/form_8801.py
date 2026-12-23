"""Bounded Z3 proofs and concrete evaluator for the Form 8801 minimum tax credit (IRC 53)."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import concrete_values, z3_line

DEFERRAL_FIELDS = ("depreciation", "passive", "lossLimitations", "idc", "other")


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def deferral_cents(prefs: dict | None, mode: str):
    if prefs is None:
        return IntVal(0)
    total = IntVal(0)
    for key in DEFERRAL_FIELDS:
        total = total + z3_line(IntVal(prefs.get(key, 0)), mode)
    return total


def form_8801_model(amt, available, used, net_regular, tmt, exclusion_tmt, regular_for_amt, *, floor_line11: bool = True):
    raw11 = exclusion_tmt - regular_for_amt
    line11 = _max0(raw11) if floor_line11 else raw11
    generated = _max0(amt - line11)
    carry = available - used
    return {
        "line11": line11, "generated": generated, "carry": carry, "limit": _max0(net_regular - tmt),
        "next": carry + generated,
    }


def _year(value: str | None) -> int | None:
    if not value or len(value) < 4 or not value[:4].isdigit():
        return None
    return int(value[:4])


def iso_warning(case: dict) -> bool:
    for fact in case.get("facts", []):
        lot = next((lot for lot in case.get("lots", []) if lot["id"] == fact["lotId"]), None)
        sold = _year(lot.get("dateSold") if lot else None)
        acquired = _year(fact.get("acquiredDate") or (lot.get("dateAcquired") if lot else None))
        if fact["plan"] == "iso" and sold is not None and acquired is not None and sold > acquired:
            return True
    return False


def form_8801_expected(case: dict) -> dict:
    m = form_8801_model(*(IntVal(case[k]) for k in ("amt", "available", "used", "netRegular", "tmt", "exclusionTmt", "regularForAmt")))
    terms = {k: m[k] for k in ("line11", "generated", "carry", "limit", "next")}
    terms["deferral"] = deferral_cents(case.get("prefs"), case.get("mode", "cents"))
    terms["exclusionOther"] = IntVal(case.get("otherPrefs", 0)) - terms["deferral"]
    v = concrete_values(terms)
    present = case["available"] > 0 or v["generated"] > 0
    return {
        "line11": v["line11"], "generated": v["generated"], "carry": v["carry"], "limit": v["limit"], "next": v["next"],
        "allowed": case["used"], "present": present, "deferral": v["deferral"], "exclusionOther": v["exclusionOther"],
        "exclusionIso": 0, "exclusionCredit": 0, "isoWarning": iso_warning(case),
    }


def prove_form_8801(prove, expect_counterexample) -> None:
    amt, available, used, net_regular, tmt, excl, regular = Ints("mtcAmt mtcAvail mtcUsed mtcNetReg mtcTmt mtcExcl mtcRegular")
    bound = 10**10
    domain = And(
        *[And(x >= 0, x <= bound) for x in (amt, available, used, net_regular, tmt, excl, regular)],
        used <= available, amt == _max0(tmt - regular), excl <= tmt,
    )
    m = form_8801_model(amt, available, used, net_regular, tmt, excl, regular)
    prove(
        "Form 8801 credit generated is never negative and never exceeds this year's AMT",
        [domain, Not(And(m["generated"] >= 0, m["generated"] <= amt))],
    )
    prove(
        "Form 8801 generates no credit when exclusion items alone produce the whole tentative minimum tax",
        [domain, excl == tmt, Not(m["generated"] == 0)],
    )
    prove(
        "Form 8801 next-year credit is the unused prior credit plus the credit generated this year, and is never negative",
        [domain, Not(And(m["next"] == available - used + m["generated"], m["next"] >= 0, m["carry"] >= 0))],
    )
    prove(
        "Form 8801 credit generated plus the net minimum tax on exclusion items accounts for the whole AMT whenever exclusion tax is at most the AMT",
        [domain, Not(Implies(m["line11"] <= amt, m["generated"] + m["line11"] == amt))],
    )
    bad = form_8801_model(amt, available, used, net_regular, tmt, excl, regular, floor_line11=False)
    expect_counterexample(
        "Form 8801 mutant without the zero floor on line 11 generates more credit than the AMT",
        [domain, bad["generated"] > amt],
    )
