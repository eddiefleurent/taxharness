"""Bounded Z3 proofs and concrete evaluator for K-1 net earnings from self-employment on Schedule SE."""

from __future__ import annotations

from z3 import And, BoolVal, If, Ints, IntVal, Not, Or

from common import OASDI_BASES, concrete_values
from form_7203 import Contracts, pro_rata_shares
from se import se_model
from z3_rounding import _line_signed


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def schedule_se_model(se14a, gp, gp_services, gp_capital, s179, *, partnership, limited, cap_limited=True):
    """IRC 1402(a) general partner (box 14A less claimed section 179, else box 4c) and 1402(a)(13) limited partner amounts."""
    split = Or(gp_services > 0, gp_capital > 0)
    services = If(split, gp_services, gp)
    capped = _min(_max0(se14a), services) if cap_limited else se14a
    limited_amount = If(split, services, capped)
    derived = And(se14a == 0, gp > 0)
    general_amount = If(se14a != 0, se14a - s179, If(derived, gp, IntVal(0)))
    amount = If(partnership, If(limited, limited_amount, general_amount), IntVal(0))
    excluded = If(And(partnership, limited), _max0(se14a - limited_amount), IntVal(0))
    return {"amount": amount, "derived": And(partnership, Not(limited), derived), "excluded": excluded, "split": split}


def half_se_share(half, other, k1, *, ctx: Contracts | None = None):
    return pro_rata_shares(half, [_max0(other), _max0(k1)], ctx=ctx)[1]


def owner_positive_se_total(k1_values: list, mode: str, *, includes_owner: bool = True):
    if not includes_owner:
        return IntVal(0)
    return sum((_max0(_line_signed(v, mode)) for v in k1_values), IntVal(0))


def k1_self_employment_expected(case: dict) -> dict:
    mode, mfj = case["mode"], case["status"] == "mfj"
    owners = ("primary", "spouse")
    raw = {o: sum(k.get("se", 0) for k in case["k1s"] if k.get("owner", "primary") == o) for o in owners}
    earned = {o: _line_signed(IntVal(raw[o]), mode) if (o == "primary" or mfj) else IntVal(0) for o in owners}
    pos_earned = {
        o: owner_positive_se_total(
            [IntVal(k.get("se", 0)) for k in case["k1s"] if k.get("owner", "primary") == o],
            mode,
            includes_owner=(o == "primary" or mfj),
        )
        for o in owners
    }
    others = {"primary": IntVal(case["pOther"]), "spouse": IntVal(case["sOther"])}
    extras = {"primary": IntVal(case.get("pExtraSe", 0)), "spouse": IntVal(0)}
    box3 = {"primary": IntVal(case["pBox3"]), "spouse": IntVal(case["sBox3"])}
    cap = IntVal(OASDI_BASES[case["year"]])
    terms = {}
    for o in owners:
        se = se_model(others[o] + earned[o] + extras[o], box3[o], cap, mode)
        terms[f"{o}Earned"] = earned[o]
        terms[f"{o}PosEarned"] = pos_earned[o]
        terms[f"{o}Tax"] = se["seTaxCents"]
        terms[f"{o}Half"] = se["deductibleHalfSeTaxCents"]
        terms[f"{o}Share"] = half_se_share(se["deductibleHalfSeTaxCents"], others[o], earned[o])
    v = concrete_values(terms)
    return {
        "earnings": [v["primaryEarned"], v["spouseEarned"]],
        "positiveEarnings": [v["primaryPosEarned"], v["spousePosEarned"]],
        "seTax": v["primaryTax"] + v["spouseTax"],
        "halfSe": v["primaryHalf"] + v["spouseHalf"],
        "k1Half": v["primaryShare"] + v["spouseShare"],
        "primaryK1Half": v["primaryShare"],
        "spouseK1Half": v["spouseShare"],
    }


def prove_k1_self_employment(prove, expect_counterexample) -> None:
    se14a, gp, gps, gpc, s179 = Ints("kseBox14a kseGp kseGpServices kseGpCapital kseS179")
    bound = 10**9
    domain = And(
        se14a >= -bound, se14a <= bound,
        *[And(x >= 0, x <= bound) for x in (gp, gps, gpc, s179)],
        Or(And(gps == 0, gpc == 0), gps + gpc == gp),
    )
    lp = schedule_se_model(se14a, gp, gps, gpc, s179, partnership=BoolVal(True), limited=BoolVal(True))
    prove(
        "K-1 limited partner Schedule SE earnings stay between zero and guaranteed payments for services (IRC 1402(a)(13))",
        [domain, Not(And(lp["amount"] >= 0, lp["amount"] <= gp, Or(Not(lp["split"]), lp["amount"] == gps)))],
    )
    general = schedule_se_model(se14a, gp, gps, gpc, s179, partnership=BoolVal(True), limited=BoolVal(False))
    prove(
        "K-1 general partner Schedule SE earnings equal box 14A reduced by the claimed section 179 deduction when box 14A is reported",
        [domain, se14a != 0, Not(general["amount"] == se14a - s179)],
    )
    corp = schedule_se_model(se14a, gp, gps, gpc, s179, partnership=BoolVal(False), limited=BoolVal(False))
    prove("S corporation and trust K-1s add nothing to Schedule SE", [domain, Not(corp["amount"] == 0)])
    mutant = schedule_se_model(se14a, gp, gps, gpc, s179, partnership=BoolVal(True), limited=BoolVal(True), cap_limited=False)
    expect_counterexample(
        "K-1 mutant that puts a limited partner's full box 14A on Schedule SE exceeds guaranteed payments for services",
        [domain, Not(mutant["split"]), mutant["amount"] > gp],
    )
    half, other, k1 = Ints("kseHalf kseOther kseK1")
    ctx = Contracts("ksh")
    share = half_se_share(half, other, k1, ctx=ctx)
    sdom = And(half >= 0, half <= bound, other >= -bound, other <= bound, k1 >= -bound, k1 <= bound)
    prove(
        "K-1 share of the deductible half of SE tax stays within the half and within the K-1's positive SE earnings",
        [sdom, *ctx.constraints, Not(And(share >= 0, share <= half, share <= _max0(k1)))],
    )
    prove(
        "K-1 share of the deductible half of SE tax is all of it when the K-1 is the only positive SE source",
        [sdom, *ctx.constraints, other <= 0, k1 > 0, half <= k1, Not(share == half)],
    )
    profit, extra, box3 = Ints("kseProfit kseExtra kseBox3")
    for mode in ("cents", "wholeDollar"):
        base = se_model(profit, box3, IntVal(OASDI_BASES[2026]), mode)
        added = se_model(profit + extra, box3, IntVal(OASDI_BASES[2026]), mode)
        prove(
            f"K-1 SE earnings {mode} share the OASDI wage base with W-2 wages and Schedule C profit",
            [box3 >= 0, extra >= 0, Not(added["oasdiBase"] + _min(added["ownerWages"], IntVal(OASDI_BASES[2026])) <= OASDI_BASES[2026])],
        )
        prove(
            f"K-1 SE earnings {mode} never lower self-employment tax when added to Schedule C profit",
            [box3 >= 0, extra >= 0, added["seTaxCents"] < base["seTaxCents"]],
            tactic=("purify-arith", "smt"),
        )
        k1a, k1b = Ints(f"ksePosA_{mode} ksePosB_{mode}")
        pos = owner_positive_se_total([k1a, k1b], mode)
        pos_excluded = owner_positive_se_total([k1a, k1b], mode, includes_owner=False)
        prove(
            f"K-1 positive SE earnings {mode} ignore losses and exclude spouse on non-joint returns",
            [
                k1a >= -bound, k1a <= bound, k1b >= -bound, k1b <= bound,
                Not(
                    And(
                        pos >= 0,
                        pos_excluded == 0,
                        Or(Not(And(k1a >= 0, k1b <= 0)), pos == _line_signed(k1a, mode)),
                    )
                ),
            ],
        )
