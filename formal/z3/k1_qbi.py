"""Bounded Z3 proofs and concrete evaluator for K-1 section 199A items reaching Form 8995 / 8995-A."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not

from common import concrete_values
from form_7203 import Contracts, pro_rata_shares


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _sum(values):
    total = IntVal(0)
    for value in values:
        total = total + value
    return total


def k1_qbi_item(k: dict, current: list, after: list, prior_used, categories: list[int], *, defer: bool = True):
    """Reg. 1.199A-3(b)(1)(iv): QBI counts only the basis- and at-risk-allowed part of a loss, plus released prior losses."""
    deferred = _sum(current[c] - after[c] for c in categories) if defer else IntVal(0)
    return IntVal(int(k.get("qbi", 0))) + deferred - prior_used


def _passive(index: int, activities: list[dict]) -> int:
    for a in activities:
        if a["index"] == index and a.get("kind", "k1") == "k1":
            return a.get("disallowed", 0) - a.get("prior", 0)
    return 0


def k1_qbi_expected(case: dict) -> dict:
    excluded = set(case.get("userTrades", []))
    k1s = case["k1s"]
    primary_shares = pro_rata_shares(
        IntVal(case.get("primaryHalfSe", case["halfSe"])),
        [IntVal(max(0, k.get("se", 0))) if k.get("owner", "primary") == "primary" else IntVal(0) for k in k1s],
    )
    spouse_shares = pro_rata_shares(
        IntVal(case.get("spouseHalfSe", 0)),
        [IntVal(max(0, k.get("se", 0))) if k.get("owner", "primary") == "spouse" else IntVal(0) for k in k1s],
    )
    v = concrete_values({f"s{i}": primary_shares[i] + spouse_shares[i] for i in range(len(k1s))})
    linked = [
        (i, k) for i, k in enumerate(k1s)
        if k.get("qbi") is not None and k["qbi"]["trade"] and not (k.get("id") is not None and k["id"] in excluded)
    ]
    k1_trades = [
        {
            "name": f"K-1 {position}", "id": k.get("id"), "qbiCents": k["qbi"]["qbiCents"] + _passive(i, case["activities"]) - v[f"s{i}"],
            "w2": k.get("w2", 0), "ubia": k.get("ubia", 0), "sstb": k["qbi"]["sstb"], "material": k["qbi"]["material"],
            "sharing": [True, False, k.get("owner", "primary")] if k.get("se", 0) > 0 else [None, None, None],
        }
        for position, (i, k) in enumerate(linked, start=1)
    ]
    src, inp = case["sources"], case["input"]
    base = []
    if k1_trades and case.get("userTrades"):
        base = [
            {"name": None, "id": t, "qbiCents": 0, "w2": 0, "ubia": 0, "sstb": False, "material": False, "sharing": [None, None, None]}
            for t in case["userTrades"]
        ]
    elif k1_trades and (src["active"] or src["c"] + src["f"] != 0):
        base = [{
            "name": "Schedule C and F", "id": "schedule-c-and-f", "qbiCents": src["c"] + src["f"],
            "w2": inp["w2"] if inp["w2"] > 0 else src["w2"], "ubia": inp["ubia"] if inp["ubia"] > 0 else src["ubia"],
            "sstb": inp["sstb"], "material": inp["material"], "sharing": [True, None, None],
        }]
    trades = [*base, *k1_trades] if k1_trades else None
    ptp = sum(k["qbi"]["ptp"] for k in case["k1s"] if k.get("qbi") is not None)
    linked_any = any(k.get("qbi") is not None for k in case["k1s"])
    warnings = []
    if linked_any and case["reit"] + ptp < 0:
        warnings.append("PASS_THROUGH_K1_PTP_LOSS_CARRYFORWARD")
    if linked_any and case["ebl"] > 0:
        warnings.append("PASS_THROUGH_K1_QBI_EXCESS_BUSINESS_LOSS")
    return {
        "trades": None if trades is None else [[t["name"], t["id"], t["qbiCents"], t["w2"], t["ubia"], t["sstb"], t["material"], *t["sharing"]] for t in trades],
        "ptp": ptp,
        "warnings": warnings,
    }


def prove_k1_qbi(prove, expect_counterexample) -> None:
    loss, allowed, prior, disallowed = Ints("kqLoss kqAllowed kqPrior kqDisallowed")
    bound = 10**9
    domain = And(loss >= 0, loss <= bound, allowed >= 0, allowed <= loss, prior >= 0, prior <= bound)
    current = [loss, IntVal(0)]
    after = [allowed, IntVal(0)]
    item = k1_qbi_item({}, current, after, IntVal(0), [0, 1]) - loss
    prove(
        "K-1 QBI loss after basis and at-risk limits equals the allowed loss, not the reported loss",
        [domain, Not(item == -allowed)],
    )
    total_loss = allowed + prior
    final = item + disallowed - prior
    prove(
        "K-1 QBI loss after Form 8582 equals the passive loss allowed this year, including released prior losses",
        [domain, disallowed >= 0, disallowed <= total_loss, Not(final == -(total_loss - disallowed))],
    )
    unlimited = k1_qbi_item({}, current, after, IntVal(0), [0, 1], defer=False) - loss
    expect_counterexample(
        "K-1 mutant that reduces QBI by the full reported loss counts a basis-suspended loss",
        [domain, unlimited < -allowed],
    )
    half, w1, w2 = Ints("kqHalf kqW1 kqW2")
    ctx = Contracts("kqs")
    s1, s2 = pro_rata_shares(half, [w1, w2], ctx=ctx)
    sdom = And(half >= 0, half <= bound, w1 >= 0, w1 <= bound, w2 >= 0, w2 <= bound, half <= w1 + w2)
    prove(
        "K-1 shares of the K-1 half-SE deduction add up to it and stay within each K-1's SE earnings",
        [sdom, *ctx.constraints, Not(And(s1 + s2 == If(w1 + w2 > 0, half, IntVal(0)), s1 <= w1, s2 <= w2))],
    )
