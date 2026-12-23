"""Bounded Z3 proofs and concrete evaluator for Form 6198 at-risk limits and IRC 465(e) recapture."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import concrete_values
from form_7203 import Contracts, pro_rata_shares


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def form_6198_model(
    ordinary, disposition, other_income, other_ded, prior_nonded, begin, inc, dec, prior_allowed, prior_recapture, *,
    cap_recapture: bool = True, floor_at_risk: bool = True, ctx: Contracts | None = None,
):
    line5 = ordinary + disposition + other_income - other_ded - prior_nonded
    line10a = begin + inc - dec
    line10b = _max0(line10a) if floor_at_risk else line10a
    loss = _max0(-line5)
    line21 = _min(loss, line10b)
    room = _max0(prior_allowed - prior_recapture)
    recapture = If(line10a >= 0, IntVal(0), _min(-line10a, room) if cap_recapture else -line10a)
    income = _max0(ordinary) + _max0(disposition) + other_income
    items = [_max0(-ordinary), _max0(-disposition), other_ded + prior_nonded]
    used = pro_rata_shares(income + line21, items, ctx=ctx)
    carry = [a - u for a, u in zip(items, used, strict=True)]
    total_carry = carry[0] + carry[1] + carry[2] + recapture
    return {
        "line5": line5, "line10a": line10a, "line21": line21, "loss": loss, "recapture": recapture, "items": items, "used": used,
        "carry": carry, "totalCarry": total_carry, "next": _max0(line10a - line21 + recapture),
        "allowedToDate": prior_allowed + line21, "recaptureToDate": prior_recapture + recapture,
    }


FIELDS = (
    "ordinary", "disposition", "otherIncome", "otherDed", "priorNonded", "begin", "inc", "dec", "priorAllowed", "priorRecapture",
)


def form_6198_expected(case: dict) -> dict:
    m = form_6198_model(*(IntVal(case[k]) for k in FIELDS))
    keys = {k: m[k] for k in ("line5", "line10a", "line21", "recapture", "totalCarry", "next", "allowedToDate", "recaptureToDate")}
    for i, term in enumerate(m["carry"]):
        keys[f"carry{i}"] = term
    v = concrete_values(keys)
    return {
        **{k: v[k] for k in ("line5", "line10a", "line21", "recapture", "totalCarry", "next", "allowedToDate", "recaptureToDate")},
        "carry": [v[f"carry{i}"] for i in range(3)],
        "warnings": int(v["recapture"] > 0),
    }


def prove_form_6198(prove, expect_counterexample) -> None:
    ordinary, disposition = Ints("f6Ordinary f6Disposition")
    oi, od, pn, begin, inc, dec, pa, pr = Ints("f6OtherInc f6OtherDed f6PriorNonded f6Begin f6Inc f6Dec f6PriorAllowed f6PriorRecapture")
    bound = 10**9
    domain = And(
        ordinary >= -bound, ordinary <= bound, disposition >= -bound, disposition <= bound,
        *[And(x >= 0, x <= bound) for x in (oi, od, pn, begin, inc, dec, pa, pr)], pr <= pa,
    )
    args = (ordinary, disposition, oi, od, pn, begin, inc, dec, pa, pr)
    ctx = Contracts("f6c")
    m = form_6198_model(*args, ctx=ctx)
    prove(
        "Form 6198 line 21 deducts no more than the loss or the nonnegative amount at risk, and the rest carries forward",
        [
            domain, *ctx.constraints,
            Not(And(m["line21"] >= 0, m["line21"] <= m["loss"], m["line21"] <= _max0(m["line10a"]), m["totalCarry"] == m["loss"] - m["line21"] + m["recapture"])),
        ],
    )
    prove(
        "IRC 465(e) recapture happens only below zero at risk, stays within losses not yet recaptured, and blocks any current deduction",
        [
            domain, *ctx.constraints,
            Not(And(
                Implies(m["line10a"] >= 0, m["recapture"] == 0),
                m["recapture"] >= 0, m["recapture"] <= -_min(m["line10a"], IntVal(0)), m["recaptureToDate"] <= m["allowedToDate"],
                Implies(m["recapture"] > 0, m["line21"] == 0),
            )),
        ],
    )
    prove(
        "Form 6198 next-year amount at risk is never negative and is reduced by every loss deducted this year",
        [domain, *ctx.constraints, Not(And(m["next"] >= 0, Implies(m["line10a"] >= 0, m["next"] == m["line10a"] - m["line21"])))],
    )
    uctx = Contracts("f6u")
    loose = form_6198_model(*args, cap_recapture=False, ctx=uctx)
    expect_counterexample(
        "Form 6198 mutant without the 465(e)(2) limit recaptures more than was ever deducted",
        [domain, *uctx.constraints, loose["recaptureToDate"] > loose["allowedToDate"]],
    )
    fctx = Contracts("f6f")
    neg = form_6198_model(*args, floor_at_risk=False, ctx=fctx)
    expect_counterexample(
        "Form 6198 mutant without the line 10b zero floor reports a negative deductible loss",
        [domain, *fctx.constraints, neg["line21"] < 0],
    )
