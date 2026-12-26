"""Purchases that share an id keep their own capacity in the cross-account wash-sale ledger."""

from z3 import If, Ints, Not

from capital_assets_sync_common import own_ids
from common import expect_counterexample, prove


def _min(a, b):
    return If(a <= b, a, b)


def prove_shared_purchase_ids():
    loss, first, second = Ints("shared_loss shared_first shared_second")
    domain = [loss >= 0, first > 0, second > 0]
    taken = _min(loss, first)
    both = taken + _min(loss - taken, second)
    prove("purchases with their own capacity cover the smaller of the loss and their sum", [*domain, Not(both == _min(loss, first + second))])
    last_wins = _min(loss, second)
    expect_counterexample(
        "one capacity for a shared id loses the first purchase",
        [*domain, Not(last_wins + _min(loss - last_wins, second - last_wins) == _min(loss, first + second))],
    )


def shared_purchase_id_rows(lot):
    a = lot("a")
    rows = []
    for first, second in (((-30, None), (1, 3)), ((-30, 3), (1, None)), ((-30, 1), (1, 1))):
        same_id = [lot("c", account, start, None, q) for account, (start, q) in (("B", first), ("C", second))]
        for other in (lot("d", q=None), lot("a", "B", 1, 60, 3, 40)):
            rows.append(([a, other], same_id))
    return rows


def shared_id_chain_rows(lot):
    rows = []
    for shared in (("a", "a"), ("a", "b"), ("b", "a")):
        sales = [lot(shared[0], "A", -80, 0, 3, 101), lot(shared[1], "D", -80, 70, 2, 57)]
        for names in (("c", "c"), ("c", "e")):
            buys = [lot(names[0], "B", 1, None, 3), lot(names[1], "C", 71, None, 2)]
            rows += [(sales, buys), (sales[:1], buys), (sales, buys[:1])]
    rows.append(([lot("a"), lot("a", "B", 1, 80, 3, -500), lot("a", "C", 60, 90, 2, -300)], []))
    return rows


def shared_id_rows(lot):
    ledger = [(sales, buys, {"chain": False}) for sales, buys in shared_purchase_id_rows(lot)]
    return ledger + [(sales, buys, {"ledger": False}) for sales, buys in shared_id_chain_rows(lot)]


def with_own_ids(case, matched):
    sales, buys = own_ids(case["lots"]), own_ids(case["buys"])
    found = matched({**case, "lots": sales, "buys": buys})
    if sales == case["lots"] and buys == case["buys"]:
        return found
    entered = dict(zip([buy["id"] for buy in buys], [buy["id"] for buy in case["buys"]], strict=True))
    for later in (found.get("summary") or {}).get("deferred", []):
        if entered[later["acquisitionId"]] != later["acquisitionId"]:
            later["submittedAcquisitionId"] = entered[later["acquisitionId"]]
    if case["ledger"]:
        return {**found, "direct": matched(case)["direct"]}
    reused = [kept and given == own for kept, given, own in zip(found["reused"], case["lots"], sales, strict=True)]
    carried = [entered[purchase] for purchase in found["carried"]]
    return {**found, "raw": found["raw"] and sales == case["lots"], "reused": reused, "carried": carried}
