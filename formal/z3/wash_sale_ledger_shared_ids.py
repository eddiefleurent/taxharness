"""Purchases that share an id keep their own capacity in the cross-account wash-sale ledger."""

from z3 import If, Ints, Not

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
