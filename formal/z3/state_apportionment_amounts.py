"""Symbolic admission, settlement, and selection for apportionment."""

from z3 import And, Bools, If, Implies, IntVal, Ints, Not, Or

from common import expect_counterexample, prove, zmax

MISSING = -10**18


def admission(dates, ratio, status):
    return If(Not(dates), 0, If(Not(ratio), 1, If(Not(status), 2, 3)))


def settle(before, credit, delta, withholding, local_withholding, estimated, refundable, absorbed, adjustment):
    raw = before - credit - delta
    tax, freed = zmax(IntVal(0), raw), zmax(IntVal(0), -raw)
    payments = withholding + local_withholding + estimated + refundable + freed
    balance = payments + adjustment - tax
    return dict(tax=tax, freed=freed, payments=payments, balance=balance, refundable=refundable + freed,
                absorbed=zmax(IntVal(0), absorbed - freed), refund=zmax(IntVal(0), balance), owed=zmax(IntVal(0), -balance))


def primary(admitted, matches):
    first, match = IntVal(-1), IntVal(-1)
    for i in reversed(range(len(admitted))):
        first = If(admitted[i], i, first)
        match = If(And(admitted[i], matches[i]), i, match)
    return If(match >= 0, match, first)


def transition(previous, next_sources, mutant=False):
    still_confirmed = Or(*next_sources)
    shrunk = sum((If(b, 1, 0) for b in next_sources), IntVal(0)) < sum((If(a, 1, 0) for a in previous), IntVal(0))
    lost = Or(*(And(a, Not(b)) for a, b in zip(previous, next_sources, strict=True)))
    changed = And(shrunk, lost) if mutant else Or(shrunk, lost)
    return If(Not(Or(*previous)), 0, If(Not(still_confirmed), 1, If(changed, 3, 2)))


def prove_amounts():
    dates, ratio, status = Bools("apportionment_dates apportionment_ratio apportionment_status")
    prove("apportionment admits only returns with valid dates, a ratio and a supported status", [
        (admission(dates, ratio, status) == 3) != And(dates, ratio, status),
    ])
    before, credit, delta, wh, local, est, refunds, absorbed, adj = Ints(
        "apportionment_before apportionment_credit apportionment_delta apportionment_wh apportionment_local "
        "apportionment_est apportionment_refunds apportionment_absorbed apportionment_adjustment"
    )
    fields = settle(before, credit, delta, wh, local, est, refunds, absorbed, adj)
    prove("apportionment settlement conserves signed liability and never both refunds and owes", [
        Not(And(fields["tax"] >= 0, fields["freed"] >= 0,
                fields["tax"] - fields["freed"] == before - credit - delta,
                fields["refund"] - fields["owed"] == fields["balance"],
                Or(fields["refund"] == 0, fields["owed"] == 0),
                fields["balance"] == wh + local + est + refunds + adj - (before - credit - delta))),
    ])
    expect_counterexample("apportionment mutant discards excess refundable credits", [
        before >= 0, credit >= 0, delta >= 0, fields["freed"] > 0,
        fields["balance"] != fields["balance"] - fields["freed"],
    ])
    p, q, x, y = Bools("apportionment_p apportionment_q apportionment_x apportionment_y")
    selected = primary([p, q], [x, y])
    prove("apportionment selects the requested admitted state, then first admitted, then federal only", [
        Not(And(Implies(And(q, y, Not(And(p, x))), selected == 1),
                Implies(And(p, Or(x, Not(And(q, y)))), selected == 0),
                Implies(Not(Or(p, q)), selected == -1))),
    ])
    action = transition([p, q], [x, y])
    prove("apportionment PTET confirmation rolls back on empty and recalculates on changed nonempty sources", [
        Or(p, q),
        Not(And(Implies(Not(Or(x, y)), action == 1),
                Implies(And(Or(x, y), Or(And(p, Not(x)), And(q, Not(y)))), action == 3),
                Implies(And(Or(x, y), Implies(p, x), Implies(q, y)), action == 2))),
    ])
    expect_counterexample("apportionment PTET replacement with unchanged source count", [
        p, Not(q), Not(x), y, action != transition([p, q], [x, y], mutant=True),
    ])
