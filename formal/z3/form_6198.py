"""Bounded Z3 proofs and concrete evaluator for Form 6198 at-risk limits and IRC 465(e) recapture."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import concrete_values
from form_7203 import Contracts, pro_rata_shares


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def _sum(values):
    total = IntVal(0)
    for value in values:
        total = total + value
    return total


def _allocate_tier(remaining, weights, *, ctx: Contracts | None = None):
    tier_total = _sum(weights)
    tier_allowed = _min(remaining, tier_total)
    used = pro_rata_shares(tier_allowed, weights, ctx=ctx)
    return used, remaining - tier_allowed


def _resolve_prior(prior_nonded, prior_by_tier):
    if prior_by_tier is None:
        return IntVal(0), IntVal(0), prior_nonded, IntVal(0)
    cap, s1231, ord_base, pref = prior_by_tier
    rem = _max0(prior_nonded - (cap + s1231 + ord_base + pref))
    return cap, s1231, ord_base + rem, pref


def form_6198_model(
    ordinary, disposition, section1231_loss, other_income, other_ded, tax_pref, prior_nonded, begin, inc, dec, prior_allowed, prior_recapture, *,
    prior_by_tier=None, cap_recapture: bool = True, floor_at_risk: bool = True, flat_pro_rata: bool = False, ctx: Contracts | None = None,
):
    p_cap, p_1231, p_ord, p_pref = _resolve_prior(prior_nonded, prior_by_tier)
    prior_total = p_cap + p_1231 + p_ord + p_pref
    line2 = disposition - section1231_loss
    line4 = -(other_ded + tax_pref + prior_total)
    line5 = ordinary + line2 + other_income + line4
    line10a = begin + inc - dec
    line10b = _max0(line10a) if floor_at_risk else line10a
    loss = _max0(-line5)
    line21 = _min(loss, line10b)
    room = _max0(prior_allowed - prior_recapture)
    recapture = If(line10a >= 0, IntVal(0), _min(-line10a, room) if cap_recapture else -line10a)
    income = _max0(ordinary) + _max0(disposition) + other_income
    cap_cur = _max0(-disposition)
    ord_cur = _max0(-ordinary)
    budget = income + line21
    if flat_pro_rata:
        flat_items = [cap_cur + p_cap, section1231_loss + p_1231, ord_cur + other_ded + p_ord, tax_pref + p_pref]
        used_tier = pro_rata_shares(budget, flat_items, ctx=ctx)
        cur_used = [used_tier[0], used_tier[1], used_tier[2], used_tier[3]]
        prior_used = [IntVal(0), IntVal(0), IntVal(0), IntVal(0)]
        items = flat_items
    else:
        u1, r1 = _allocate_tier(budget, [cap_cur, p_cap], ctx=ctx)
        u2, r2 = _allocate_tier(r1, [section1231_loss, p_1231], ctx=ctx)
        u3, r3 = _allocate_tier(r2, [ord_cur, other_ded, p_ord], ctx=ctx)
        u4, _ = _allocate_tier(r3, [tax_pref, p_pref], ctx=ctx)
        items = [cap_cur + p_cap, section1231_loss + p_1231, ord_cur + other_ded + p_ord, tax_pref + p_pref]
        used_tier = [_sum(u1), _sum(u2), _sum(u3), _sum(u4)]
        cur_used = [u1[0], u2[0], u3[0] + u3[1], u4[0]]
        prior_used = [u1[1], u2[1], u3[2], u4[1]]
    carry = [a - u for a, u in zip(items, used_tier, strict=True)]
    carry_by_tier = [carry[0], carry[1], carry[2] + recapture, carry[3]]
    total_carry = _sum(carry_by_tier)
    return {
        "line2": line2, "line4": line4, "line5": line5, "line10a": line10a, "line21": line21, "loss": loss,
        "recapture": recapture, "items": items, "used": used_tier, "carry": carry,
        "currentUsedByTier": cur_used, "priorUsedByTier": prior_used, "carryByTier": carry_by_tier,
        "totalCarry": total_carry, "next": _max0(line10a - line21 + recapture),
        "allowedToDate": prior_allowed + line21, "recaptureToDate": prior_recapture + recapture,
    }


FIELDS = (
    "ordinary", "disposition", "section1231Loss", "otherIncome", "otherDed", "taxPref",
    "priorNonded", "begin", "inc", "dec", "priorAllowed", "priorRecapture",
)


def form_6198_expected(case: dict) -> dict:
    pb = case.get("priorCarryovers")
    prior_by_tier = (
        tuple(IntVal(pb.get(k, 0)) for k in ("capital", "section1231", "ordinary", "taxPreference"))
        if pb is not None else None
    )
    m = form_6198_model(*(IntVal(case.get(k, 0)) for k in FIELDS), prior_by_tier=prior_by_tier)
    keys = {k: m[k] for k in ("line2", "line4", "line5", "line10a", "line21", "recapture", "totalCarry", "next", "allowedToDate", "recaptureToDate")}
    for i in range(4):
        keys[f"carry{i}"] = m["carry"][i]
        keys[f"cur{i}"] = m["currentUsedByTier"][i]
        keys[f"pri{i}"] = m["priorUsedByTier"][i]
        keys[f"cbt{i}"] = m["carryByTier"][i]
    v = concrete_values(keys)
    return {
        **{k: v[k] for k in ("line2", "line4", "line5", "line10a", "line21", "recapture", "totalCarry", "next", "allowedToDate", "recaptureToDate")},
        "carry": [v[f"carry{i}"] for i in range(4)],
        "currentUsedByTier": [v[f"cur{i}"] for i in range(4)],
        "priorUsedByTier": [v[f"pri{i}"] for i in range(4)],
        "carryByTier": [v[f"cbt{i}"] for i in range(4)],
        "warnings": int(v["recapture"] > 0),
    }


def prove_form_6198(prove, expect_counterexample) -> None:
    ordinary, disposition = Ints("f6Ordinary f6Disposition")
    s1231, oi, od, tp, pn, begin, inc, dec, pa, pr = Ints(
        "f6S1231 f6OtherInc f6OtherDed f6TaxPref f6PriorNonded f6Begin f6Inc f6Dec f6PriorAllowed f6PriorRecapture"
    )
    p_cap, p_1231, p_ord, p_pref = Ints("f6PCap f6P1231 f6POrd f6PPref")
    bound = 10**9
    domain = And(
        ordinary >= -bound, ordinary <= bound, disposition >= -bound, disposition <= bound,
        *[And(x >= 0, x <= bound) for x in (s1231, oi, od, tp, pn, begin, inc, dec, pa, pr, p_cap, p_1231, p_ord, p_pref)],
        pr <= pa,
    )
    args = (ordinary, disposition, s1231, oi, od, tp, pn, begin, inc, dec, pa, pr)
    pbt = (p_cap, p_1231, p_ord, p_pref)
    ctx = Contracts("f6c")
    m = form_6198_model(*args, prior_by_tier=pbt, ctx=ctx)
    prove(
        "Form 6198 line 21 deducts no more than the loss or the nonnegative amount at risk, and the rest carries forward",
        [
            domain, *ctx.constraints,
            Not(And(m["line21"] >= 0, m["line21"] <= m["loss"], m["line21"] <= _max0(m["line10a"]), m["totalCarry"] == m["loss"] - m["line21"] + m["recapture"])),
        ],
    )
    monotonicity = And(
        *[Implies(m["carry"][i] > 0, m["used"][j] == 0) for i in range(4) for j in range(i + 1, 4)],
    )
    prove(
        "Form 6198 four-tier ordering never allows a lower tier while a higher tier has disallowed loss (Prop. Reg. 1.465-38(a))",
        [domain, *ctx.constraints, Not(monotonicity)],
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
    pctx = Contracts("f6p")
    flat = form_6198_model(*args, prior_by_tier=pbt, flat_pro_rata=True, ctx=pctx)
    expect_counterexample(
        "Form 6198 flat pro-rata mutant allows ordinary loss while capital loss is still disallowed",
        [domain, *pctx.constraints, flat["carry"][0] > 0, flat["used"][2] > 0],
    )
